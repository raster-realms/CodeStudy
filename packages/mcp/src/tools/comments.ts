import { z } from "zod";
import { addThread, fileAtRevision, headOf, makeComment, type Thread } from "@codestudy/core";
import { fail, text, type ToolContext } from "./context.js";

/** Writing to reviews: add_comment (always an AI suggestion) and set_review_summary. */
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
