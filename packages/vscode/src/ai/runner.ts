import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { getRepo, requireRepo } from "../repo.js";
import { lengthRule } from "./length.js";
import { AnswerPanel } from "./panel/answerPanel.js";
import { AiToolNotFoundError, type AiEvent, type AiProvider } from "./providers/provider.js";
import { currentLength, currentProvider } from "./settings.js";
import { SYSTEM_PROMPT } from "./systemPrompt.js";
import { openCitation, resolvePath } from "./citations.js";
import { parseReply, type Reply } from "./notebook/blocks.js";
import { resolveRefs } from "./notebook/refs.js";
import type { Session } from "../sessions/sessionFile.js";
import type { SessionStore } from "../sessions/sessionStore.js";
import type { CodeSelection } from "./explain/prompts.js";

export interface RunOptions {
  /** Run in this notebook instead of opening a new one. */
  panel?: AnswerPanel;
  /** The cell's type (default "chat") and question as shown (default the title). */
  cellType?: string;
  question?: string;
  /** The answer is a cell's JSON (notebook/blocks.ts): parse it into typed blocks, resolve its references. */
  structured?: boolean;
  /** For a free answer: turns the AI's final text into what the cell shows (e.g. hide a JSON spec). */
  present?: (text: string) => string;
  /** The run may add comments or a summary; refresh the review views as it goes. */
  changesReviews?: boolean;
  /** What kind of notebook a new panel holds ("explain", "review"…), for its saved study session. */
  kind?: string;
  /** The code a new notebook is about. */
  code?: CodeSelection;
  /** The review a new notebook is about, so its saved session shows inside that review. */
  reviewId?: string;
  /**
   * The prompt to send when this run starts a conversation rather than continuing the notebook's (`prompt` is then
   * the follow-up). Without it, `prompt` is sent either way.
   */
  freshPrompt?: string;
}

export interface RunResult {
  panel: AnswerPanel;
  cellId: string;
  /** The AI finished without error and wasn't stopped. */
  ok: boolean;
  /** The AI's final text. */
  text: string;
  /** For a structured cell: the reply as read (its blocks before reference checks, proposals, focus). */
  reply?: Reply;
}

/** Runs the chosen AI provider and shows its progress and answer in an answer panel. */
export class AiRunner {
  /** The most recent panel (read by the integration tests). */
  lastPanel: AnswerPanel | undefined;
  /** Called for every new or reopened panel, to wire what every panel has (running cells from its input box). */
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

  /**
   * Runs one notebook cell: adds it (or clears it to run again), shows the AI's steps in it, then its answer. Returns
   * undefined when there's no repository.
   */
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
    const type = opts.cellType ?? "chat";
    const question = opts.question ?? title;
    const cell = panel.addCell(type, question);
    const fail = (markdown: string, status: "error" | "stopped" = "error") => panel.setCellOutput(cell.id, [{ type: "text", text: markdown }], status);
    panel.onStop = () => abort.abort();
    panel.aiName = name;
    panel.setStatus("running", `${name} is working…`);
    panel.reveal();
    this.lastPanel = panel;
    const started = Date.now();
    let ok = false;
    let gotResult = false;
    let text = "";
    let reply: Reply | undefined;
    let done: Promise<void> = Promise.resolve();
    /** The conversation to continue was gone: the run is retried as a new one, so this error isn't shown. */
    let lostConversation = false;

    const onEvent = (e: AiEvent) => {
      if (e.kind === "init" && !e.toolsConnected) panel.cellStep(cell.id, `⚠ CodeStudy tools did not start (${e.toolsStatus})`);
      if (e.kind === "toolError") panel.cellStep(cell.id, `✗ ${e.text.slice(0, 200)}`);
      if (e.kind === "tool") {
        panel.cellStep(cell.id, e.step);
        if (opts.changesReviews && /add_comment|set_review_summary/.test(e.name)) this.onReviewsChanged();
      }
      if (e.kind === "result") {
        if (!e.ok && LOST.test(e.text) && panel.conversation) {
          lostConversation = true;
          return;
        }
        gotResult = true;
        if (e.notSignedIn) {
          fail(provider.notSignedInHelp());
          panel.setStatus("error", `${name} is not signed in`);
          return;
        }
        if (e.usage) panel.cellUsage(cell.id, e.usage);
        ok = e.ok;
        text = e.text;
        const secs = Math.round((e.durationMs ?? Date.now() - started) / 1000);
        if (!ok) {
          fail(text || `${name} stopped with an error`);
          panel.setStatus("error", `${name} stopped with an error`);
          return;
        }
        if (opts.structured) {
          reply = parseReply(text);
          if (!reply.fallback) panel.conversationKnowsFormat = true;
          const parsed = reply;
          done = resolveRefs(parsed.blocks, (p) => resolvePath(repo.root, p)).then((blocks) => {
            panel.setCellOutput(cell.id, blocks);
            panel.setProposals(parsed.proposals);
          });
        } else {
          panel.setCellOutput(cell.id, [{ type: "text", text: opts.present ? opts.present(text) : text }]);
        }
        panel.setStatus("done", `Done in ${secs}s`);
      }
    };

    const rule = lengthRule(currentLength());
    const withRule = (p: string) => (rule ? `${p}\n\n${rule}` : p);
    try {
      // The notebook is one conversation where the provider keeps one. If it's gone (Claude Code cleaned it up),
      // start a new one with the full prompt.
      const attempt = async (continuing: boolean) => {
        const conversation = provider.continues ? { id: continuing ? panel.conversation! : randomUUID(), resume: continuing } : undefined;
        const sent = withRule(continuing ? prompt : (opts.freshPrompt ?? prompt));
        panel.setCellSent(cell.id, { prompt: sent, continued: continuing });
        lostConversation = false;
        const r = await provider.run({ cwd: repo.root, prompt: sent, systemPrompt: SYSTEM_PROMPT, mcpScript: this.mcpScript, signal: abort.signal, onEvent, conversation });
        if (conversation && gotResult && !lostConversation) panel.conversation = conversation.id;
        return r;
      };
      const continuing = provider.continues && !!panel.conversation;
      let { exitCode, stderr } = await attempt(continuing);
      if (continuing && (lostConversation || (!gotResult && LOST.test(stderr)))) {
        panel.conversation = undefined;
        panel.conversationKnowsFormat = false;
        gotResult = false;
        ({ exitCode, stderr } = await attempt(false));
      }
      if (abort.signal.aborted) {
        fail("*Stopped.*", "stopped");
        panel.setStatus("stopped", "Stopped");
      } else if (!gotResult) {
        fail("```\n" + (stderr.trim() || `${name} exited with code ${exitCode}`) + "\n```");
        panel.setStatus("error", `${name} did not finish`);
      }
    } catch (e) {
      if (e instanceof AiToolNotFoundError) {
        fail(provider.notFoundHelp());
        panel.setStatus("error", `${name} not found`);
        offerSettings(provider);
      } else {
        fail("```\n" + String((e as Error).message ?? e) + "\n```");
        panel.setStatus("error", `Failed to start ${name}`);
      }
    } finally {
      if (opts.changesReviews) this.onReviewsChanged();
    }
    await done;
    const finished = ok && !abort.signal.aborted;
    if (finished) await this.saveSession(panel);
    return { panel, cellId: cell.id, ok: finished, text, reply };
  }
}

/** Claude Code's answer when the conversation to resume doesn't exist any more. */
const LOST = /no conversation found|session .*not found/i;

/** Not awaited: the command finishes now, and the buttons still work whenever they're clicked. */
function offerSettings(provider: AiProvider) {
  void vscode.window
    .showErrorMessage(`CodeStudy couldn't run ${provider.label}. Install it, or set its path.`, "Set Path", "Choose AI Provider")
    .then((pick) => {
      const setting = pick === "Set Path" ? provider.pathSetting : pick && "codestudy.ai.provider";
      if (setting) void vscode.commands.executeCommand("workbench.action.openSettings", setting);
    });
}
