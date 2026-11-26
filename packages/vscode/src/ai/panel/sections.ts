/**
 * An answer's sections: each top-level `#` or `##` heading starts one, as the page draws them (a fold-away box per
 * heading). Used to put a follow-up answer at the end of the section it was asked in. Pure, no VS Code imports.
 */
import { parseMarkdown } from "./markdown.js";

export interface Section {
  /** The heading's text, e.g. "Math". */
  heading: string;
  /** Lines of the markdown: the heading's line, and the line after the section's last one. */
  start: number;
  end: number;
}

export function sectionsOf(markdown: string): Section[] {
  const tokens = parseMarkdown(markdown);
  const lineCount = markdown.split("\n").length;
  const sections: Section[] = [];
  tokens.forEach((t, i) => {
    if (t.type !== "heading_open" || t.level !== 0 || (t.tag !== "h1" && t.tag !== "h2") || !t.map) return;
    const last = sections.at(-1);
    if (last) last.end = t.map[0];
    sections.push({ heading: tokens[i + 1]?.content ?? "", start: t.map[0], end: lineCount });
  });
  return sections;
}

/** The tool a section is for, by its heading ("🧪 Examples & Playground…", "📈 Plot…"), if any. */
export function toolKindOfHeading(heading: string): "playground" | "plot" | undefined {
  if (/^🧪\s*Examples & Playground/.test(heading)) return "playground";
  if (/^📈\s*Plot/.test(heading)) return "plot";
  return undefined;
}

/** What a section says, without its heading. */
export function sectionText(markdown: string, section: Section): string {
  return markdown.split("\n").slice(section.start + 1, section.end).join("\n").trim();
}

/**
 * Adds `text` at the end of section `index` (at the end of the answer if there's no such section). Its `#` and `##`
 * headings become `###`, so it stays inside that section instead of starting new ones.
 */
export function insertIntoSection(markdown: string, index: number, text: string): string {
  const section = sectionsOf(markdown)[index];
  const added = demoteHeadings(text.trim());
  if (!section) return `${markdown.trimEnd()}\n\n${added}`;
  const lines = markdown.split("\n");
  let at = section.end;
  while (at > section.start + 1 && lines[at - 1].trim() === "") at--;
  // A blank line before it, and one after it unless the section already ends with one.
  const blankAfter = at < lines.length && lines[at].trim() !== "" ? [""] : [];
  lines.splice(at, 0, "", ...added.split("\n"), ...blankAfter);
  return lines.join("\n");
}

/** `#` and `##` headings become `###`; code fences are left alone. */
export function demoteHeadings(text: string): string {
  let fence: string | undefined;
  return text
    .split("\n")
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (f && (!fence || f[0] === fence[0])) fence = fence ? undefined : f;
      return !fence && !f && /^#{1,2}\s/.test(line) ? line.replace(/^#{1,2}/, "###") : line;
    })
    .join("\n");
}
