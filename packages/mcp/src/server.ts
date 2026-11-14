import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  Git,
  ReviewStore,
  addThread,
  blame,
  commitDetails,
  diffFile,
  makeComment,
  fileAtRevision,
  reviewsByCommit,
  type Review,
} from "@codestudy/core";

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));
const fail = (s: string) => ({ ...text(s), isError: true });

function headOf(review: Review): string {
  return review.revisions[review.revisions.length - 1].sha;
}

/** Build the CodeStudy MCP server for one git repository. */
export function createServer(repoPath: string): McpServer {
  const git = new Git(repoPath);
  const store = new ReviewStore(git);
  const server = new McpServer({ name: "codestudy", version: "0.0.1" });

  server.registerTool(
    "list_reviews",
    {
      description: "List the CodeStudy reviews in this repository with their id, title, state and size.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const reviews = await store.loadAll();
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
        })),
      );
    },
  );

  server.registerTool(
    "get_review",
    {
      description:
        "Get a review: its target, base revision, commits (oldest first), changed files and existing comment threads.",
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

  server.registerTool(
    "get_file",
    {
      description: "Full content of a file at a revision (a commit sha, branch or tag).",
      inputSchema: { path: z.string(), revision: z.string().default("HEAD") },
      annotations: { readOnlyHint: true },
    },
    async ({ path, revision }) => {
      const content = await fileAtRevision(git, revision, path);
      return content === null ? fail(`${path} does not exist at ${revision}`) : text(content);
    },
  );

  server.registerTool(
    "get_blame",
    {
      description:
        "Line-by-line blame of a file at a revision: commit, author, date and commit summary for each line, " +
        "following code moved between files. Each commit also lists the CodeStudy reviews that covered it.",
      inputSchema: {
        path: z.string(),
        revision: z.string().default("HEAD"),
        startLine: z.number().int().positive().optional(),
        endLine: z.number().int().positive().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ path, revision, startLine, endLine }) => {
      const range = startLine ? { start: startLine, end: endLine ?? startLine } : undefined;
      const lines = await blame(git, revision, path, range);
      const reviews = reviewsByCommit(await store.loadAll());
      const commits: Record<string, { author: string; date: string; summary: string; reviews: string[] }> = {};
      for (const l of lines) {
        commits[l.commit] ??= {
          author: l.author,
          date: l.authorTime,
          summary: l.summary,
          reviews: reviews.get(l.commit) ?? [],
        };
      }
      return json({
        commits,
        lines: lines.map((l) => ({ line: l.line, commit: l.commit.slice(0, 10), content: l.content })),
      });
    },
  );

  server.registerTool(
    "get_commit",
    {
      description:
        "One commit: author, date, full message, changed files and its diff (long diffs are cut), " +
        "plus the CodeStudy reviews that covered it. Use with get_blame to explain why a line is the way it is.",
      inputSchema: { revision: z.string().describe("Commit sha (short is fine), branch or tag") },
      annotations: { readOnlyHint: true },
    },
    async ({ revision }) => {
      const details = await commitDetails(git, revision);
      const reviews = (await store.loadAll()).filter((r) => r.revisions.some((c) => c.sha === details.sha));
      return json({
        ...details,
        reviews: reviews.map((r) => ({
          id: r.id,
          title: r.title,
          summary: r.summary,
          threads: r.threads
            .filter((t) => t.comments.some((c) => c.status !== "dismissed"))
            .map((t) => ({
              path: t.anchor.path,
              lines: `${t.anchor.startLine}-${t.anchor.endLine}`,
              severity: t.severity,
              resolved: t.resolved,
              comments: t.comments.filter((c) => c.status !== "dismissed").map((c) => `${c.author}: ${c.body}`),
            })),
        })),
      });
    },
  );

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
      let added: { id: string; start: number; end: number } | undefined;
      try {
        await store.update(
          reviewId,
          (r) => {
            const t = addThread(r, {
              path,
              revision: rev,
              fileContent: content,
              startLine,
              endLine,
              severity,
              comment: makeComment(author, "ai", body),
            });
            added = { id: t.id, start: t.anchor.startLine, end: t.anchor.endLine };
          },
          `comment by ${author}`,
        );
      } catch (e) {
        if (e instanceof RangeError) return fail(e.message);
        throw e;
      }
      return text(`Added suggested comment ${added!.id} on ${path}:${added!.start}-${added!.end}`);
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

  server.registerPrompt(
    "review-changes",
    {
      description: "Review a CodeStudy review's changes and leave comments.",
      argsSchema: { reviewId: z.string() },
    },
    ({ reviewId }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Review CodeStudy review ${reviewId}. Call get_review, then get_diff for each changed file. ` +
              `Read surrounding code with get_file and use get_blame where the history explains a change. ` +
              `Leave comments with add_comment only for real issues: bugs, risky changes, unclear code ` +
              `(severity "defect" for bugs). Finish with set_review_summary: what changed, the risks, ` +
              `and where a human reviewer should look first.`,
          },
        },
      ],
    }),
  );

  return server;
}
