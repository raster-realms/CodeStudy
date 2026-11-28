/**
 * The sections of an answer saved before notebooks: each top-level `#` or `##` heading starts one. Opening such a
 * session turns each section into a notebook cell (notebook/cells.ts fromLegacy). No VS Code imports.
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

/** What a section says, without its heading. */
export function sectionText(markdown: string, section: Section): string {
  return markdown.split("\n").slice(section.start + 1, section.end).join("\n").trim();
}
