import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamParser, describeTool, type ClaudeEvent } from "./claudeStream.js";
import { AiToolNotFoundError, type AiEvent, type AiProvider, type AiRunRequest } from "./provider.js";

/**
 * Built-in tools Claude may use. Anything else is denied, since nobody is there to approve it. Only these built-in
 * tools are defined at all (`--tools`): the others' definitions would add about 27k tokens to every request.
 */
const BUILT_IN = ["Read", "Grep", "Glob"];
const ALLOWED = ["mcp__codestudy__*", ...BUILT_IN];
const DISALLOWED = ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"];

/** The user's own Claude Code, run headless (`claude -p`) with the CodeStudy MCP server and read-only tools. */
export class ClaudeCodeProvider implements AiProvider {
  readonly id = "claudeCode";
  readonly label = "Claude Code";
  readonly shortName = "Claude";
  readonly pathSetting = "codestudy.claudePath";
  readonly continues = true;

  constructor(private readonly opts: { exe: string; model?: string }) {}

  run(req: AiRunRequest): Promise<{ exitCode: number | null; stderr: string }> {
    const { exe, model } = this.opts;
    const dir = mkdtempSync(join(tmpdir(), "codestudy-run-"));
    const mcpConfig = join(dir, "mcp.json");
    const systemFile = join(dir, "system.md");
    writeFileSync(
      mcpConfig,
      JSON.stringify({
        // VS Code's own runtime acts as Node, so the user doesn't need Node installed.
        mcpServers: req.noTools ? {} : { codestudy: { command: process.execPath, args: [req.mcpScript, "--repo", req.cwd], env: { ELECTRON_RUN_AS_NODE: "1" } } },
      }),
    );
    writeFileSync(systemFile, `${req.systemPrompt}\nRepository root (the working directory): ${req.cwd}`);

    const args = [
      "-p",
      "--output-format", "stream-json",
      "--verbose",
      "--strict-mcp-config",
      "--mcp-config", mcpConfig,
      // Instead of Claude Code's own, which is about editing code: nearly half the tokens of a short request.
      "--system-prompt-file", systemFile,
      "--tools", req.noTools ? "" : BUILT_IN.join(","),
      ...(req.noTools ? [] : ["--allowedTools", ALLOWED.join(",")]),
      "--disallowedTools", DISALLOWED.join(","),
      // A notebook is one Claude Code conversation: the first cell starts it, the next ones resume it. Runs outside
      // a notebook leave nothing behind.
      ...(req.conversation
        ? req.conversation.resume
          ? ["--resume", req.conversation.id]
          : ["--session-id", req.conversation.id]
        : ["--no-session-persistence"]),
      ...(model ? ["--model", model] : []),
    ];

    let lastText = "";
    const translate = (e: ClaudeEvent): AiEvent => {
      switch (e.kind) {
        case "init":
          return { kind: "init", toolsConnected: e.mcpConnected || !!req.noTools, toolsStatus: e.mcpStatus };
        case "tool":
          return { kind: "tool", name: e.name.replace(/^mcp__codestudy__/, ""), step: describeTool(e.name, e.input, req.cwd) };
        case "text":
          lastText = e.text;
          return e;
        case "result": {
          const text = e.text || lastText;
          return { ...e, text, notSignedIn: !e.ok && /not logged in|\/login/i.test(text) };
        }
        default:
          return e;
      }
    };

    return new Promise((resolve, reject) => {
      // On Windows an npm-installed `claude` is a .cmd shim, which needs a shell. Every argument above is free of
      // spaces except paths, which get quoted; the prompt goes through stdin, never the command line.
      const useShell = process.platform === "win32" && !/\.exe$/i.test(exe);
      const quote = (a: string) => (useShell && (!a || /[\s"]/.test(a)) ? `"${a.replace(/"/g, '\\"')}"` : a);
      const child = spawn(quote(exe), args.map(quote), { cwd: req.cwd, shell: useShell, windowsHide: true });

      const parser = new StreamParser();
      const emit = (events: ClaudeEvent[]) => events.forEach((e) => req.onEvent(translate(e)));
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (d: string) => emit(parser.push(d)));
      child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));

      const onAbort = () => child.kill();
      req.signal.addEventListener("abort", onAbort, { once: true });
      const finish = () => {
        req.signal.removeEventListener("abort", onAbort);
        rmSync(dir, { recursive: true, force: true });
      };
      const notFound = () => new AiToolNotFoundError(`Could not run "${exe}"`);

      child.on("error", (e: NodeJS.ErrnoException) => {
        finish();
        reject(e.code === "ENOENT" ? notFound() : e);
      });
      child.on("close", (code) => {
        emit(parser.end());
        finish();
        // A shell reports a missing command as a non-zero exit with a message, not ENOENT.
        if (useShell && code !== 0 && /not recognized|not found/i.test(stderr)) reject(notFound());
        else resolve({ exitCode: code, stderr });
      });
      child.stdin.end(req.prompt, "utf8");
    });
  }

  notSignedInHelp(): string {
    return `## Claude Code is not signed in

CodeStudy runs your own Claude Code (\`${this.opts.exe}\`), and it isn't signed in yet.

1. Open a terminal and run \`claude\`.
2. Type \`/login\` and sign in with your Claude account.
3. Come back and press the button again.`;
  }

  notFoundHelp(): string {
    return `## Claude Code not found

CodeStudy runs your own Claude Code to answer, and couldn't start \`${this.opts.exe}\`.

1. Install Claude Code (see Anthropic's Claude Code docs), then run \`claude\` once in a terminal to sign in.
2. If it's installed somewhere that isn't on your PATH, set **CodeStudy: Claude Path**
   (\`codestudy.claudePath\`) to the full path of the \`claude\` executable.`;
  }
}
