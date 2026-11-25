import { paragraphLength, type ResponseLength } from "../length.js";

/** What is being explained: one line, a free selection, or a whole method or class. */
export type ExplainScope = "line" | "selection" | "method" | "class";

export interface CodeSelection {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
  /** e.g. "at commit abc1234 (in review cr-…)" or "in the working tree" */
  where: string;
  scope: ExplainScope;
  /** The method or class name, when known. */
  name?: string;
}

/** Big classes aren't pasted into the prompt; the AI reads the range itself. */
const MAX_INLINE_CODE = 12000;

const WHAT: Record<ExplainScope, string> = { line: "this line", selection: "this code", method: "this method", class: "this class" };

/** "This method (`speed`), from `car.ts:1-3` (in the working tree):" and the code. Shared by every explain prompt. */
export function codeBlock(s: CodeSelection): string {
  const what = `${WHAT[s.scope]}${s.name ? ` (\`${s.name}\`)` : ""}`;
  const loc = `\`${s.path}:${s.startLine}${s.endLine > s.startLine ? `-${s.endLine}` : ""}\``;
  const code = s.code.length > MAX_INLINE_CODE ? `(${s.endLine - s.startLine + 1} lines; read them yourself)` : `\`\`\`\n${s.code}\n\`\`\``;
  return `${what[0].toUpperCase()}${what.slice(1)}, from ${loc} (${s.where}):\n\n${code}`;
}

/** The first answer: one paragraph only. The panel offers the sections as buttons. */
export function explainPrompt(s: CodeSelection, length: ResponseLength): string {
  const sentences = paragraphLength(length);
  if (s.scope === "line") {
    return `Explain what this line does and why it's there.

${codeBlock(s)}

Read the surrounding code first. Answer in one paragraph (${sentences}): no headings, no lists.`;
  }
  return `${codeBlock(s)}

Read the surrounding file first. Then answer with ONE paragraph (${sentences}, no headings, no lists):
what ${WHAT[s.scope]} is, what it's for and how it does it at a high level. Mention the most notable detail, if
any. The user can ask for pseudocode, the math, worked examples, plots, call sites and a UML diagram separately, so don't include
them.`;
}
