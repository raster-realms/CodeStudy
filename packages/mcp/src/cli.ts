#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Git } from "@codestudy/core";
import { createServer } from "./server.js";

// Usage: codestudy-mcp [--repo <path>]   (defaults to the current directory)
const args = process.argv.slice(2);
const repoIdx = args.indexOf("--repo");
const start = repoIdx >= 0 ? args[repoIdx + 1] : process.cwd();

const repo = await new Git(start).toplevel().catch(() => {
  console.error(`codestudy-mcp: ${start} is not inside a git repository`);
  process.exit(1);
});

const server = createServer(repo);
await server.connect(new StdioServerTransport());
console.error(`codestudy-mcp serving ${repo}`);
