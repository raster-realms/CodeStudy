/**
 * Typed blocks (blocks.ts) as page blocks (panel/blocks.ts Block): HTML built only from escaped text and Markdown
 * rendered without raw HTML, so nothing in an answer can inject markup. References become chips that open the file.
 * No VS Code imports.
 */
import { createHash } from "node:crypto";
import type { Block, BlockKind } from "../panel/blocks.js";
import { renderBlocks, renderInline, renderMarkdown } from "../panel/markdown.js";
import type { Ref, TypedBlock } from "./blocks.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

/** A reference chip: the file's name and line, the full path on hover, opening the file when clicked. */
export function chip(ref?: Ref): string {
  if (!ref) return "";
  const [, path, line] = /^(.*):(\d+(?:-\d+)?)$/.exec(ref) ?? [];
  if (!path) return "";
  const name = path.split("/").pop();
  const open = `${path}:${line.split("-")[0]}`;
  return ` <a href="#" class="cite chip" data-open="${esc(open)}" title="${esc(ref)}">${esc(`${name}:${line}`)}</a>`;
}

const title = (t?: string) => (t ? `<h4 class="block-title">${esc(t)}</h4>` : "");

/** One typed block as one or more page blocks (a text block can hold diagrams, formulas and code of its own). */
function render(b: TypedBlock): Omit<Block, "key">[] {
  const one = (kind: BlockKind, html: string, source?: string, lang?: string): Omit<Block, "key">[] => [{ kind, html, source, lang }];
  switch (b.type) {
    case "answer":
      return one("answer", `<p class="answer">${renderInline(b.text)}</p>`);
    case "points":
      return one(
        "points",
        `${title(b.title)}<ol class="points">${b.items
          .map((i) => `<li><span>${renderInline(i.text)}</span>${chip(i.ref)}${i.why ? `<div class="why">${renderInline(i.why)}</div>` : ""}</li>`)
          .join("")}</ol>`,
      );
    case "flow":
      return one("flow", `${title(b.title)}<ol class="flow">${b.steps.map((s) => `<li><span>${renderInline(s.text)}</span>${chip(s.ref)}</li>`).join("")}</ol>`);
    case "formula": {
      const symbols = b.symbols.length
        ? `<table class="symbols">${b.symbols
            .map((s) => `<tr><td>${renderInline(`$${s.symbol}$`)}</td><td>${s.code ? `<code>${esc(s.code)}</code>` : ""}</td><td>${renderInline(s.meaning)}</td></tr>`)
            .join("")}</table>`
        : "";
      return one("formula", `${title(b.title)}${renderMarkdown(`$$${b.latex}$$`)}${symbols}${b.ref ? `<div class="block-ref">${chip(b.ref)}</div>` : ""}`, b.latex);
    }
    case "diagram":
      return one("diagram", `${title(b.title)}${renderMarkdown("```mermaid\n" + b.mermaid + "\n```")}`, b.mermaid);
    case "code": {
      const notes = b.notes?.length ? `<ul class="notes">${b.notes.map((n) => `<li>${renderInline(n)}</li>`).join("")}</ul>` : "";
      return one("code", `${title(b.title)}${renderMarkdown("```" + (b.lang ?? "") + "\n" + b.code + "\n```")}${notes}`, b.code, b.lang);
    }
    case "findings":
      return one(
        "findings",
        `${title(b.title)}<ul class="findings">${b.items
          .map((i) => `<li><span class="sev sev-${i.severity}">${i.severity}</span><span>${renderInline(i.text)}</span>${chip(i.ref)}</li>`)
          .join("")}</ul>`,
      );
    case "table":
      return one(
        "table",
        `${title(b.title)}<table class="grid"><thead><tr>${b.columns.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead><tbody>${b.rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
    case "details":
      return one("details", `<details class="more"><summary>${esc(b.title)}</summary>${renderMarkdown(b.text)}</details>`);
    case "question":
      return one(
        "question",
        `<div class="ask-back"><p>${renderInline(b.text)}</p>${b.options
          .map((o) => `<button type="button" class="reply" data-reply="${esc(o)}">${esc(o)}</button>`)
          .join("")}</div>`,
      );
    case "text":
      return renderBlocks(b.text).map(({ key: _key, ...rest }) => rest);
    case "tool":
      return one("tool", "", String(b.index));
  }
}

/** A cell's output as page blocks, keyed by the cell and the content, so unchanged blocks keep their elements. */
export function renderCell(cellId: string, blocks: TypedBlock[]): Block[] {
  const seen = new Map<string, number>();
  return blocks.flatMap(render).map((b) => {
    const id = `${cellId}:${b.kind}:${hash(b.html + (b.source ?? ""))}`;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    return { ...b, key: `${id}:${n}` };
  });
}
