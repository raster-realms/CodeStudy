/** Above this many files, the AI picks the files that matter instead of reading every diff. */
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

export function askPrompt(reviewId: string, question: string): string {
  return `About CodeStudy review ${reviewId} (call get_review and the other tools as needed):

${question}

Answer in markdown.`;
}
