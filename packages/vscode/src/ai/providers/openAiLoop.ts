/**
 * The agent loop for models behind an OpenAI-compatible chat API (LM Studio, and later Ollama and the like). Such a
 * model only answers; this loop gives it tools, runs the tools it asks for, and sends the results back until it
 * answers in text. No VS Code imports.
 */
import type { AiEvent, AiUsage } from "./provider.js";

/** A tool the model may call. `parameters` is a JSON Schema object. */
export interface LoopTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Runs the tool. Errors are reported back to the model, not thrown. */
  run(args: Record<string, unknown>): Promise<string>;
  /** A short human description of a call, for the panel's steps. */
  describe(args: Record<string, unknown>): string;
}

export interface LoopOptions {
  /** e.g. "http://localhost:1234/v1" */
  baseUrl: string;
  model: string;
  system: string;
  prompt: string;
  tools: LoopTool[];
  onEvent: (e: AiEvent) => void;
  signal: AbortSignal;
  /** Stop after this many model calls, so a confused model can't loop forever. */
  maxTurns?: number;
}

type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** A tool result longer than this is cut, so one big file can't overflow a small model's context. */
const MAX_TOOL_RESULT = 20_000;

/** Thrown when the server can't be reached at all. */
export class ServerUnreachableError extends Error {}

/** Runs the loop; the final answer arrives as a "result" event. */
export async function runToolLoop(o: LoopOptions): Promise<void> {
  const started = Date.now();
  const messages: Message[] = [
    { role: "system", content: o.system },
    { role: "user", content: o.prompt },
  ];
  const usage: AiUsage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, turns: 0, models: [o.model] };
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  let useTools = o.tools.length > 0;
  o.onEvent({ kind: "init", toolsConnected: true, toolsStatus: "connected" });

  for (let turn = 0; turn < (o.maxTurns ?? 25); turn++) {
    const reply = await chat(o, messages, useTools ? o.tools : []);
    if ("error" in reply) {
      // Some models can't use tools at all; ask once more without them.
      if (useTools && /tool/i.test(reply.error)) {
        useTools = false;
        turn--;
        continue;
      }
      o.onEvent({ kind: "result", ok: false, text: `The model server said: ${reply.error}`, durationMs: Date.now() - started, usage });
      return;
    }
    usage.inputTokens += reply.usage?.prompt_tokens ?? 0;
    usage.outputTokens += reply.usage?.completion_tokens ?? 0;
    usage.turns!++;
    const message = reply.choices?.[0]?.message ?? { content: "" };
    const calls: ToolCall[] = message.tool_calls ?? [];
    if (!calls.length) {
      const text = stripThinking(message.content ?? "");
      o.onEvent({ kind: "result", ok: !!text, text: text || "The model returned an empty answer.", durationMs: Date.now() - started, usage });
      return;
    }
    messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
    for (const call of calls) {
      const tool = byName.get(call.function.name);
      let args: Record<string, unknown> = {};
      try {
        args = call.function.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {};
      } catch {
        // Leave args empty; the tool reports what's missing.
      }
      let result: string;
      if (!tool) result = `Unknown tool "${call.function.name}". Available: ${[...byName.keys()].join(", ")}.`;
      else {
        o.onEvent({ kind: "tool", name: tool.name, step: tool.describe(args) });
        try {
          result = await tool.run(args);
        } catch (e) {
          result = `Error: ${(e as Error).message}`;
          o.onEvent({ kind: "toolError", text: result });
        }
      }
      const cut = result.length > MAX_TOOL_RESULT ? `${result.slice(0, MAX_TOOL_RESULT)}\n… (cut at ${MAX_TOOL_RESULT} characters)` : result;
      messages.push({ role: "tool", tool_call_id: call.id, content: cut });
    }
  }
  o.onEvent({ kind: "result", ok: false, text: "The model kept calling tools without answering, so it was stopped.", durationMs: Date.now() - started, usage });
}

interface ChatReply {
  choices?: { message: { content: string | null; tool_calls?: ToolCall[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

async function chat(o: LoopOptions, messages: Message[], tools: LoopTool[]): Promise<ChatReply | { error: string }> {
  const body = {
    model: o.model,
    messages,
    temperature: 0.2,
    ...(tools.length
      ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
  };
  let res: Response;
  try {
    res = await fetch(`${o.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: o.signal,
    });
  } catch (e) {
    if (o.signal.aborted) throw e;
    throw new ServerUnreachableError(`Couldn't reach ${o.baseUrl} (${(e as Error).message})`);
  }
  const json = (await res.json().catch(() => ({}))) as ChatReply & { error?: unknown };
  if (!res.ok || json.error) {
    const err = json.error as { message?: string } | string | undefined;
    return { error: (typeof err === "string" ? err : err?.message) || `HTTP ${res.status}` };
  }
  return json;
}

/** Reasoning models put their thinking in <think>…</think>; only the answer is shown. */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

/** The models the server has loaded (GET /models), or [] when it can't say. */
export async function listModels(baseUrl: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const res = await fetch(`${baseUrl}/models`, { signal: signal ?? AbortSignal.timeout(5000) });
    const json = (await res.json()) as { data?: { id?: string }[] };
    return (json.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  } catch (e) {
    throw new ServerUnreachableError(`Couldn't reach ${baseUrl} (${(e as Error).message})`);
  }
}
