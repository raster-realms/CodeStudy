import { z } from "zod";
import { blame, commitDetails, fileAtRevision, reviewsByCommit, visibleComments, visibleThreads } from "@codestudy/core";
import { fail, json, text, type ToolContext } from "./context.js";

/** Reading the repository and its history: get_file, get_blame, get_commit. */
export function registerHistoryTools({ server, git, store }: ToolContext): void {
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
        commits[l.commit] ??= { author: l.author, date: l.authorTime, summary: l.summary, reviews: reviews.get(l.commit) ?? [] };
      }
      return json({ commits, lines: lines.map((l) => ({ line: l.line, commit: l.commit.slice(0, 10), content: l.content })) });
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
          threads: visibleThreads(r).map((t) => ({
            path: t.anchor.path,
            lines: `${t.anchor.startLine}-${t.anchor.endLine}`,
            severity: t.severity,
            resolved: t.resolved,
            comments: visibleComments(t).map((c) => `${c.author}: ${c.body}`),
          })),
        })),
      });
    },
  );
}
