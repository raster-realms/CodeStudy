/** Prompts for the CodeStudy buttons. Facts must come from tools; Claude narrates. */

export const SYSTEM_PROMPT = `You are running inside CodeStudy, a code review extension for VS Code.
There is no chat: nobody can answer questions, and your final message is shown to the user as a markdown page.

- Write your final message in GitHub-flavoured markdown. Use $...$ for inline math and $$...$$ for display math.
- Get facts from tools: the codestudy MCP tools for reviews, diffs, files, blame and commits, and Read/Grep/Glob
  for the working tree. Never invent call sites, history or behaviour. If you could not verify something, say so.
- Cite code as \`path:line\` so the user can find it.
- You cannot edit files. Review comments go through the codestudy add_comment tool only.
- Be concrete and brief. No preamble, no closing offers.`;

/** Above this many files, Claude picks the files that matter instead of reading every diff. */
export const LARGE_REVIEW_FILES = 40;

export function reviewPrompt(reviewId: string, fileCount = 0): string {
  const step1 =
    fileCount > LARGE_REVIEW_FILES
      ? `1. Call get_review. It has ${fileCount} changed files, too many to read every diff. From the paths, statuses and
   commit subjects, pick the 15 to 25 files where bugs are most likely (core logic, not generated files, assets,
   project files or vendored code) and call get_diff for those. Read surrounding code with get_file or Read where
   needed, and use get_blame / get_commit where history explains a change. Under "Where to look first", say which
   areas you did not read.`
      : `1. Call get_review, then get_diff for each changed file. Read surrounding code with get_file or Read where needed,
   and use get_blame / get_commit where history explains a change.`;
  return `Review CodeStudy review ${reviewId}.

${step1}
2. Leave comments with add_comment only for real issues: bugs (severity "defect"), risky changes, unclear code
   (severity "question" or "note"). Don't comment on style nitpicks or restate what the code does.
3. Call set_review_summary with the summary below.

Your final message is that summary, in markdown:
## What changed
## Risks
## Where to look first
(each a short list, citing \`path:line\`)`;
}

export function reviewFilePrompt(reviewId: string, path: string): string {
  return `Review one file of CodeStudy review ${reviewId}: \`${path}\`.

1. Call get_review for context (what the change is about), then get_diff for \`${path}\` only. Read surrounding code
   with get_file or Read, and use Grep to check callers if a signature or behaviour changed.
2. Leave comments on \`${path}\` with add_comment only for real issues: bugs (severity "defect"), risky changes,
   unclear code (severity "question" or "note"). No style nitpicks, and don't restate what the code does.
3. Don't call set_review_summary: this is one file, not the whole review.

Your final message, in markdown:
## What changed in this file
## Issues
(each a short list citing \`${path}:line\`; say "None found" if there are none)`;
}

/** What is being explained: one line, a free selection, or a whole method or class (found from the code's symbols). */
export type ExplainScope = "line" | "selection" | "method" | "class";

export interface CodeSelection {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
  /** e.g. "at commit abc1234 (inside review cr-…)" or "in the working tree" */
  where: string;
  scope: ExplainScope;
  /** The method or class name, when known. */
  name?: string;
}

/** Big classes aren't pasted into the prompt; Claude reads the range itself. */
const MAX_INLINE_CODE = 12000;

const WHAT: Record<ExplainScope, string> = {
  line: "this line",
  selection: "this code",
  method: "this method",
  class: "this class",
};

function codeBlock(s: CodeSelection): string {
  const what = `${WHAT[s.scope]}${s.name ? ` (\`${s.name}\`)` : ""}`;
  const loc = `\`${s.path}:${s.startLine}${s.endLine > s.startLine ? `-${s.endLine}` : ""}\``;
  const code =
    s.code.length > MAX_INLINE_CODE
      ? `(${s.endLine - s.startLine + 1} lines; read them yourself)`
      : `\`\`\`\n${s.code}\n\`\`\``;
  return `${what[0].toUpperCase()}${what.slice(1)}, from ${loc} (${s.where}):\n\n${code}`;
}

/** The first answer: one paragraph only. The panel offers the sections as buttons. */
export function explainPrompt(s: CodeSelection): string {
  if (s.scope === "line") {
    return `Explain what this line does and why it's there.

${codeBlock(s)}

Read the surrounding code first. Answer in one short paragraph (2 to 4 sentences): no headings, no lists.`;
  }
  return `${codeBlock(s)}

Read the surrounding file first. Then answer with ONE paragraph (3 to 5 sentences, no headings, no lists):
what ${WHAT[s.scope]} is, what it's for and how it does it at a high level. Mention the most notable detail, if
any. The user can ask for the math, examples, call sites and a UML diagram separately, so don't include them.`;
}

export interface ExplainSection {
  id: string;
  label: string;
}

/** The buttons under a method, class or selection explanation, in order. */
export const EXPLAIN_SECTIONS: ExplainSection[] = [
  { id: "math", label: "🧮 Math" },
  { id: "examples", label: "🧪 Examples" },
  { id: "used", label: "📍 Where it's used" },
  { id: "uml", label: "🧩 UML diagram" },
];

const SECTION_TASK: Record<string, (s: CodeSelection) => string> = {
  math: () => `Write only a "## Math" section. Describe the algorithm precisely, step by step, and give its math in
LaTeX ($...$ inline, $$...$$ display): the formulas it computes, with each symbol mapped to the variable in the code,
plus complexity and invariants where they matter. If there is no real math, say so in one line and give the
algorithm's steps and complexity instead.`,
  examples: () => `Write only a "## Examples" section: 3 to 5 concrete cases (typical, edge, failure). For each, a
"### " heading naming the case, the input values, a short numbered trace of what the code does with them, and the
result. Only claim results you can derive from the code.`,
  used: (s) => `Write only a "## Where it's used" section. Find the call sites or references with Grep (search
${s.name ? `for \`${s.name}\`` : "the identifier names"}; read hits to confirm they're real uses). List each as
\`path:line\` with one line on why it's used there, grouped by file. Say how you searched, and if there are none or
you're unsure, say so.`,
  uml: (s) =>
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
};

export function explainSectionPrompt(s: CodeSelection, sectionId: string): string {
  const task = SECTION_TASK[sectionId];
  if (!task) throw new Error(`Unknown section ${sectionId}`);
  return `${codeBlock(s)}

Read the surrounding file first. ${task(s)}`;
}

export function whyLinePrompt(path: string, line: number, lineText: string, revision: string): string {
  return `Why is line ${line} of \`${path}\` the way it is?

\`\`\`
${lineText}
\`\`\`

Use get_blame on that line (revision ${revision}, startLine ${line}), then get_commit for the commit that last
changed it. If that commit only moved or reformatted the line, follow it further back with get_blame at the
parent commit (\`<sha>^\`). Use the review comments that get_commit returns.

Write a markdown page:
## Short answer
## History
(each relevant commit: sha, author, date, what changed and why, from the commit message and reviews)
## Related review discussion
(only if any)

If the line has uncommitted local changes, blame reflects the last commit; say so if it matters.`;
}

export function askPrompt(reviewId: string, question: string): string {
  return `About CodeStudy review ${reviewId} (call get_review and the other tools as needed):

${question}

Answer in markdown.`;
}
