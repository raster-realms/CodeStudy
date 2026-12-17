import { z } from "zod";
import { addThread, fileAtRevision, headOf, makeComment, replaceTexts, suggestEdit, type Thread } from "@codestudy/core";
import { fail, text, type ToolContext } from "./context.js";

/** Writing to reviews: add_comment and suggest_edit (always suggestions a person decides on) and set_review_summary. */
export function registerCommentTools({ server, git, store }: ToolContext): void {
  server.registerTool(
    "add_comment",
    {
      description:
        "Add a review comment on a line range. Comments from AI are stored as suggestions that a human " +
        "accepts or dismisses. Line numbers refer to the file at `revision` (default: the review's last commit).",
      inputSchema: {
        reviewId: z.string(),
        path: z.string(),
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive().optional(),
        body: z.string().describe("Markdown"),
        severity: z.enum(["note", "question", "defect"]).default("note"),
        revision: z.string().optional(),
        author: z.string().default("Claude"),
      },
    },
    async ({ reviewId, path, startLine, endLine, body, severity, revision, author }) => {
      const review = await store.load(reviewId);
      if (!review) return fail(`Review ${reviewId} not found`);
      const rev = revision ? await git.revParse(revision) : headOf(review);
      const content = await fileAtRevision(git, rev, path);
      if (content === null) return fail(`${path} does not exist at ${rev}`);
      let added!: Thread;
      try {
        await store.update(
          reviewId,
          (r) => {
            const comment = makeComment(author, "ai", body);
            added = addThread(r, { path, revision: rev, fileContent: content, startLine, endLine, severity, comment });
          },
          `comment by ${author}`,
        );
      } catch (e) {
        if (e instanceof RangeError) return fail(e.message);
        throw e;
      }
      return text(`Added suggested comment ${added.id} on ${path}:${added.anchor.startLine}-${added.anchor.endLine}`);
    },
  );

  server.registerTool(
    "suggest_edit",
    {
      description:
        "Suggest a change to one file of a review, when the user asks for one. It becomes one edit suggestion in the review " +
        "(a diff the user approves and applies to their files); nothing is changed now. Each oldText is exact text of the file " +
        "at `revision` (default: the review's last commit; read it with get_file), found exactly once; newText replaces it.",
      inputSchema: {
        reviewId: z.string(),
        path: z.string(),
        edits: z.array(z.object({ oldText: z.string().min(1), newText: z.string() })).min(1),
        note: z.string().optional().describe("Why, in a sentence (markdown)"),
        revision: z.string().optional(),
        author: z.string().default("Claude"),
      },
    },
    async ({ reviewId, path, edits, note, revision, author }) => {
      const review = await store.load(reviewId);
      if (!review) return fail(`Review ${reviewId} not found`);
      const rev = revision ? await git.revParse(revision) : headOf(review);
      const original = await fileAtRevision(git, rev, path);
      if (original === null) return fail(`${path} does not exist at ${rev}`);
      let changed: string;
      try {
        changed = replaceTexts(original, edits);
      } catch (e) {
        return fail(`${(e as Error).message} Nothing was suggested; read the file with get_file and try again.`);
      }
      const made = await suggestEdit(git, structuredClone(review), { path, revision: rev, original, changed, author, authorKind: "ai", note });
      if (!made) return fail("The new text is the same as the old: nothing to suggest.");
      await store.update(reviewId, (r) => void r.threads.push(made), `edit suggested by ${author}`);
      return text(`Suggested an edit to ${path}:${made.anchor.startLine}-${made.anchor.endLine} (thread ${made.id}). The user approves or applies it; it isn't applied yet.`);
    },
  );

  server.registerTool(
    "set_review_summary",
    {
      description: "Set the overall summary of a review (markdown): what changed, risks, and what to look at first.",
      inputSchema: { reviewId: z.string(), summary: z.string() },
    },
    async ({ reviewId, summary }) => {
      await store.update(reviewId, (r) => (r.summary = summary), "set summary");
      return text("Summary saved");
    },
  );
}
