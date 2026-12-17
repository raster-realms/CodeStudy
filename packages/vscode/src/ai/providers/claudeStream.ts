/** Parses Claude Code's `--output-format stream-json` output (one JSON object per line). No VS Code imports. */
import type { AiUsage } from "./provider.js";

export type ClaudeEvent =
  | { kind: "init"; mcpConnected: boolean; mcpStatus: string }
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; input: Record<string, unknown> }
  | { kind: "toolError"; text: string }
  | { kind: "result"; ok: boolean; text: string; durationMs?: number; usage?: AiUsage };

type Json = Record<string, any>;

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The result message's token counts, cost and models. */
function parseUsage(msg: Json): AiUsage | undefined {
  const u = msg.usage as Json | undefined;
  if (!u) return undefined;
  return {
    inputTokens: count(u.input_tokens),
    cacheReadTokens: count(u.cache_read_input_tokens),
    cacheWriteTokens: count(u.cache_creation_input_tokens),
    outputTokens: count(u.output_tokens),
    costUsd: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
    turns: typeof msg.num_turns === "number" ? msg.num_turns : undefined,
    models: msg.modelUsage && typeof msg.modelUsage === "object" ? Object.keys(msg.modelUsage) : undefined,
  };
}

export class StreamParser {
  private buffer = "";

  push(chunk: string): ClaudeEvent[] {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    return lines.flatMap((l) => parseLine(l));
  }

  end(): ClaudeEvent[] {
    const rest = this.buffer;
    this.buffer = "";
    return parseLine(rest);
  }
}

export function parseLine(line: string): ClaudeEvent[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return [];
  let msg: Json;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return [];
  }
  switch (msg.type) {
    case "system": {
      if (msg.subtype !== "init") return [];
      const server = (msg.mcp_servers as Json[] | undefined)?.find((s) => s.name === "codestudy");
      const status = String(server?.status ?? "missing");
      return [{ kind: "init", mcpConnected: status === "connected", mcpStatus: status }];
    }
    case "assistant": {
      const content = (msg.message?.content ?? []) as Json[];
      return content.flatMap((b): ClaudeEvent[] => {
        if (b.type === "text" && b.text) return [{ kind: "text", text: b.text }];
        if (b.type === "tool_use") return [{ kind: "tool", name: String(b.name), input: b.input ?? {} }];
        return [];
      });
    }
    case "user": {
      const content = (msg.message?.content ?? []) as Json[];
      if (!Array.isArray(content)) return [];
      return content
        .filter((b) => b.type === "tool_result" && b.is_error)
        .map((b) => ({ kind: "toolError" as const, text: resultText(b.content) }));
    }
    case "result":
      return [
        {
          kind: "result",
          ok: msg.subtype === "success" && !msg.is_error,
          text: typeof msg.result === "string" ? msg.result : "",
          durationMs: typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
          usage: parseUsage(msg),
        },
      ];
    default:
      return [];
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c: Json) => c.text ?? "").join("\n");
  return "";
}

/** `file` relative to `root` when it's inside it ("C:\repo\src\a.ts" → "src/a.ts"), else unchanged. */
export function relativeTo(root: string | undefined, file: string): string {
  if (!root) return file;
  const norm = (p: string) => p.replace(/\\/g, "/");
  const base = norm(root).replace(/\/+$/, "") + "/";
  const f = norm(file).replace(/\/+$/, "") + "/";
  return f.toLowerCase().startsWith(base.toLowerCase()) ? f.slice(base.length).replace(/\/$/, "") : file;
}

/**
 * A short human description of a tool call, for the progress list. File paths inside `root` (the repository) are
 * shown relative to it: shorter, and they don't show where the repository sits on your disk.
 */
export function describeTool(name: string, input: Record<string, unknown>, root?: string): string {
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  const tool = name.startsWith("mcp__codestudy__") ? name.slice("mcp__codestudy__".length) : name;
  switch (tool) {
    case "list_reviews":
      return "Listing reviews";
    case "get_review":
      return `Reading review ${s("reviewId")}`;
    case "get_diff":
      return `Reading diff of ${s("path")}`;
    case "get_file":
      return `Reading ${s("path")}${s("revision") ? ` at ${s("revision").slice(0, 7)}` : ""}`;
    case "get_commit":
      return `Reading commit ${s("revision").slice(0, 7)}`;
    case "add_comment":
      return `Commenting on ${s("path")}:${input.startLine ?? ""}`;
    case "suggest_edit":
      return `Suggesting an edit to ${s("path")}`;
    case "set_review_summary":
      return "Writing the review summary";
    case "Read":
      return `Reading ${relativeTo(root, s("file_path"))}`;
    case "Grep":
      return `Searching for "${s("pattern")}"`;
    case "Glob":
      return `Finding files ${s("pattern")}${s("path") ? ` in ${relativeTo(root, s("path")) || "the repository"}` : ""}`;
    default:
      return tool;
  }
}
