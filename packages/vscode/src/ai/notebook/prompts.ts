/**
 * The prompt for one notebook cell: the pinned code or review, the notebook so far, the question, what this cell type
 * should answer with, and the JSON format (blocks.ts) with proposals for the next cells. No VS Code imports.
 */
import type { ResponseLength } from "../length.js";
import { codeBlock, location, type CodeSelection } from "../explain/prompts.js";
import { CELL_TYPES, cellType } from "./cells.js";

export interface CellRequest {
  type: string;
  question: string;
  /** The code the notebook is about, if any. */
  pinned?: CodeSelection;
  /** The review the notebook is about, if any. */
  reviewId?: string;
  /** Which part of the review: ", file `a.ts`". */
  reviewWhere?: string;
  /** The cells before this one, summarised (cells.ts history). */
  history?: string;
  length: ResponseLength;
}

/** The blocks an answer is made of (blocks.ts). Each cell type is told only about the ones it uses. */
const BLOCKS = {
  answer: '{"type":"answer","text"}',
  points: '{"type":"points","title"?,"items":[{"text","why"?,"ref"?}]}',
  flow: '{"type":"flow","title"?,"steps":[{"text","ref"?}]}',
  findings: '{"type":"findings","items":[{"severity":"high|medium|low","text","ref"?}]}',
  table: '{"type":"table","title"?,"columns":[],"rows":[[]]}',
  formula: '{"type":"formula","title"?,"latex","symbols":[{"symbol","code","meaning"}],"ref"?}',
  diagram: '{"type":"diagram","mermaid"}',
  code: '{"type":"code","lang":"text","code","notes"?:[]}',
  details: '{"type":"details","title","text"}',
  question: '{"type":"question","text","options":[]}',
};

/** What each cell type answers with, and the blocks for it. */
const GUIDE: Record<string, { say: string; blocks: (keyof typeof BLOCKS)[] }> = {
  chat: {
    say: "Answer first, then the key facts (points), an order of calls (flow), risks (findings) or a comparison (table) if they help. If the question is truly ambiguous, answer what you can and end with a question block (2-4 short options).",
    blocks: ["answer", "points", "flow", "findings", "table", "question"],
  },
  math: {
    say: "Answer, then one formula block per formula the code computes, each symbol mapped to its variable, then points for complexity and invariants. No real math: say so and give the complexity.",
    blocks: ["answer", "formula", "points"],
  },
  pseudo: {
    say: "One-sentence answer, then the logic as plain pseudocode (IF / FOR EACH / WHILE / RETURN) with the code's own names; notes for what it simplifies.",
    blocks: ["answer", "code"],
  },
  uml: {
    say: "Answer, then one Mermaid sequenceDiagram or classDiagram of how classes and objects interact around this code (no loops, branches or arithmetic), then points on the key interactions. No other class involved: say so, no diagram.",
    blocks: ["answer", "diagram", "points"],
  },
  change: {
    say: "Make the change asked for with suggest_edit, one call per file with every part of it; read the file first. Then answer in a sentence or two with what you suggested and why. If it can't be done as asked, say so and suggest nothing.",
    blocks: ["answer", "points"],
  },
  used: {
    say: "Grep for the uses and read the hits to confirm them. Answer with how many and the pattern, then one point per call site with its ref. None: say how you searched.",
    blocks: ["answer", "points"],
  },
};

/** How much to write: items per list, and whether a folded details block is welcome. */
const LIMITS: Record<ResponseLength, string> = {
  brief: "Brief: answer in 1-2 sentences, at most 3 items per list.",
  short: "Short: at most 5 items per list.",
  normal: "At most 6 items per list; a details block if it helps.",
  detailed: "Detailed: up to 8 items per list; findings and a details block for edge cases and reasoning.",
};

/** The reply's outline, spelled out once per conversation. */
export const FORMAT = `Reply with one \`\`\`json block only: {"blocks":[…],"next":{"chat":"…","plot":"…"}}
Text is short markdown without headings. "ref" is "full/path:line" or "full/path:start-end", verified; keep references out of the text.
"next": the 3 best follow-ups, each under its kind (chat, math, pseudo, uml, used, playground, plot), under 70 characters.`;

const FOCUS = `Also add "focus": "path:start-end method|class name", the one definition your answer is mostly about, or "none".`;

/** What a cell of this type answers with, at this length. */
function guide(type: string, length: ResponseLength): string {
  const g = GUIDE[type] ?? GUIDE.chat;
  const details = length === "normal" || length === "detailed" ? (["details"] as const) : [];
  const findings = length === "detailed" && !g.blocks.includes("findings") ? (["findings"] as const) : [];
  return `${g.say} ${LIMITS[length]}\nBlocks: ${[...g.blocks, ...findings, ...details].map((b) => BLOCKS[b]).join(" ")}`;
}

/** The prompt for one cell. */
export function cellPrompt(r: CellRequest): string {
  const t = cellType(r.type);
  const review = r.reviewId ? `About CodeStudy review ${r.reviewId}${r.reviewWhere ?? ""} (look it up with the codestudy tools).\n\n` : "";
  const about = review + (r.pinned ? `${codeBlock(r.pinned)}\n\n` : "");
  const earlier = r.history ? `Earlier cells (context, don't repeat):\n${r.history}\n\n` : "";
  return `${about}${earlier}${t.label} question: ${r.question}

${guide(t.id, r.length)}

${FORMAT}${r.pinned ? "" : `\n${FOCUS}`}`;
}

export interface FollowUpRequest {
  type: string;
  question: string;
  length: ResponseLength;
  /** The code the notebook is about, if any (one line: the conversation already has it). */
  pinned?: CodeSelection;
  /** The cell types the conversation has had: their guide, and the JSON format, aren't sent again. */
  knows: ReadonlySet<string>;
}

/**
 * The prompt for a cell that continues the notebook's conversation: the AI remembers the earlier questions and its
 * answers, so this is the question, word for word and first, then what this cell type should answer with.
 */
export function followUpPrompt(r: FollowUpRequest): string {
  const t = cellType(r.type);
  const about = r.pinned ? ` (about ${location(r.pinned)}${r.pinned.name ? `, \`${r.pinned.name}\`` : ""})` : "";
  return `${t.label} question: ${r.question}${about}

${r.knows.has(t.id) ? `Answer like the earlier ${t.label} cell. ${LIMITS[r.length]}` : guide(t.id, r.length)}
${r.knows.size ? 'Same JSON format, fresh "next".' : `\n${FORMAT}`}${r.pinned ? "" : `\n${FOCUS}`}`;
}

/** Proposals before any answer: a few generic ones per type, so the input box is never empty. */
export function defaultProposals(hasCode: boolean, review = false): Record<string, string[]> {
  const it = hasCode ? "this code" : "the code I'm looking at";
  const all: Record<string, string[]> = {
    chat: [`What does ${it} do?`, "What could go wrong here?"],
    math: ["The main formula, step by step", "What's the complexity?"],
    pseudo: [`${it[0].toUpperCase()}${it.slice(1)} as pseudocode`],
    uml: ["Which classes does this talk to?", "Sequence of one call"],
    used: ["Where is this called from?"],
    playground: ["Try it with typical and edge inputs"],
    plot: ["What's worth plotting here?"],
    change: ["Fix what was found here", "Add a comment explaining this"],
  };
  return Object.fromEntries(CELL_TYPES.filter((t) => t.pick && (review || !t.reviewOnly)).map((t) => [t.id, all[t.id] ?? []]));
}
