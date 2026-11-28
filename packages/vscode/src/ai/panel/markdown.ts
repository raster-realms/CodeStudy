import MarkdownIt from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import { toBlocks, type Block } from "./blocks.js";

/**
 * `path/to/file.ts:12`, `file.cpp:12-20` or `…/file.inl:47` inside inline code becomes a link that opens the file
 * (citations.ts finds it when the path isn't from the repository root).
 */
const CITATION = /^((?:…\/|\.\.\.\/)?[\w.@\-]+(?:[\\/][\w.@\-]+)*\.\w+):(\d+)(?:-(\d+))?$/;

/**
 * Renders AI answers. html: false, so nothing in an answer can inject markup or scripts into the webview.
 * Adds KaTeX math, ```mermaid diagrams (drawn in the webview) and clickable `path:line` citations.
 */
function createMarkdown() {
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
  md.use(markdownItKatex, { throwOnError: false });

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    if (tokens[idx].info.trim().split(/\s+/)[0] !== "mermaid") return defaultFence(tokens, idx, options, env, self);
    return `<pre class="mermaid">${md.utils.escapeHtml(tokens[idx].content)}</pre>`;
  };

  const defaultCode = md.renderer.rules.code_inline!;
  md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
    const m = CITATION.exec(tokens[idx].content.trim());
    if (!m) return defaultCode(tokens, idx, options, env, self);
    const target = md.utils.escapeHtml(`${m[1]}:${m[2]}`);
    return `<a href="#" class="cite" data-open="${target}"><code>${md.utils.escapeHtml(tokens[idx].content)}</code></a>`;
  };
  return md;
}

const md = createMarkdown();

export const renderMarkdown = (markdown: string): string => md.render(markdown);

/** One line of markdown (no paragraph around it): for the short text fields of typed blocks. */
export const renderInline = (markdown: string): string => md.renderInline(markdown);

/** The answer's tokens, parsed exactly as it's drawn (for finding its sections). */
export const parseMarkdown = (markdown: string) => md.parse(markdown, {});

/** The answer as blocks (see blocks.ts), each already rendered. */
export const renderBlocks = (markdown: string): Block[] => toBlocks(md, markdown);
