import type { UsageRow } from "./usage.js";

/** What an exported study session contains. */
export interface SessionExport {
  title: string;
  /** e.g. "Claude Code" */
  ai: string;
  date: Date;
  /** The answer as markdown: the explanation and every section, with ```mermaid diagrams and $ math. */
  markdown: string;
  usage: { rows: UsageRow[]; total?: UsageRow };
}

// Set by build.mjs from the bundled KaTeX, so the exported page's math stylesheet matches.
declare const __KATEX_VERSION__: string | undefined;
const KATEX_VERSION = typeof __KATEX_VERSION__ === "string" ? __KATEX_VERSION__ : "0.19.1";

/** "Explain: speed()" → "explain-speed" */
export function slug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "codestudy"
  );
}

const byline = (s: SessionExport) => `Exported from CodeStudy · ${s.date.toISOString().slice(0, 10)} · ${s.ai}`;

function usageTable(usage: SessionExport["usage"]): string {
  if (!usage.rows.length) return "";
  const rows = [...usage.rows, ...(usage.total ? [usage.total] : [])];
  return [
    "| Run | Input tokens | From cache | Output tokens | ≈ API cost |",
    "|---|---:|---:|---:|---:|",
    ...rows.map((r) => `| ${r.title.replace(/\|/g, "\\|")} | ${r.input} | ${r.cached} | ${r.output} | ${r.cost} |`),
  ].join("\n");
}

/** Markdown: diagrams stay ```mermaid and formulas stay LaTeX, so GitHub and most editors render them. */
export function toMarkdown(s: SessionExport): string {
  const table = usageTable(s.usage);
  return `# ${s.title}

_${byline(s)}_

${s.markdown.trim()}
${table ? `\n---\n\n<details><summary>Token usage</summary>\n\n${table}\n\n</details>\n` : ""}`;
}

/** A standalone web page. `renderedHtml` is the panel's answer as drawn: diagrams are inline SVG, math is KaTeX. */
export function toHtml(s: SessionExport, renderedHtml: string, dark: boolean): string {
  const escape = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const [bg, fg, muted, code, border] = dark
    ? ["#1e1e1e", "#d4d4d4", "#9d9d9d", "#2a2a2a", "#3c3c3c"]
    : ["#ffffff", "#1f1f1f", "#6b6b6b", "#f3f3f3", "#dddddd"];
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escape(s.title)}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/katex.min.css">
<style>
  body { font-family: system-ui, sans-serif; line-height: 1.6; max-width: 900px; margin: 0 auto; padding: 24px; background: ${bg}; color: ${fg}; }
  .byline { color: ${muted}; }
  h1, h2, h3 { border-bottom: 1px solid ${border}; padding-bottom: 4px; }
  code, pre { font-family: Consolas, "Courier New", monospace; background: ${code}; border-radius: 4px; }
  code { padding: 1px 4px; } pre { padding: 10px 12px; overflow-x: auto; } pre code { background: none; padding: 0; }
  pre.mermaid { background: none; text-align: center; }
  table { border-collapse: collapse; } td, th { border: 1px solid ${border}; padding: 4px 8px; }
  a.cite { color: inherit; text-decoration: none; }
  .katex-display { overflow-x: auto; }
</style>
</head>
<body>
<h1>${escape(s.title)}</h1>
<p class="byline">${escape(byline(s))}</p>
${renderedHtml}
</body>
</html>
`;
}
