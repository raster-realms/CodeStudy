/** Above this many files, the AI picks the files that matter instead of reading every diff. */
export const LARGE_REVIEW_FILES = 40;

const COMMENTS = `add_comment only for real issues: bugs (severity "defect"), risky or unclear code ("question", "note"). No style nitpicks, no restating the code.`;
const CONTEXT = "Read surrounding code where needed; get_commit where history explains a change.";

export function reviewPrompt(reviewId: string, fileCount = 0): string {
  const read =
    fileCount > LARGE_REVIEW_FILES
      ? `get_review: ${fileCount} changed files, too many to read. From paths, statuses and commit subjects pick the 15 to 25 likeliest to have bugs (core logic, not generated, vendored, asset or project files) and get_diff those. Say under "Where to look first" which areas you didn't read.`
      : "get_review, then get_diff for each changed file.";
  return `Review CodeStudy review ${reviewId}.
1. ${read} ${CONTEXT}
2. ${COMMENTS}
3. set_review_summary with your final message: ## What changed, ## Risks, ## Where to look first (short lists citing \`path:line\`).`;
}

export function reviewFilePrompt(reviewId: string, path: string): string {
  return `Review one file of CodeStudy review ${reviewId}: \`${path}\`.
1. get_review for context, then get_diff for this file only. ${CONTEXT} Grep the callers if a signature or behaviour changed.
2. On this file, ${COMMENTS}
3. Don't call set_review_summary.
Final message: ## What changed in this file, ## Issues (short lists citing \`path:line\`, or "None found").`;
}

/** Reviewing the same thing again, in its conversation. */
export const again = (prompt: string) =>
  `${prompt}\n\nIt was reviewed before. Read the diff afresh, don't repeat comments get_review already lists, and say which earlier issues are fixed.`;

export function askPrompt(reviewId: string, question: string): string {
  return `About CodeStudy review ${reviewId} (get_review and the other tools as needed): ${question}`;
}
