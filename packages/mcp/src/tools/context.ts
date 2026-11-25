import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Git, ReviewStore } from "@codestudy/core";

/** What every tool group gets: the server to register on, and the repository it serves. */
export interface ToolContext {
  server: McpServer;
  git: Git;
  store: ReviewStore;
}

export const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
export const json = (v: unknown) => text(JSON.stringify(v, null, 2));
/** A tool error the AI sees and can recover from (not a protocol error). */
export const fail = (s: string) => ({ ...text(s), isError: true });
