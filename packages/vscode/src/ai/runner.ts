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
import { answerMarkdown, recordAnswer, type ReviewThreadTarget } from "../reviews/conversations.js";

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
  /**
   * Checks the AI's final text; returns what to send back when it can't be used (once, in the same cell). `present` is
   * called after it.
   */
  check?: (text: string) => Promise<string | undefined>;
  /** The prompt has all the AI needs: a new conversation starts without tools, which cost tokens. */
  noTools?: boolean;
  /** The run may add comments or a summary; refresh the review views as it goes. */
  changesReviews?: boolean;
  /** What kind of notebook a new panel holds ("explain", "review"…), for its saved study session. */
  kind?: string;
  /** The code a new notebook is about. */
  code?: CodeSelection;
  /** The review a new notebook is about: its questions and answers are kept in that review, not as a study session. */
  reviewId?: string;
  /** For a new notebook: which review thread to keep its answers in (default: a new review-level conversation). */
  reviewThread?: ReviewThreadTarget;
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
    // Notebooks about a review keep their answers in the review itself (see recordAnswer).
    if (panel.reviewThread) return Promise.resolve();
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

  /** A notebook opened without running the AI, for a saved conversation. */
  openPanel(title: string): AnswerPanel {
    const panel = new AnswerPanel(this.extensionUri, title, this.openCitation);
    panel.aiName = currentProvider().label;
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
      Object.assign(panel, { kind: opts.kind ?? "answer", code: opts.code, reviewId: opts.reviewId, reviewThread: opts.reviewThread });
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

    const show = () => panel.setCellOutput(cell.id, [{ type: "text", text: opts.present ? opts.present(text) : text }]);
    const onEvent = (e: AiEvent) => {
      if (e.kind === "init" && !e.toolsConnected) panel.cellStep(cell.id, `⚠ CodeStudy tools did not start (${e.toolsStatus})`);
      if (e.kind === "toolError") panel.cellStep(cell.id, `✗ ${e.text.slice(0, 200)}`);
      if (e.kind === "tool") {
        panel.cellStep(cell.id, e.step);
        if (opts.changesReviews && /add_comment|suggest_edit|set_review_summary/.test(e.name)) this.onReviewsChanged();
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
          if (!reply.fallback) panel.conversationKnows.add(type);
          const parsed = reply;
          done = resolveRefs(parsed.blocks, (p) => resolvePath(repo.root, p)).then((blocks) => {
            panel.setCellOutput(cell.id, blocks);
            panel.setProposals(parsed.proposals);
          });
        } else if (!opts.check) show();
        if (!opts.check) panel.setStatus("done", `Done in ${secs}s`);
      }
    };

    // Cells say their own length, and a checked answer has a fixed form.
    const rule = opts.structured || opts.check ? "" : lengthRule(currentLength());
    const withRule = (p: string) => (rule ? `${p}\n\n${rule}` : p);
    try {
      // The notebook is one conversation where the provider keeps one. If it's gone (Claude Code cleaned it up),
      // start a new one with the full prompt.
      const attempt = async (continuing: boolean, fix?: string) => {
        const conversation = provider.continues ? { id: continuing ? panel.conversation! : randomUUID(), resume: continuing } : undefined;
        const full = withRule(continuing ? prompt : (opts.freshPrompt ?? prompt));
        // A provider without conversations gets the task again, with its answer.
        const sent = !fix ? full : continuing ? fix : `${full}\n\nYou replied:\n${text}\n\n${fix}`;
        panel.setCellSent(cell.id, { prompt: fix ? `${firstSent}\n\n---\n\n${fix}` : (firstSent = sent), continued: fix ? firstContinued : (firstContinued = continuing) });
        lostConversation = false;
        const r = await provider.run({ cwd: repo.root, prompt: sent, systemPrompt: SYSTEM_PROMPT, mcpScript: this.mcpScript, signal: abort.signal, onEvent, conversation, noTools });
        if (conversation && gotResult && !lostConversation) panel.conversation = conversation.id;
        return r;
      };
      let firstSent = "";
      // Within a conversation the tools stay: without them, what Claude has cached of it couldn't be used.
      const noTools = opts.noTools && !(provider.continues && panel.conversation);
      let firstContinued = false;
      const continuing = provider.continues && !!panel.conversation;
      let { exitCode, stderr } = await attempt(continuing);
      if (continuing && (lostConversation || (!gotResult && LOST.test(stderr)))) {
        panel.conversation = undefined;
        panel.conversationKnows.clear();
        gotResult = false;
        ({ exitCode, stderr } = await attempt(false));
      }
      if (opts.check && ok && !abort.signal.aborted) {
        const fix = await opts.check(text);
        if (fix) {
          panel.cellStep(cell.id, "↻ the first version didn't run; correcting it");
          ok = gotResult = false;
          ({ exitCode, stderr } = await attempt(provider.continues && !!panel.conversation, fix));
          if (ok && !abort.signal.aborted) await opts.check(text);
        }
        if (ok) {
          show();
          panel.setStatus("done", `Done in ${Math.round((Date.now() - started) / 1000)}s`);
        }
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
    if (finished) {
      // About a review: the question and answer go into the review (a conversation or a line thread).
      const kept = panel.reviewId && (await recordAnswer(panel, question, answerMarkdown({ text: opts.present ? opts.present(text) : text, reply }), this.aiName));
      if (kept) this.onReviewsChanged();
      else await this.saveSession(panel);
    }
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
