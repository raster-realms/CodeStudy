/**
 * What a provider reports while it works. Providers translate their own output into these, so the commands and the
 * answer panel don't depend on any one tool.
 */
export type AiEvent =
  /** The run started; whether the CodeStudy review tools (MCP server) are available to it. */
  | { kind: "init"; toolsConnected: boolean; toolsStatus: string }
  /** The AI called a tool. `step` is a short human description, e.g. "Reading diff of car.ts". */
  | { kind: "tool"; name: string; step: string }
  | { kind: "toolError"; text: string }
  /** Intermediate text; kept as a fallback answer if the final result has none. */
  | { kind: "text"; text: string }
  /** The final answer (markdown). `notSignedIn` when the tool refused because the user isn't signed in. */
  | { kind: "result"; ok: boolean; text: string; durationMs?: number; notSignedIn?: boolean; usage?: AiUsage };

/** Tokens and cost of one run, when the provider reports them. */
export interface AiUsage {
  /** Uncached input tokens. */
  inputTokens: number;
  /** Input tokens read from the prompt cache (much cheaper). */
  cacheReadTokens: number;
  /** Input tokens written to the prompt cache. */
  cacheWriteTokens: number;
  outputTokens: number;
  /** What the run would cost at API prices. On a subscription it counts toward plan limits instead of being billed. */
  costUsd?: number;
  /** Model round trips in the run. */
  turns?: number;
  models?: string[];
}

export interface AiRunRequest {
  /** Repository root; the AI works here. */
  cwd: string;
  /** The task (markdown). */
  prompt: string;
  /** CodeStudy's rules for every run. */
  systemPrompt: string;
  /** The bundled CodeStudy MCP server (dist/mcp.mjs), to give the AI the review tools. */
  mcpScript: string;
  onEvent: (e: AiEvent) => void;
  signal: AbortSignal;
  /**
   * The notebook's conversation, for providers that keep one (`continues`): start it under `id`, or resume it, so
   * the AI remembers the notebook's earlier questions and its own answers.
   */
  conversation?: { id: string; resume: boolean };
  /** The prompt has all the AI needs: leave the tools out, whose descriptions are sent (and paid for) with each request. */
  noTools?: boolean;
}

/**
 * An AI tool CodeStudy can run: given a prompt, the review tools (MCP) and read-only access to the repository, it
 * works on its own and streams events. It must not be able to edit files or run commands.
 */
export interface AiProvider {
  /** Setting value, e.g. "claudeCode". */
  readonly id: string;
  /** Shown to the user, e.g. "Claude Code". */
  readonly label: string;
  /** The AI's name in titles, e.g. "Claude" in "Claude review: …". */
  readonly shortName: string;
  /** The setting to open when the tool can't be found, e.g. "codestudy.claudePath". */
  readonly pathSetting: string;
  /** Whether a run can continue an earlier one's conversation (AiRunRequest.conversation). */
  readonly continues: boolean;
  run(req: AiRunRequest): Promise<{ exitCode: number | null; stderr: string }>;
  /** Markdown shown when the tool isn't installed or can't be started. */
  notFoundHelp(): string;
  /** Markdown shown when the tool isn't signed in. */
  notSignedInHelp(): string;
}

/** Thrown by `run` when the tool can't be started at all (not installed, wrong path). */
export class AiToolNotFoundError extends Error {}
