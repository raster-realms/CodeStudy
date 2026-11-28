/**
 * The prompt for one notebook cell: the pinned code or review, the notebook so far, the question, what this cell type
 * should answer with, and the JSON format (blocks.ts) with proposals for the next cells. No VS Code imports.
 */
import type { ResponseLength } from "../length.js";
import { codeBlock, type CodeSelection } from "../explain/prompts.js";
import { CELL_TYPES, cellType } from "./cells.js";

export interface CellRequest {
  type: string;
  question: string;
  /** The code the notebook is about, if any. */
  pinned?: CodeSelection;
  /** The review the notebook is about, if any. */
  reviewId?: string;
  /** The cells before this one, summarised (cells.ts history). */
  history?: string;
  length: ResponseLength;
}

/** What each cell type answers with, in the blocks of the format below. */
const GUIDE: Record<string, string> = {
  chat: `Answer like a knowledgeable colleague. Start with an "answer" block, then "points" for the key facts. Use
"flow" for an order of calls or steps, "findings" for problems, risks or surprises (with a severity), and
"details" for secondary material.`,
  math: `Explain the math precisely. Start with an "answer" block, then one "formula" block per formula the code
computes (LaTeX, each symbol mapped to the variable in the code), then "points" for the algorithm's steps,
complexity and invariants. If there is no real math, say so in the answer and give the steps and complexity.`,
  pseudo: `Give the logic as language-neutral pseudocode. Start with a one-sentence "answer", then one "code" block
(lang "text") using plain IF / FOR EACH / WHILE / RETURN with the code's own names, leaving out language noise.
Add "notes" in that block for anything the pseudocode simplifies.`,
  uml: `Show how classes and objects interact around this code, not its algorithm. Start with an "answer", then one
"diagram" block: a Mermaid sequenceDiagram (calls between classes, objects or modules) or classDiagram (how the
types relate), whichever shows it better; no loops, branches or arithmetic. Then "points" on the key interactions.
If the code interacts with no other class or object, say so in the answer and give no diagram.`,
  used: `Find where this code is used: search with Grep and read the hits to confirm they're real uses. Start with an
"answer" (how many uses, and the pattern), then "points" with one item per call site: what it does there, with
its ref. Say how you searched if there are none.`,
};

const LIMITS: Record<ResponseLength, string> = {
  brief: "Brief: an answer of one or two sentences, and at most 3 items in any list. No details block.",
  short: "Short: at most 5 items in any list. No details block.",
  normal: "Normal: at most 6 items in any list; a details block if it helps.",
  detailed: "Detailed: up to 8 items in any list; use findings and a details block for edge cases and reasoning.",
};

/** The JSON format every cell answers in. */
export const FORMAT = `Reply with ONE \`\`\`json block and nothing after it:
{
  "blocks": [ ... ],
  "proposals": { "chat": ["..."], "math": ["..."], "pseudo": ["..."], "uml": ["..."], "used": ["..."], "playground": ["..."], "plot": ["..."] },
  "focus": "path:start-end method|class name"
}

Blocks (use only the kinds that fit; text fields are short markdown with \`code\` and $math$, never headings):
- {"type": "answer", "text": "..."}: the direct answer, first.
- {"type": "points", "title": "...", "items": [{"text": "...", "why": "why it matters (optional)", "ref": "path:line"}]}
- {"type": "flow", "title": "...", "steps": [{"text": "...", "ref": "path:line"}]}
- {"type": "formula", "title": "...", "latex": "...", "symbols": [{"symbol": "\\\\alpha", "code": "slipAngle", "meaning": "..."}], "ref": "path:start-end"}
- {"type": "diagram", "title": "...", "mermaid": "..."}
- {"type": "code", "title": "...", "lang": "text", "code": "...", "notes": ["..."]}
- {"type": "findings", "title": "...", "items": [{"severity": "high|medium|low", "text": "...", "ref": "path:line"}]}
- {"type": "table", "title": "...", "columns": ["..."], "rows": [["..."]]}
- {"type": "details", "title": "...", "text": "markdown"}: secondary material, shown folded.
- {"type": "question", "text": "...", "options": ["...", "..."]}: only when the question is genuinely ambiguous:
  answer what you can, then ask back, last, with 2 to 4 short options the user can click as their reply.

References go in "ref" fields, not in the text: "path:line" or "path:start-end", with the full path from the
repository root (engine/algo/sorting.h:16), one per item. Only state what you verified with your tools.

"proposals": for each kind, up to 3 short follow-up questions (under 70 characters) about this code that would be
worth asking next as that kind of cell: chat (a question), math (a formula or derivation), pseudo (a part to write as
pseudocode), uml (a diagram to draw), used (callers to trace), playground (a behaviour to try with inputs), plot (a
relationship to plot).`;

const FOCUS = `"focus": the one function, method or class your answer is mostly about, as "path:start-end method|class name"
(the lines of the whole definition), or "none". The next cells will work on it.`;

/** The prompt for one cell. */
export function cellPrompt(r: CellRequest): string {
  const t = cellType(r.type);
  const about = r.pinned
    ? `The notebook is about this code:\n\n${codeBlock(r.pinned)}\n\n`
    : r.reviewId
      ? `The notebook is about CodeStudy review ${r.reviewId}: use the codestudy review tools to look things up.\n\n`
      : "";
  const earlier = r.history ? `Earlier cells (for context; don't repeat them):\n${r.history}\n\n` : "";
  const guide = GUIDE[t.id] ?? GUIDE.chat;
  return `This is one cell of a CodeStudy notebook: the user studies code by asking questions, each tagged with the kind
of answer they want. This cell is: ${t.label}.

${about}${earlier}The user asks: ${r.question}

${guide}

${LIMITS[r.length]}

${FORMAT}
${r.pinned ? "" : `\n${FOCUS}\n`}`;
}

export interface FollowUpRequest {
  type: string;
  question: string;
  length: ResponseLength;
  /** The code the notebook is about, if any (one line: the conversation already has it). */
  pinned?: CodeSelection;
  /** The conversation has had the JSON format already; otherwise it's spelled out. */
  knowsFormat: boolean;
}

/**
 * The prompt for a cell that continues the notebook's conversation: the AI remembers the earlier questions and its
 * answers, so this is the question, word for word and first, then what this cell type should answer with.
 */
export function followUpPrompt(r: FollowUpRequest): string {
  const t = cellType(r.type);
  const about = r.pinned ? `\n(Still about \`${r.pinned.path}:${r.pinned.startLine}-${r.pinned.endLine}\`${r.pinned.name ? `, \`${r.pinned.name}\`` : ""}.)` : "";
  const format = r.knowsFormat ? `Reply in the same JSON format as before, with fresh "proposals".` : FORMAT;
  return `Next cell of the notebook: ${t.label}.
The user asks: ${r.question}${about}

${GUIDE[t.id] ?? GUIDE.chat}

${LIMITS[r.length]}

${format}
${r.pinned ? "" : `\n${FOCUS}\n`}`;
}

/** Proposals before any answer: a few generic ones per type, so the input box is never empty. */
export function defaultProposals(hasCode: boolean): Record<string, string[]> {
  const it = hasCode ? "this code" : "the code I'm looking at";
  const all: Record<string, string[]> = {
    chat: [`What does ${it} do?`, "What could go wrong here?"],
    math: ["The main formula, step by step", "What's the complexity?"],
    pseudo: [`${it[0].toUpperCase()}${it.slice(1)} as pseudocode`],
    uml: ["Which classes does this talk to?", "Sequence of one call"],
    used: ["Where is this called from?"],
    playground: ["Try it with typical and edge inputs"],
    plot: ["What's worth plotting here?"],
  };
  return Object.fromEntries(CELL_TYPES.filter((t) => t.pick).map((t) => [t.id, all[t.id] ?? []]));
}
