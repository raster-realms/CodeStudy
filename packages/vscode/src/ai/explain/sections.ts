import { codeBlock, type CodeSelection } from "./prompts.js";

/** One button under an explanation, and the prompt it runs. Without a task, the button has its own handler (Playground). */
interface Section {
  id: string;
  label: string;
  task?: (s: CodeSelection) => string;
}

/** The buttons under a method, class or selection explanation, in order. */
export const EXPLAIN_SECTIONS: Section[] = [
  {
    id: "pseudo",
    label: "📝 Pseudocode",
    task: () => `Write only a "## Pseudocode" section: the code's logic as language-neutral pseudocode in a \`\`\`text
block. Use plain words and indentation (IF / FOR EACH / WHILE / RETURN), keep the code's own names for variables and
calls so the two can be compared, and leave out language noise (types, casts, braces, error plumbing) unless it
matters to the logic. After the block, 1 to 3 bullets on anything the pseudocode simplifies or hides.`,
  },
  {
    id: "math",
    label: "🧮 Math",
    task: () => `Write only a "## Math" section. Describe the algorithm precisely, step by step, and give its math in
LaTeX ($...$ inline, $$...$$ display): the formulas it computes, with each symbol mapped to the variable in the code,
plus complexity and invariants where they matter. If there is no real math, say so in one line and give the
algorithm's steps and complexity instead.`,
  },
  // Worked examples you can load, tweak and step through (ai/playground/); no task, explain/commands.ts runs it.
  { id: "playground", label: "🧪 Examples & Playground" },
  // Suggested plots (ai/plot/); no task, explain/commands.ts runs it.
  { id: "plot", label: "📈 Plot" },
  {
    id: "used",
    label: "📍 Where it's used",
    task: (s) => `Write only a "## Where it's used" section. Find the call sites or references with Grep (search
${s.name ? `for \`${s.name}\`` : "the identifier names"}; read hits to confirm they're real uses). List each as
\`path:line\` with one line on why it's used there, grouped by file. Say how you searched, and if there are none or
you're unsure, say so.`,
  },
  {
    id: "uml",
    label: "🧩 UML diagram",
    task: (s) =>
      s.scope === "class"
        ? `Write only a "## UML" section: a Mermaid \`classDiagram\` in a \`\`\`mermaid block showing this class with its
main fields and methods, its base classes and interfaces, and the classes it talks to (members, parameters, calls,
creates), with the relationship type (inheritance, composition, association, dependency). Find them with Read and
Grep; only include classes you verified. Keep it under about 15 classes. After the diagram, 2 to 4 bullets on the
most important relationships, citing \`path:line\`.`
        : `Write only a "## UML" section: a Mermaid \`sequenceDiagram\` in a \`\`\`mermaid block showing what this code
calls, in order, and what calls it (one caller is enough), with the objects or classes involved as participants.
Find them with Read and Grep; only include calls you verified. If a class diagram of the types it uses would say
more, use a \`classDiagram\` instead. After the diagram, 2 to 4 bullets on the key interactions, citing \`path:line\`.`,
  },
];

export function explainSectionPrompt(s: CodeSelection, sectionId: string): string {
  const section = EXPLAIN_SECTIONS.find((x) => x.id === sectionId);
  if (!section?.task) throw new Error(`No prompt for section ${sectionId}`);
  return `${codeBlock(s)}

Read the surrounding file first. ${section.task(s)}`;
}
