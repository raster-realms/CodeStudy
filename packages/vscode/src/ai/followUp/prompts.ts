import { codeBlock, type CodeSelection } from "../explain/prompts.js";

/** What a section's prompt knows: the section, the code the answer is about, and the review it belongs to. */
export interface SectionQuestion {
  heading: string;
  /** What the section says so far. */
  text: string;
  question: string;
  code?: CodeSelection;
  reviewId?: string;
}

/** Longest part of the section quoted back to the AI; it can read the code itself. */
const MAX_SECTION = 6000;

/** A question typed into one section of an answer: answered in that section's kind of study, added at its end. */
export function sectionPrompt(q: SectionQuestion): string {
  const about = q.code ? `${codeBlock(q.code)}\n\n` : "";
  const review = q.reviewId ? `This is about CodeStudy review ${q.reviewId}: use the codestudy review tools to look things up.\n\n` : "";
  const text = q.text.length > MAX_SECTION ? `${q.text.slice(0, MAX_SECTION)}\n…` : q.text;
  return `You're continuing one section of a study in CodeStudy's answer panel.

${about}${review}The section is "${q.heading}". What it says so far:

<<<
${text}
>>>

The user asks, in this section: ${q.question}

Answer in the same kind of study as this section: a conversational reply for Chat, derivations and formulas for
Math, a Mermaid diagram for UML,
language-neutral pseudocode for Pseudocode, call sites as \`path:line\` for Where it's used, and so on. Build on what's
there; don't repeat it. Start with a "### " heading that names what you're answering, and use only "###" or smaller
headings: your answer goes at the end of this section.`;
}
