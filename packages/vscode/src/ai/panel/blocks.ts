import { createHash } from "node:crypto";
import type MarkdownIt from "markdown-it";

/**
 * An answer is a list of blocks. Each kind is drawn by its own module on the page (webview/blocks/<kind>.js), which
 * adds that kind's toolbar (close-up, save, copy…). To add a kind: recognise it here and add a page module.
 */
export type BlockKind = "text" | "diagram" | "formula" | "code";

export interface Block {
  /** Stable for the same content, so the page redraws only blocks that changed. */
  key: string;
  kind: BlockKind;
  /** The block rendered as HTML (sanitised: answers are rendered without raw HTML). */
  html: string;
  /** The block's own source: Mermaid for diagrams, LaTeX for formulas, the code for code blocks. */
  source?: string;
  /** A code block's language, if given. */
  lang?: string;
}

type Markdown = InstanceType<typeof MarkdownIt>;
type Token = ReturnType<Markdown["parse"]>[number];

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

/** Splits rendered markdown into blocks: diagrams, display formulas and code stand alone; everything else is text, split at headings. */
export function toBlocks(md: Markdown, markdown: string): Block[] {
  const env = {};
  const tokens = md.parse(markdown, env);
  const blocks: Block[] = [];
  let text: Token[] = [];
  const render = (ts: Token[]) => md.renderer.render(ts, md.options, env);
  const push = (b: Omit<Block, "key">) => blocks.push({ ...b, key: `${blocks.length}:${b.kind}:${hash(b.html)}` });
  const flushText = () => {
    if (text.length) push({ kind: "text", html: render(text) });
    text = [];
  };

  for (const t of tokens) {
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
