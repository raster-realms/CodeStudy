/**
 * The 💬 Chat section: the first answer to an Ask or an Explain, a section like Math or UML, folding away and with its
 * own prompt for follow-ups. An Ask answer also says which code it is mostly about (a FOCUS line), so the section
 * buttons have code to work on. No VS Code imports.
 */

export const CHAT_HEADING = "## 💬 Chat";

/** An answer as the Chat section. */
export const chatSection = (text: string): string => `${CHAT_HEADING}\n${text.trim()}`;

/** What the AI is asked to end an Ask answer with. */
export const FOCUS_RULE = `End with one last line naming the one function, method or class your answer is mostly about, as
\`FOCUS: path:start-end method|class name\` (the full path from the repository root, and the lines of the whole
definition), for example \`FOCUS: engine/algo/sorting.h:8-33 method insertion_sort\`. If it isn't about one piece of
code, end with \`FOCUS: none\`.`;

export interface Focus {
  path: string;
  startLine: number;
  endLine: number;
  scope: "method" | "class";
  name?: string;
}

const FOCUS_LINE = /^[ \t]*`?FOCUS:[ \t]*([^\n`]*?)`?[ \t]*$/m;

/** The answer without its FOCUS line, and the focus it named, if any. */
export function readFocus(answer: string): { body: string; focus?: Focus } {
  const m = FOCUS_LINE.exec(answer);
  if (!m) return { body: answer.trim() };
  const body = (answer.slice(0, m.index) + answer.slice(m.index + m[0].length)).trim();
  const f = /^(\S+?):(\d+)(?:-(\d+))?(?:\s+(method|function|class)\b)?\s*(.*)$/i.exec(m[1].trim());
  if (!f) return { body };
  const startLine = Number(f[2]);
  const endLine = Math.max(startLine, Number(f[3] ?? f[2]));
  const scope = f[4]?.toLowerCase() === "class" ? "class" : "method";
  return { body, focus: { path: f[1], startLine, endLine, scope, name: f[5].trim() || undefined } };
}
