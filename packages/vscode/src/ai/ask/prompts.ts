import { codeBlock, type CodeSelection } from "../explain/prompts.js";

/** A question of the user's own, about the repository, with the code they had selected if any. */
export function askPrompt(question: string, code?: CodeSelection): string {
  const selected = code ? `\n\nThey have this selected:\n\n${codeBlock(code)}` : "";
  return `The user asks about the code in this repository: ${question}${selected}

Answer it. Look things up first with Read, Grep and Glob (and the codestudy tools for history and reviews); cite code
as \`path:line\`; only state what you verified. Start with a short, direct answer in one paragraph. If more is needed,
put each part under its own "## " heading, so the user can fold it and ask follow-ups inside it. Use a Mermaid
diagram or LaTeX only where it helps.`;
}
