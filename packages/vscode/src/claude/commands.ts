import * as vscode from "vscode";
import { relative } from "node:path";
import type { Review, ReviewStore } from "@codestudy/core";
import { parseRevisionUri } from "../uris.js";
import { AnswerPanel } from "./panel.js";
import { enclosingBlock, highlight } from "./scope.js";
import {
  EXPLAIN_SECTIONS,
  LARGE_REVIEW_FILES,
  SYSTEM_PROMPT,
  askPrompt,
  explainPrompt,
  explainSectionPrompt,
  type CodeSelection,
  type ExplainScope,
  reviewFilePrompt,
  reviewPrompt,
  whyLinePrompt,
} from "./prompts.js";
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
  context.subscriptions.push(
    vscode.commands.registerCommand("codestudy._lastAnswer", () => lastPanel?.snapshot()),
    // Hidden; clicks a section button in the latest panel (for the tests). Resolves when that run finishes.
    vscode.commands.registerCommand("codestudy._answerAction", (id: string) => lastPanel?.onAction(id)),
  );

  /**
   * Runs Claude Code and shows the answer in a new panel, or, with opts.panel, adds it below that panel's answer.
   * Returns the panel and whether Claude finished.
   */
  async function run(
    title: string,
    prompt: string,
    opts: { changesReviews?: boolean; panel?: AnswerPanel } = {},
  ): Promise<{ panel: AnswerPanel; ok: boolean } | undefined> {
    const repo = await deps.getRepo();
    if (!repo) {
      vscode.window.showErrorMessage("CodeStudy: open a folder inside a git repository first.");
      return;
    }
    const config = vscode.workspace.getConfiguration("codestudy");
    const exe = config.get<string>("claudePath")?.trim() || "claude";
    const model = config.get<string>("claudeModel")?.trim() || undefined;

    const abort = new AbortController();
    const panel = opts.panel ?? new AnswerPanel(context.extensionUri, title, (target) => openCitation(repo.root, target));
    panel.onStop = () => abort.abort();
    const show = (markdown: string) => (opts.panel ? panel.appendMarkdown(markdown) : panel.setMarkdown(markdown));
    if (opts.panel) {
      panel.addStep(`— ${title} —`);
      panel.setStatus("running", "Claude is working…");
      panel.reveal();
    }
    lastPanel = panel;
    let ok = false;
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
                show(notLoggedInHelp(exe));
                panel.setStatus("error", "Claude Code is not signed in");
              } else {
                show(text);
                ok = e.ok;
                panel.setStatus(e.ok ? "done" : "error", e.ok ? `Done in ${secs}s` : "Claude stopped with an error");
              }
              break;
            }
          }
        },
      });
      if (abort.signal.aborted) panel.setStatus("stopped", "Stopped");
      else if (!gotResult) {
        show("```\n" + (stderr.trim() || `Claude exited with code ${exitCode}`) + "\n```");
        panel.setStatus("error", "Claude Code did not finish");
      }
    } catch (e) {
      if (e instanceof ClaudeNotFoundError) {
        show(notFoundHelp(exe));
        panel.setStatus("error", "Claude Code not found");
        // Not awaited: the command finishes now, and the button still works whenever it's clicked.
        void vscode.window
          .showErrorMessage(`CodeStudy couldn't run Claude Code ("${exe}"). Install it, or set its path.`, "Set Path")
          .then((pick) => {
            if (pick) void vscode.commands.executeCommand("workbench.action.openSettings", "codestudy.claudePath");
          });
      } else {
        show("```\n" + String((e as Error).message ?? e) + "\n```");
        panel.setStatus("error", "Failed to start Claude Code");
      }
    } finally {
      if (opts.changesReviews) deps.onReviewsChanged();
    }
    return { panel, ok: ok && !abort.signal.aborted };
  }

  /** Works out what to explain, highlights it, and asks for one paragraph; the panel then offers the sections. */
  async function explain(want: "auto" | ExplainScope) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const src = await editorSource(editor);
    if (!src) {
      vscode.window.showInformationMessage("CodeStudy: open a file from the repository first.");
      return;
    }
    const doc = editor.document;
    const sel = editor.selection;
    const lineRange = (line: number) => new vscode.Range(line, 0, line, doc.lineAt(line).text.length);

    let scope: ExplainScope;
    let range: vscode.Range;
    let name: string | undefined;
    // A selection ending at column 0 of the next line (whole-line selections) ends on the line before.
    const lastLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
    if ((want === "auto" || want === "selection") && !sel.isEmpty) {
      scope = sel.start.line === lastLine ? "line" : "selection";
      range = new vscode.Range(sel.start.line, 0, lastLine, doc.lineAt(lastLine).text.length);
    } else if (want === "line") {
      scope = "line";
      range = lineRange(sel.active.line);
    } else {
      const order: ("method" | "class")[] = want === "class" ? ["class"] : want === "method" ? ["method"] : ["method", "class"];
      let block;
      for (const kind of order) {
        block = await enclosingBlock(doc, sel.active, kind);
        if (block) {
          scope = kind;
          break;
        }
      }
      if (!block) {
        if (want !== "auto") {
          vscode.window.showInformationMessage(`CodeStudy: the cursor isn't inside a ${want}. Select the code instead.`);
          return;
        }
        scope = "line";
        range = lineRange(sel.active.line);
      } else {
        range = block.range;
        name = block.name;
      }
    }
    highlight(editor, range!);
    const s: CodeSelection = {
      path: src.path,
      startLine: range!.start.line + 1,
      endLine: range!.end.line + 1,
      code: doc.getText(range!),
      where: src.where,
      scope: scope!,
      name,
    };
    const label = name ?? doc.lineAt(range!.start.line).text.trim().slice(0, 40);
    const first = await run(`Explain: ${label}`, explainPrompt(s));
    if (!first?.ok || s.scope === "line") return;

    const { panel } = first;
    let remaining = [...EXPLAIN_SECTIONS];
    panel.setActions(remaining);
    panel.onAction = async (id) => {
      const section = remaining.find((x) => x.id === id);
      if (!section) return;
      remaining = remaining.filter((x) => x.id !== id);
      panel.setActions(remaining);
      const res = await run(section.label, explainSectionPrompt(s, id), { panel });
      // Failed or stopped: offer the button again.
      if (!res?.ok && !remaining.includes(section)) {
        remaining = EXPLAIN_SECTIONS.filter((x) => x === section || remaining.includes(x));
        panel.setActions(remaining);
      }
    };
  }

  async function reviewFile(review: Review, path: string) {
    await run(`Claude review: ${path.split("/").pop()}`, reviewFilePrompt(review.id, path), { changesReviews: true });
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
      if (!review) return;
      const files = review.files.length;
      if (files > LARGE_REVIEW_FILES) {
        const pick = await vscode.window.showWarningMessage(
          `"${review.title}" changes ${files} files, too many for Claude to read in one go.`,
          {
            modal: true,
            detail:
              "Claude can pick the 15–25 files where bugs are most likely and review those, " +
              "or you can choose one file to review in depth.",
          },
          "Review the Most Important Files",
          "Choose One File...",
        );
        if (pick === "Choose One File...") {
          const file = await vscode.window.showQuickPick(
            review.files.map((f) => ({ label: f.path, description: f.status })),
            { placeHolder: "Which file should Claude review?", matchOnDescription: true },
          );
          if (file) await reviewFile(review, file.label);
          return;
        }
        if (!pick) return;
      }
      await run(`Claude review: ${review.title}`, reviewPrompt(review.id, files), { changesReviews: true });
    }),

    // From a file row in the sidebar ({review, file}), the review diff's title bar (a Uri), or the active editor.
    vscode.commands.registerCommand(
      "codestudy.claude.reviewFile",
      async (arg?: { review?: Review; file?: { path: string } } | vscode.Uri) => {
        if (arg && !(arg instanceof vscode.Uri) && arg.review && arg.file) {
          await reviewFile(arg.review, arg.file.path);
          return;
        }
        const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
        const ref = uri && parseRevisionUri(uri);
        const repo = await deps.getRepo();
        const review = ref?.reviewId && repo ? await repo.store.load(ref.reviewId) : null;
        if (!ref || !review) {
          vscode.window.showInformationMessage(
            "CodeStudy: open a file's diff from a review in the CodeStudy sidebar, then review it with Claude.",
          );
          return;
        }
        await reviewFile(review, ref.path);
      },
    ),

    vscode.commands.registerCommand("codestudy.claude.ask", async (node?: { review?: Review }) => {
      const review = await pickReview(node);
      if (!review) return;
      const question = await vscode.window.showInputBox({ prompt: `Ask Claude about "${review.title}"` });
      if (question) await run(`Claude: ${question.slice(0, 40)}`, askPrompt(review.id, question));
    }),

    // Selection → that code (one line → a line explanation). No selection → the method around the cursor, else the
    // class, else the line.
    vscode.commands.registerCommand("codestudy.claude.explain", () => explain("auto")),
    vscode.commands.registerCommand("codestudy.claude.explainLine", () => explain("line")),
    vscode.commands.registerCommand("codestudy.claude.explainMethod", () => explain("method")),
    vscode.commands.registerCommand("codestudy.claude.explainClass", () => explain("class")),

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
