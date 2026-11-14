/** Prompts for the CodeStudy buttons. Facts must come from tools; Claude narrates. */

export const SYSTEM_PROMPT = `You are running inside CodeStudy, a code review extension for VS Code.
There is no chat: nobody can answer questions, and your final message is shown to the user as a markdown page.

- Write your final message in GitHub-flavoured markdown. Use $...$ for inline math and $$...$$ for display math.
- Get facts from tools: the codestudy MCP tools for reviews, diffs, files, blame and commits, and Read/Grep/Glob
  for the working tree. Never invent call sites, history or behaviour. If you could not verify something, say so.
- Cite code as \`path:line\` so the user can find it.
- You cannot edit files. Review comments go through the codestudy add_comment tool only.
- Be concrete and brief. No preamble, no closing offers.`;

export function reviewPrompt(reviewId: string): string {
  return `Review CodeStudy review ${reviewId}.

1. Call get_review, then get_diff for each changed file. Read surrounding code with get_file or Read where needed,
   and use get_blame / get_commit where history explains a change.
2. Leave comments with add_comment only for real issues: bugs (severity "defect"), risky changes, unclear code
   (severity "question" or "note"). Don't comment on style nitpicks or restate what the code does.
3. Call set_review_summary with the summary below.

Your final message is that summary, in markdown:
## What changed
## Risks
## Where to look first
(each a short list, citing \`path:line\`)`;
}

export interface CodeSelection {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
  /** e.g. "at commit abc1234 (inside review cr-…)" or "in the working tree" */
  where: string;
}

export function explainPrompt(s: CodeSelection): string {
  return `Explain this code from \`${s.path}:${s.startLine}-${s.endLine}\` (${s.where}):

\`\`\`
${s.code}
\`\`\`

Read the surrounding file first. Then write a markdown page with these sections:

## Summary
What it is and what it's for, in two or three sentences.

## How it works
Step by step. If there is an algorithm, describe it precisely and give the math in LaTeX
(e.g. the formula it computes, its complexity, invariants).

## Where it's used
Find the call sites with Grep (search the identifier names). List each as \`path:line\` with one line on why it's
called there. Say how you searched, and if there are none or you're unsure, say so.

## Example cases
3 to 5 concrete cases (typical, edge, failure). For each: the input, a short numbered trace of what the code does,
and the result. Only claim results you can derive from the code.

## Watch out for
Pitfalls, assumptions and edge cases, if any.`;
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
