import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamParser, type ClaudeEvent } from "./stream.js";

export interface RunOptions {
  /** The Claude Code executable (codestudy.claudePath). */
  exe: string;
  /** Repository root; Claude runs here. */
  cwd: string;
  prompt: string;
  systemPrompt: string;
  /** Path to the bundled MCP server script (dist/mcp.mjs). */
  mcpScript: string;
  model?: string;
  onEvent: (e: ClaudeEvent) => void;
  signal: AbortSignal;
}

/** Built-in tools Claude may use. Anything else is denied, since nobody is there to approve it. */
const ALLOWED = ["mcp__codestudy__*", "Read", "Grep", "Glob"];
const DISALLOWED = ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"];

export class ClaudeNotFoundError extends Error {}

/**
 * Run the user's own Claude Code headlessly with only the CodeStudy MCP server and read-only tools.
 * Resolves when Claude exits; events stream through onEvent.
 */
export function runClaude(o: RunOptions): Promise<{ exitCode: number | null; stderr: string }> {
  const dir = mkdtempSync(join(tmpdir(), "codestudy-run-"));
  const mcpConfig = join(dir, "mcp.json");
  const systemFile = join(dir, "system.md");
  writeFileSync(
    mcpConfig,
    JSON.stringify({
      mcpServers: {
        codestudy: {
          // VS Code's own runtime acts as Node, so the user doesn't need Node installed.
          command: process.execPath,
          args: [o.mcpScript, "--repo", o.cwd],
          env: { ELECTRON_RUN_AS_NODE: "1" },
        },
      },
    }),
  );
  writeFileSync(systemFile, o.systemPrompt);

  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfig,
    "--append-system-prompt-file",
    systemFile,
    "--allowedTools",
    ALLOWED.join(","),
    "--disallowedTools",
    DISALLOWED.join(","),
  ];
  if (o.model) args.push("--model", o.model);

  return new Promise((resolve, reject) => {
    // On Windows an npm-installed `claude` is a .cmd shim, which needs a shell. Every argument above is
    // free of spaces except paths we quote; the prompt goes through stdin, never the command line.
    const useShell = process.platform === "win32" && !/\.exe$/i.test(o.exe);
    const quote = (a: string) => (useShell && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
    const child = spawn(quote(o.exe), args.map(quote), {
      cwd: o.cwd,
      shell: useShell,
      windowsHide: true,
      env: { ...process.env },
    });

    const parser = new StreamParser();
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => parser.push(d).forEach(o.onEvent));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => (stderr += d));

    const cleanup = () => rmSync(dir, { recursive: true, force: true });
    const onAbort = () => child.kill();
    o.signal.addEventListener("abort", onAbort, { once: true });

    child.on("error", (e: NodeJS.ErrnoException) => {
      cleanup();
      reject(e.code === "ENOENT" ? new ClaudeNotFoundError(`Could not run "${o.exe}"`) : e);
    });
    child.on("close", (code) => {
      parser.end().forEach(o.onEvent);
      o.signal.removeEventListener("abort", onAbort);
      cleanup();
      // A shell reports a missing command as exit code 1 with a message, not ENOENT.
      if (useShell && code !== 0 && /not recognized|not found/i.test(stderr)) {
        reject(new ClaudeNotFoundError(`Could not run "${o.exe}"`));
        return;
      }
      resolve({ exitCode: code, stderr });
    });

    child.stdin.end(o.prompt, "utf8");
  });
}
