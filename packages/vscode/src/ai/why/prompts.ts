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
