import * as vscode from "vscode";
import { relative } from "node:path";
import type { Review, ReviewStore } from "@codestudy/core";
import { parseRevisionUri } from "../uris.js";
import { AnswerPanel } from "./panel.js";
import { SYSTEM_PROMPT, askPrompt, explainPrompt, reviewPrompt, whyLinePrompt } from "./prompts.js";
import { ClaudeNotFoundError, runClaude } from "./runner.js";
import { describeTool } from "./stream.js";

export interface ClaudeDeps {
  getRepo: () => Promise<{ root: string; store: ReviewStore } | null>;
  /** Called when a run may have changed reviews (comments, summary). */
  onReviewsChanged: () => void;
}

const short = (sha: string) => sha.slice(0, 7);

export function registerClaudeCommands(context: vscode.ExtensionContext, deps: ClaudeDeps): void {
  const mcpScript = vscode.Uri.joinPath(context.extensionUri, "dist", "mcp.mjs").fsPath;
  let lastPanel: AnswerPanel | undefined;
  // Hidden; lets the integration tests read the latest answer panel.
  context.subscriptions.push(vscode.commands.registerCommand("codestudy._lastAnswer", () => lastPanel?.snapshot()));

  async function run(title: string, prompt: string, opts: { changesReviews?: boolean } = {}) {
    const repo = await deps.getRepo();
    if (!repo) {
      vscode.window.showErrorMessage("CodeStudy: open a folder inside a git repository first.");
      return;
    }
    const config = vscode.workspace.getConfiguration("codestudy");
    const exe = config.get<string>("claudePath")?.trim() || "claude";
    const model = config.get<string>("claudeModel")?.trim() || undefined;

    const abort = new AbortController();
    const panel = new AnswerPanel(context.extensionUri, title, () => abort.abort(), (target) => openCitation(repo.root, target));
    lastPanel = panel;
    const started = Date.now();
    let gotResult = false;
    let lastText = "";

    try {
      const { exitCode, stderr } = await runClaude({
        exe,
        cwd: repo.root,
        prompt,
        systemPrompt: SYSTEM_PROMPT,
        mcpScript,
        model,
        signal: abort.signal,
        onEvent: (e) => {
          switch (e.kind) {
            case "init":
              if (!e.mcpConnected) panel.addStep(`⚠ CodeStudy tools did not start (${e.mcpStatus})`);
              break;
            case "tool":
              panel.addStep(describeTool(e.name, e.input));
              if (opts.changesReviews && /add_comment|set_review_summary/.test(e.name)) deps.onReviewsChanged();
              break;
            case "toolError":
              panel.addStep(`✗ ${e.text.slice(0, 200)}`);
              break;
            case "text":
              lastText = e.text;
              break;
            case "result": {
              gotResult = true;
              const secs = Math.round((e.durationMs ?? Date.now() - started) / 1000);
              const text = e.text || lastText;
              if (!e.ok && /not logged in|\/login/i.test(text)) {
                panel.setMarkdown(notLoggedInHelp(exe));
                panel.setStatus("error", "Claude Code is not signed in");
              } else {
                panel.setMarkdown(text);
                panel.setStatus(e.ok ? "done" : "error", e.ok ? `Done in ${secs}s` : "Claude stopped with an error");
              }
              break;
            }
          }
        },
      });
      if (abort.signal.aborted) panel.setStatus("stopped", "Stopped");
      else if (!gotResult) {
        panel.setMarkdown("```\n" + (stderr.trim() || `Claude exited with code ${exitCode}`) + "\n```");
        panel.setStatus("error", "Claude Code did not finish");
      }
    } catch (e) {
      if (e instanceof ClaudeNotFoundError) {
        panel.setMarkdown(notFoundHelp(exe));
        panel.setStatus("error", "Claude Code not found");
        // Not awaited: the command finishes now, and the button still works whenever it's clicked.
        void vscode.window
          .showErrorMessage(`CodeStudy couldn't run Claude Code ("${exe}"). Install it, or set its path.`, "Set Path")
          .then((pick) => {
            if (pick) void vscode.commands.executeCommand("workbench.action.openSettings", "codestudy.claudePath");
          });
      } else {
        panel.setMarkdown("```\n" + String((e as Error).message ?? e) + "\n```");
        panel.setStatus("error", "Failed to start Claude Code");
      }
    } finally {
      if (opts.changesReviews) deps.onReviewsChanged();
    }
  }

  async function pickReview(node?: { review?: Review }): Promise<Review | undefined> {
    if (node?.review) return node.review;
    const repo = await deps.getRepo();
    if (!repo) return undefined;
    const reviews = await repo.store.loadAll();
    const picked = await vscode.window.showQuickPick(
      reviews.map((r) => ({ label: r.title, description: r.id, review: r })),
      { placeHolder: "Which review?" },
    );
    return picked?.review;
  }

  /** Path, revision and description of where the active editor's code comes from. */
  async function editorSource(editor: vscode.TextEditor) {
    const repo = await deps.getRepo();
    if (!repo) return undefined;
    const uri = editor.document.uri;
    const ref = parseRevisionUri(uri);
    if (ref?.revision) {
      return {
        path: ref.path,
        revision: ref.revision,
        where: `at commit ${short(ref.revision)}${ref.reviewId ? ` (in review ${ref.reviewId})` : ""}; read it with get_file`,
      };
    }
    if (uri.scheme !== "file") return undefined;
    const path = relative(repo.root, uri.fsPath).replace(/\\/g, "/");
    if (path.startsWith("..")) return undefined;
    return { path, revision: "HEAD", where: "in the working tree" };
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("codestudy.claude.review", async (node?: { review?: Review }) => {
      const review = await pickReview(node);
      if (review) await run(`Claude review: ${review.title}`, reviewPrompt(review.id), { changesReviews: true });
    }),

    vscode.commands.registerCommand("codestudy.claude.ask", async (node?: { review?: Review }) => {
      const review = await pickReview(node);
      if (!review) return;
      const question = await vscode.window.showInputBox({ prompt: `Ask Claude about "${review.title}"` });
      if (question) await run(`Claude: ${question.slice(0, 40)}`, askPrompt(review.id, question));
    }),

    vscode.commands.registerCommand("codestudy.claude.explain", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const src = await editorSource(editor);
      if (!src) {
        vscode.window.showInformationMessage("CodeStudy: open a file from the repository first.");
        return;
      }
      let sel = editor.selection;
      if (sel.isEmpty) sel = new vscode.Selection(sel.active.line, 0, sel.active.line, editor.document.lineAt(sel.active.line).text.length);
      const code = editor.document.getText(sel);
      const startLine = sel.start.line + 1;
      const endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
      const name = code.trim().split("\n")[0].slice(0, 40);
      await run(`Explain: ${name}`, explainPrompt({ path: src.path, startLine, endLine, code, where: src.where }));
    }),

    vscode.commands.registerCommand("codestudy.claude.whyLine", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const src = await editorSource(editor);
      if (!src) {
        vscode.window.showInformationMessage("CodeStudy: open a file from the repository first.");
        return;
      }
      const line = editor.selection.active.line + 1;
      const text = editor.document.lineAt(line - 1).text;
      await run(`Why: ${src.path}:${line}`, whyLinePrompt(src.path, line, text, src.revision));
    }),
  );
}

async function openCitation(root: string, target: string) {
  const m = /^(.*):(\d+)$/.exec(target);
  if (!m) return;
  const uri = vscode.Uri.joinPath(vscode.Uri.file(root), m[1]);
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    const line = Math.max(0, Math.min(Number(m[2]) - 1, doc.lineCount - 1));
    await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.One,
      selection: new vscode.Range(line, 0, line, 0),
    });
  } catch {
    vscode.window.showWarningMessage(`CodeStudy: ${m[1]} is not in the working tree.`);
  }
}

function notLoggedInHelp(exe: string): string {
  return `## Claude Code is not signed in

CodeStudy runs your own Claude Code (\`${exe}\`), and it isn't signed in yet.

1. Open a terminal and run \`claude\`.
2. Type \`/login\` and sign in with your Claude account.
3. Come back and press the button again.`;
}

function notFoundHelp(exe: string): string {
  return `## Claude Code not found

CodeStudy runs your own Claude Code to answer, and couldn't start \`${exe}\`.

1. Install Claude Code (see Anthropic's Claude Code docs), then run \`claude\` once in a terminal to sign in.
2. If it's installed somewhere that isn't on your PATH, set **CodeStudy: Claude Path**
   (\`codestudy.claudePath\`) to the full path of the \`claude\` executable.`;
}
