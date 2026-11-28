import { createHash } from "node:crypto";
import type MarkdownIt from "markdown-it";

/**
 * An answer is a list of blocks. Each kind is drawn by its own module on the page (webview/blocks/<kind>.js), which
 * adds that kind's toolbar (close-up, save, copy…). To add a kind: recognise it here and add a page module.
 */
export type BlockKind =
  | "text"
  | "diagram"
  | "formula"
  | "code"
  | "tool"
  // Typed blocks of notebook cells (notebook/render.ts): drawn as given, with their own styles.
  | "answer"
  | "points"
  | "flow"
  | "findings"
  | "table"
  | "details"
  | "question";

export interface Block {
  /** Stable for the same content, so the page redraws only blocks that changed. */
  key: string;
  kind: BlockKind;
  /** The block rendered as HTML (sanitised: answers are rendered without raw HTML). */
  html: string;
  /** The block's own source: Mermaid for diagrams, LaTeX for formulas, the code for code blocks, a tool's number. */
  source?: string;
  /** A code block's language, if given. */
  lang?: string;
}

type Markdown = InstanceType<typeof MarkdownIt>;
type Token = ReturnType<Markdown["parse"]>[number];

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

/**
 * Where a live tool (a Playground, a Plotter) sits in an answer: a line of its own holding an HTML comment, so the
 * saved Markdown reads cleanly anywhere. Answers render without raw HTML, so an AI can't fake one: it would only show
 * as text, and a tool number with no tool behind it draws nothing.
 */
export const toolMarker = (index: number) => `<!-- codestudy-tool ${index} -->`;
const TOOL_MARKER = /^<!-- codestudy-tool (\d+) -->$/;

/** The tool number a paragraph's tokens mark, if they're a tool marker. */
function markedTool(tokens: Token[], i: number): string | undefined {
  const [open, inline, close] = tokens.slice(i, i + 3);
  if (open?.type !== "paragraph_open" || open.level !== 0 || inline?.type !== "inline" || close?.type !== "paragraph_close") return undefined;
  return TOOL_MARKER.exec(inline.content.trim())?.[1];
}

/**
 * Splits rendered markdown into blocks: diagrams, display formulas, code and tools stand alone; everything else is
 * text, split at headings.
 */
export function toBlocks(md: Markdown, markdown: string): Block[] {
  const env = {};
  const tokens = md.parse(markdown, env);
  const blocks: Block[] = [];
  let text: Token[] = [];
  const render = (ts: Token[]) => md.renderer.render(ts, md.options, env);
  // A key is the block's content plus how many identical blocks came before it, not its position: a follow-up
  // inserted into an earlier section then leaves the keys (and so the drawn elements, live tools included) of every
  // other block alone.
  const seen = new Map<string, number>();
  const push = (b: Omit<Block, "key">) => {
    const id = `${b.kind}:${hash(b.html + (b.source ?? ""))}`;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    blocks.push({ ...b, key: `${id}:${n}` });
  };
  const flushText = () => {
    if (text.length) push({ kind: "text", html: render(text) });
    text = [];
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const tool = markedTool(tokens, i);
    if (tool !== undefined) {
      flushText();
      push({ kind: "tool", html: "", source: tool });
      i += 2;
      continue;
    }
    const special =
      t.level === 0 &&
      (t.type === "math_block" ? "formula" : t.type === "fence" ? (t.info.trim().split(/\s+/)[0] === "mermaid" ? "diagram" : "code") : undefined);
    if (special) {
      flushText();
      const lang = special === "code" ? t.info.trim().split(/\s+/)[0] || undefined : undefined;
      push({ kind: special, html: render([t]), source: t.content.replace(/\n$/, ""), lang });
    } else {
      if (t.level === 0 && t.type === "heading_open") flushText(); // each section is its own block
      text.push(t);
    }
  }
  flushText();
  return blocks;
}
