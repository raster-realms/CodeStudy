import { z } from "zod";
import { diffFile, headOf } from "@codestudy/core";
import { fail, json, text, type ToolContext } from "./context.js";

/** Reading reviews: list_reviews, get_review, get_diff. */
export function registerReviewTools({ server, git, store }: ToolContext): void {
  server.registerTool(
    "list_reviews",
    {
      description:
        "List the CodeStudy reviews in this repository with their id, title, state and size. Reviews in the " +
        "trash are left out unless includeTrash is true (they're marked trashed: true).",
      inputSchema: { includeTrash: z.boolean().default(false) },
      annotations: { readOnlyHint: true },
    },
    async ({ includeTrash }) => {
      const reviews = (await store.loadAll()).filter((r) => includeTrash || !r.trashed);
      return json(
        reviews.map((r) => ({
          id: r.id,
          title: r.title,
          state: r.state,
          author: r.author,
          target: r.target,
          commits: r.revisions.length,
          files: r.files.length,
          threads: r.threads.length,
          ...(r.trashed ? { trashed: true } : {}),
        })),
      );
    },
  );

  server.registerTool(
    "get_review",
    {
      description: "Get a review: its target, base revision, commits (oldest first), changed files and existing comment threads.",
      inputSchema: { reviewId: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ reviewId }) => {
      const review = await store.load(reviewId);
      return review ? json(review) : fail(`Review ${reviewId} not found`);
    },
  );

  server.registerTool(
    "get_diff",
    {
      description:
        "Unified diff of one file in a review. Defaults to the review's base against its last commit; " +
        "pass fromRevision/toRevision (any commit sha) to compare other revisions.",
      inputSchema: {
        reviewId: z.string(),
        path: z.string().describe("Repository-relative path, as listed in the review's files"),
        fromRevision: z.string().optional(),
        toRevision: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ reviewId, path, fromRevision, toRevision }) => {
      const review = await store.load(reviewId);
      if (!review) return fail(`Review ${reviewId} not found`);
      const diff = await diffFile(git, fromRevision ?? review.base, toRevision ?? headOf(review), path);
      return text(diff || "(no changes)");
    },
  );
}
