/**
 * The notebook: a study session as a list of cells, like Mathematica's. Each cell is a question with a type (what kind
 * of answer is wanted) and its output (typed blocks). See docs/adr/0001-notebook-answers.md. No VS Code imports.
 */
import { randomBytes } from "node:crypto";
import type { Comment } from "@codestudy/core";
import type { AiUsage } from "../providers/provider.js";
import { blockMarkdown, type TypedBlock } from "./blocks.js";
import { sectionsOf, sectionText } from "../panel/sections.js";

export interface CellType {
  id: string;
  label: string;
  icon: string;
  /** Offered in the input box (Review cells only come from review commands). */
  pick: boolean;
  /** Offered only in a notebook about a review (its changes become suggestions in it). */
  reviewOnly?: boolean;
}

/** The cell types, in the order the input box offers them. */
export const CELL_TYPES: CellType[] = [
  { id: "chat", label: "Chat", icon: "💬", pick: true },
  { id: "math", label: "Math", icon: "🧮", pick: true },
  { id: "pseudo", label: "Pseudocode", icon: "📝", pick: true },
  { id: "uml", label: "Diagram", icon: "🧩", pick: true },
  { id: "used", label: "Where used", icon: "📍", pick: true },
  { id: "playground", label: "Playground", icon: "🧪", pick: true },
  { id: "plot", label: "Plot", icon: "📈", pick: true },
  { id: "change", label: "Change", icon: "✏️", pick: true, reviewOnly: true },
  { id: "review", label: "Review", icon: "✨", pick: false },
];

export const cellType = (id: string): CellType => CELL_TYPES.find((t) => t.id === id) ?? CELL_TYPES[0];

export type CellStatus = "running" | "done" | "error" | "stopped";

export interface Cell {
  id: string;
  type: string;
  question: string;
  status: CellStatus;
  output: TypedBlock[];
  usage?: AiUsage;
  /** What was sent to the AI for this cell, and whether it continued the notebook's conversation. */
  sent?: { prompt: string; continued: boolean };
}

/** What a saved session keeps of a notebook (session metadata). */
export interface StoredNotebook {
  version: 2;
  cells: Cell[];
  proposals: Record<string, string[]>;
}

export const newCell = (type: string, question: string): Cell => ({
  id: `c-${randomBytes(4).toString("hex")}`,
  type,
  question,
  status: "running",
  output: [],
});

/**
 * A review conversation's comments as cells: each question with the AI's answers under it. A person's message nobody
 * asked the AI about (a reply to the team) is a cell that says who wrote it.
 */
export function fromComments(comments: Comment[], firstType = "chat"): Cell[] {
  const cells: Cell[] = [];
  let answering = false;
  comments.forEach((c, i) => {
    if (c.authorKind === "ai") {
      if (!answering) cells.push({ ...newCell("chat", `${c.author}'s comment`), status: "done" });
      cells[cells.length - 1].output.push({ type: "text", text: c.body });
      answering = true;
      return;
    }
    answering = comments[i + 1]?.authorKind === "ai";
    const cell: Cell = { ...newCell(cells.length ? "chat" : firstType, c.body), status: "done" };
    if (!answering) cell.output.push({ type: "text", text: `*Written by ${c.author}*` });
    cells.push(cell);
  });
  return cells;
}

/** The notebook written out as Markdown: each cell's question and output. The session file's body and the export. */
export function notebookMarkdown(cells: Cell[], tool: (index: number) => string = () => ""): string {
  return cells
    .map((c, i) => {
      const t = cellType(c.type);
      const out = c.output.map((b) => blockMarkdown(b, tool)).filter(Boolean).join("\n\n");
      return `## In [${i + 1}] · ${t.icon} ${t.label}: ${c.question}\n\n${out || "*(no answer)*"}`;
    })
    .join("\n\n");
}

/** A short summary of the cells before `upTo`, for the next cell's prompt: questions and their main answers (free text, such as a review, nearly whole). */
export function history(cells: Cell[], upTo?: string): string {
  const end = upTo ? cells.findIndex((c) => c.id === upTo) : cells.length;
  return cells
    .slice(0, end < 0 ? cells.length : end)
    .filter((c) => c.status === "done")
    .map((c, i) => {
      const answer = c.output.find((b) => b.type === "answer" || b.type === "text");
      const gist = answer && "text" in answer ? (answer.type === "text" ? answer.text.slice(0, 2500) : answer.text.replace(/\s+/g, " ").slice(0, 300)) : "";
      return `- In [${i + 1}] ${cellType(c.type).label}: ${c.question}${gist ? `\n  → ${gist}` : ""}`;
    })
    .join("\n")
    .slice(-6000);
}

/** The cell type a section heading of an older session stands for. */
function typeOfHeading(heading: string): string {
  const h = heading.toLowerCase();
  if (h.includes("playground")) return "playground";
  if (h.includes("plot")) return "plot";
  if (h.includes("math")) return "math";
  if (h.includes("pseudo")) return "pseudo";
  if (h.includes("uml") || h.includes("diagram")) return "uml";
  if (h.includes("where it")) return "used";
  return "chat";
}

/**
 * An older session (one Markdown answer with "## " sections) as a notebook: the text before the first heading and
 * each section become cells, and a section's tool marker its live tool.
 */
export function fromLegacy(markdown: string, title: string, kind: string): Cell[] {
  const sections = sectionsOf(markdown);
  const lines = markdown.split("\n");
  const intro = lines.slice(0, sections[0]?.start ?? lines.length).join("\n").trim();
  const done = (type: string, question: string, text: string): Cell => ({ ...newCell(type, question), status: "done", output: toBlocks(text) });
  const first = kind === "review" ? "review" : "chat";
  const cells: Cell[] = intro ? [done(first, title, intro)] : [];
  for (const s of sections) {
    const type = typeOfHeading(s.heading);
    const question = s.heading.replace(/^[^\p{L}\p{N}]+/u, "").trim() || cellType(type).label;
    cells.push(done(type === "chat" && !cells.length ? first : type, question, sectionText(markdown, s)));
  }
  return cells;
}

/** Text with tool markers, as blocks: the text between markers, and each marker as a tool. */
function toBlocks(text: string): TypedBlock[] {
  const blocks: TypedBlock[] = [];
  const parts = text.split(/^<!-- codestudy-tool (\d+) -->$/m);
  parts.forEach((part, i) => {
    if (i % 2) blocks.push({ type: "tool", index: Number(part) });
    else if (part.trim()) blocks.push({ type: "text", text: part.trim() });
  });
  return blocks;
}
