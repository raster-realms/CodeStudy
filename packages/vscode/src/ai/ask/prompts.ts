import { FOCUS_RULE } from "../chat.js";
import { codeBlock, type CodeSelection } from "../explain/prompts.js";

/** A question of the user's own, about the repository, with the code they had selected if any. */
export function askPrompt(question: string, code?: CodeSelection): string {
  const selected = code ? `\n\nThey have this selected:\n\n${codeBlock(code)}` : "";
  return `The user asks about the code in this repository: ${question}${selected}

Answer it like a knowledgeable colleague in a chat. Look things up first with Read, Grep and Glob (and the codestudy
tools for history and reviews); cite code as \`path:line\`; only state what you verified. Answer directly, in a few
short paragraphs or bullets, with no "#" or "##" headings (use "###" only if you really need structure). The user
can then add Pseudocode, Math, Examples & Playground, Plot, call sites or UML as sections of their own, so don't
write those here.${code ? "" : `\n\n${FOCUS_RULE}`}`;
}
