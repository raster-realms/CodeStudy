import { languageOf } from "../port/language.js";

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
  /** The commit it was read at; undefined for the working tree. */
  revision?: string;
}

/** Big classes aren't pasted into the prompt; the AI reads the range itself. */
const MAX_INLINE_CODE = 12000;

export const WHAT: Record<ExplainScope, string> = { line: "this line", selection: "this code", method: "this method", class: "this class" };

/** `car.ts:1-3`, in backticks. */
export const location = (s: CodeSelection) => `\`${s.path}:${s.startLine}${s.endLine > s.startLine ? `-${s.endLine}` : ""}\``;

/**
 * "This method (`speed`), from `car.ts:1-3` (in the working tree, written in TypeScript):" and the code, fenced with
 * its language. Shared by every prompt about a piece of code.
 */
export function codeBlock(s: CodeSelection): string {
  const what = `${WHAT[s.scope]}${s.name ? ` (\`${s.name}\`)` : ""}`;
  const loc = location(s);
  const lang = languageOf(s.path);
  const fence = "```" + (lang?.id ?? "");
  const code = s.code.length > MAX_INLINE_CODE ? `(${s.endLine - s.startLine + 1} lines; read them yourself)` : `${fence}\n${s.code}\n\`\`\``;
  return `${what[0].toUpperCase()}${what.slice(1)}, from ${loc} (${s.where}${lang ? `, written in ${lang.name}` : ""}):\n\n${code}`;
}
