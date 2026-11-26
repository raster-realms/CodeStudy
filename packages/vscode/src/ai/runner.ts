import * as vscode from "vscode";
import { getRepo, requireRepo } from "../repo.js";
import { lengthRule } from "./length.js";
import { AnswerPanel } from "./panel/answerPanel.js";
import { AiToolNotFoundError, type AiEvent, type AiProvider } from "./providers/provider.js";
import { currentLength, currentProvider } from "./settings.js";
import { SYSTEM_PROMPT } from "./systemPrompt.js";
import type { Session } from "../sessions/sessionFile.js";
import type { SessionStore } from "../sessions/sessionStore.js";
import type { CodeSelection } from "./explain/prompts.js";

export interface RunOptions {
  /** Add the answer below this panel's answer instead of opening a new panel. */
  panel?: AnswerPanel;
  /** The run may add comments or a summary; refresh the review views as it goes. */
  changesReviews?: boolean;
  /** Where the answer goes in `panel` (e.g. inside one section); by default it's added below what's there. */
  place?: (markdown: string) => void;
  /** Turns the AI's final text into what the panel shows (e.g. hide a JSON spec); the raw text is still returned. */
  present?: (text: string) => string;
  /** What kind of answer a new panel holds ("explain", "review"…), for its saved study session. */
  kind?: string;
  /** The code an explanation is about, saved with the session so its section buttons work after reopening. */
  code?: CodeSelection;
  /** The review this answer is about, so its saved session shows inside that review. */
  reviewId?: string;
}

export interface RunResult {
  panel: AnswerPanel;
  /** The AI finished without error and wasn't stopped. */
  ok: boolean;
  /** The AI's final text, before `present`. */
  text: string;
}

/** Runs the chosen AI provider and shows its progress and answer in an answer panel. */
export class AiRunner {
  /** The most recent panel (read by the integration tests). */
  lastPanel: AnswerPanel | undefined;
  /** Called for every new or reopened panel, to wire what every panel has (each section's prompt). */
  onPanel: (panel: AnswerPanel) => void = () => {};
  private readonly mcpScript: string;

  constructor(
    readonly extensionUri: vscode.Uri,
    private readonly onReviewsChanged: () => void,
    /** Where answers are saved as study sessions. */
    private readonly sessions?: SessionStore,
  ) {
    this.mcpScript = vscode.Uri.joinPath(extensionUri, "dist", "mcp.mjs").fsPath;
  }

  /** Saves the panel as a study session (after every finished run, and when its buttons change). */
  saveSession(panel: AnswerPanel): Promise<void> {
    return this.sessions?.save(panel.toSession()).catch((e) => console.error("CodeStudy: saving the session failed", e)) ?? Promise.resolve();
  }

  /** Reopens a saved study session in a new panel, without running the AI. */
  restore(session: Session): AnswerPanel {
    const panel = new AnswerPanel(this.extensionUri, session.meta.title, this.openCitation, session.meta.id);
    panel.restore(session);
    this.onPanel(panel);
    this.lastPanel = panel;
    return panel;
  }

  /** Opens a `path:line` citation (from an answer or a Playground) in the editor. */
  readonly openCitation = async (target: string) => {
    const repo = await getRepo();
    if (repo) await openCitation(repo.root, target);
  };

  /** The AI's name for titles, e.g. "Claude". */
  get aiName(): string {
    return currentProvider().shortName;
  }

  /** Returns the panel and whether the AI finished, or undefined when there's no repository. */
  async run(title: string, prompt: string, opts: RunOptions = {}): Promise<RunResult | undefined> {
    const repo = await requireRepo();
    if (!repo) return;
    const provider = currentProvider();
    const name = provider.label;
    const abort = new AbortController();
    const panel = opts.panel ?? new AnswerPanel(this.extensionUri, title, this.openCitation);
    if (!opts.panel) {
      Object.assign(panel, { kind: opts.kind ?? "answer", code: opts.code, reviewId: opts.reviewId });
      this.onPanel(panel);
    }
    const show = opts.place ?? ((markdown: string) => (opts.panel ? panel.appendMarkdown(markdown) : panel.setMarkdown(markdown)));
    panel.onStop = () => abort.abort();
    panel.aiName = name;
    panel.setStatus("running", `${name} is working…`);
    if (opts.panel) {
      panel.addStep(`— ${title} —`);
      panel.reveal();
    }
    this.lastPanel = panel;
    const started = Date.now();
    let ok = false;
    let gotResult = false;
    let text = "";

    const onEvent = (e: AiEvent) => {
      if (e.kind === "init" && !e.toolsConnected) panel.addStep(`⚠ CodeStudy tools did not start (${e.toolsStatus})`);
      if (e.kind === "toolError") panel.addStep(`✗ ${e.text.slice(0, 200)}`);
      if (e.kind === "tool") {
        panel.addStep(e.step);
        if (opts.changesReviews && /add_comment|set_review_summary/.test(e.name)) this.onReviewsChanged();
      }
      if (e.kind === "result") {
        gotResult = true;
        if (e.notSignedIn) {
          show(provider.notSignedInHelp());
          panel.setStatus("error", `${name} is not signed in`);
          return;
        }
        if (e.usage) panel.addUsage(title, e.usage);
        ok = e.ok;
        text = e.text;
        show(ok && opts.present ? opts.present(text) : text);
        const secs = Math.round((e.durationMs ?? Date.now() - started) / 1000);
        panel.setStatus(ok ? "done" : "error", ok ? `Done in ${secs}s` : `${name} stopped with an error`);
      }
    };

    const rule = lengthRule(currentLength());
    try {
      const { exitCode, stderr } = await provider.run({
        cwd: repo.root,
        prompt: rule ? `${prompt}\n\n${rule}` : prompt,
        systemPrompt: SYSTEM_PROMPT,
        mcpScript: this.mcpScript,
        signal: abort.signal,
        onEvent,
      });
      if (abort.signal.aborted) panel.setStatus("stopped", "Stopped");
      else if (!gotResult) {
        show("```\n" + (stderr.trim() || `${name} exited with code ${exitCode}`) + "\n```");
        panel.setStatus("error", `${name} did not finish`);
      }
    } catch (e) {
      if (e instanceof AiToolNotFoundError) {
        show(provider.notFoundHelp());
        panel.setStatus("error", `${name} not found`);
        offerSettings(provider);
      } else {
        show("```\n" + String((e as Error).message ?? e) + "\n```");
        panel.setStatus("error", `Failed to start ${name}`);
      }
    } finally {
      if (opts.changesReviews) this.onReviewsChanged();
    }
    const finished = ok && !abort.signal.aborted;
    if (finished) await this.saveSession(panel);
    return { panel, ok: finished, text };
  }
}

/** Not awaited: the command finishes now, and the buttons still work whenever they're clicked. */
function offerSettings(provider: AiProvider) {
  void vscode.window
    .showErrorMessage(`CodeStudy couldn't run ${provider.label}. Install it, or set its path.`, "Set Path", "Choose AI Provider")
    .then((pick) => {
      const setting = pick === "Set Path" ? provider.pathSetting : pick && "codestudy.ai.provider";
      if (setting) void vscode.commands.executeCommand("workbench.action.openSettings", setting);
    });
}

/** Opens a `path:line` citation from an answer in the editor. */
async function openCitation(root: string, target: string) {
  const m = /^(.*):(\d+)$/.exec(target);
  if (!m) return;
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(root), m[1]));
    const line = Math.max(0, Math.min(Number(m[2]) - 1, doc.lineCount - 1));
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(line, 0, line, 0) });
  } catch {
    vscode.window.showWarningMessage(`CodeStudy: ${m[1]} is not in the working tree.`);
  }
}
