import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Git, ReviewStore } from "@codestudy/core";
import { registerCommentTools } from "./tools/comments.js";
import { registerHistoryTools } from "./tools/history.js";
import { registerReviewTools } from "./tools/reviews.js";

/** Build the CodeStudy MCP server for one git repository. Each tool group lives in tools/. */
export function createServer(repoPath: string): McpServer {
  const git = new Git(repoPath);
  const ctx = { server: new McpServer({ name: "codestudy", version: "0.0.1" }), git, store: new ReviewStore(git) };
  registerReviewTools(ctx);
  registerHistoryTools(ctx);
  registerCommentTools(ctx);

  ctx.server.registerPrompt(
    "review-changes",
    { description: "Review a CodeStudy review's changes and leave comments.", argsSchema: { reviewId: z.string() } },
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
  return ctx.server;
}
