/**
 * A saved study session: one Markdown file per AI answer panel. The first line is a hidden HTML comment with the
 * session's details as JSON (GitHub and editors don't show it); the rest is the answer, readable anywhere.
 * No VS Code imports.
 */
import type { CodeSelection } from "../ai/explain/prompts.js";
import type { AiUsage } from "../ai/providers/provider.js";
import type { StoredNotebook } from "../ai/notebook/cells.js";

/**
 * A live tool in an answer (a Playground, a Plotter), drawn as one of its sections. Saved with the session, so a
 * reopened session has it working again without asking the AI.
 */
export interface ToolLink {
  /** "playground" or "plot". */
  kind: string;
  /** Its title, e.g. "Speed". */
  label: string;
  /** The tool's spec, as the AI gave it (already checked when it was made). */
  spec: unknown;
  code: CodeSelection;
  /** What it covers, as Markdown (the examples, the suggested plots): what exports show in its place. */
  summary?: string;
}

export interface SessionMeta {
  id: string;
  title: string;
  /** What made it: "explain", "review", "why", "ask", "playground". */
  kind: string;
  created: string;
  updated: string;
  ai: string;
  trashed?: boolean;
  /** In the Archive folder: kept, but out of the way. */
  archived?: boolean;
  /** For explanations: the code, so the remaining section buttons still work after reopening. */
  code?: CodeSelection;
  /** The review a review answer (Review with Claude, Ask) belongs to; it shows inside that review in the sidebar. */
  reviewId?: string;
  /** Section buttons not used yet. */
  remaining?: string[];
  /** The notebook's cells (docs/adr/0001-notebook-answers.md); missing in sessions saved before notebooks. */
  notebook?: StoredNotebook;
  /** The Playgrounds and Plotters in this answer. */
  tools?: ToolLink[];
  usage: { title: string; usage: AiUsage }[];
}

export interface Session {
  meta: SessionMeta;
  /** The answer, as the panel shows it. */
  markdown: string;
}

const MARKER = "codestudy-session";

export function formatSession({ meta, markdown }: Session): string {
  // "--" can't appear inside an HTML comment; JSON never needs it unescaped.
  const json = JSON.stringify(meta).replace(/--/g, "-\\u002d");
  return `<!-- ${MARKER} ${json} -->\n# ${meta.title}\n\n${markdown.trim()}\n`;
}

/** Reads a session file, or undefined when it isn't one. */
export function parseSession(text: string): Session | undefined {
  const m = new RegExp(`^<!-- ${MARKER} (\\{.*\\}) -->\\r?\\n# [^\\n]*\\r?\\n\\r?\\n?`).exec(text);
  if (!m) return undefined;
  try {
    const meta = JSON.parse(m[1]) as SessionMeta;
    if (typeof meta.id !== "string" || typeof meta.title !== "string") return undefined;
    const { tools, ...rest } = meta;
    const usage = Array.isArray(meta.usage) ? meta.usage : [];
    return { meta: { ...rest, usage, ...(Array.isArray(tools) && { tools }) }, markdown: text.slice(m[0].length).trimEnd() };
  } catch {
    return undefined;
  }
}

/** "2026-11-25-explain-speed-a1b2c3.md": date, title and id, so files sort by date and stay unique. */
export function sessionFileName(meta: SessionMeta): string {
  const slug = meta.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "session";
  return `${meta.created.slice(0, 10)}-${slug}-${meta.id.slice(-6)}.md`;
}
