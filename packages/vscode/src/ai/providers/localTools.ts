/**
 * The tools a local model gets (openAiLoop.ts): CodeStudy's review tools from the bundled MCP server, the same ones
 * Claude Code uses, plus read-only read_file / search_code / list_files inside the repository. Nothing can write
 * files, run commands or go online, as with Claude Code.
 */
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Git } from "@codestudy/core";
import { describeTool } from "./claudeStream.js";
import type { LoopTool } from "./openAiLoop.js";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Starts the CodeStudy MCP server and wraps its tools for the loop. Call close() when the run ends. */
export async function connectReviewTools(mcpScript: string, repoRoot: string): Promise<{ tools: LoopTool[]; close: () => Promise<void> }> {
  const transport = new StdioClientTransport({
    // VS Code's own runtime acts as Node, as for Claude Code.
    command: process.execPath,
    args: [mcpScript, "--repo", repoRoot],
    env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: "1" },
  });
  const client = new Client({ name: "codestudy-local-model", version: "1" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description ?? t.name,
      parameters: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
      describe: (args) => describeTool(`mcp__codestudy__${t.name}`, args),
      run: async (args) => {
        const res = (await client.callTool({ name: t.name, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
        const text = (res.content ?? []).map((c) => c.text ?? "").join("\n");
        return res.isError ? `Error: ${text}` : text;
      },
    })),
    close: () => client.close(),
  };
}

/** read_file, search_code and list_files, limited to `root`. */
export function repoTools(root: string): LoopTool[] {
  const git = new Git(root);
  /** A repository path, refused if it points outside the repository. */
  const inRepo = (path: string) => {
    const abs = resolve(root, path);
    const rel = relative(root, abs);
    if (!path || rel.startsWith("..") || resolve(rel) === rel) throw new Error(`"${path}" is not a path inside the repository`);
    return abs;
  };
  return [
    {
      name: "read_file",
      description: "Read a file of the working tree, with line numbers. Optional startLine/endLine (1-based) read part of it.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Repository-relative path" }, startLine: { type: "number" }, endLine: { type: "number" } },
        required: ["path"],
      },
      describe: (a) => `Reading ${str(a.path)}`,
      run: async (a) => {
        const lines = (await readFile(inRepo(str(a.path)), "utf8")).split(/\r?\n/);
        const from = Math.max(1, num(a.startLine) ?? 1);
        const to = Math.min(lines.length, num(a.endLine) ?? from + 1999);
        return lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join("\n");
      },
    },
    {
      name: "search_code",
      description: "Search the repository's files for a regular expression (git grep). Returns path:line: text for each match.",
      parameters: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string", description: "Optional folder or file to search in" } },
        required: ["pattern"],
      },
      describe: (a) => `Searching for "${str(a.pattern)}"`,
      run: async (a) => {
        const args = ["grep", "-n", "-I", "-E", "-e", str(a.pattern)];
        if (str(a.path)) args.push("--", relative(root, inRepo(str(a.path))) || ".");
        const out = await git.run(args, { allowFailure: true });
        if (!out) return "No matches.";
        const lines = out.trimEnd().split("\n");
        return lines.length > 200 ? `${lines.slice(0, 200).join("\n")}\n… ${lines.length - 200} more matches` : lines.join("\n");
      },
    },
    {
      name: "list_files",
      description: "List the repository's files, optionally only those matching a glob such as **/*.cs or src/**.",
      parameters: { type: "object", properties: { glob: { type: "string" } } },
      describe: (a) => `Finding files ${str(a.glob) || "(all)"}`,
      run: async (a) => {
        const files = (await git.run(["ls-files"])).split("\n").filter(Boolean);
        const pattern = str(a.glob);
        const hits = pattern ? files.filter((f) => globToRegExp(pattern).test(f)) : files;
        return hits.length > 500 ? `${hits.slice(0, 500).join("\n")}\n… ${hits.length - 500} more` : hits.join("\n") || "No files.";
      },
    },
  ];
}

/** `**` any folders, `*` within one name, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
