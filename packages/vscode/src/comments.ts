import * as vscode from "vscode";
import {
  ReviewStore,
  addReply,
  addThread,
  makeComment,
  setCommentStatus,
  setResolved,
  setSeverity,
  visibleComments,
  visibleThreads,
  type Comment,
  type Severity,
  type Thread,
} from "@codestudy/core";
import { SCHEME, parseRevisionUri } from "./uris.js";

const SEVERITY_LABEL: Record<Severity, string> = { note: "📝 Note", question: "❓ Question", defect: "🐞 Defect" };

/** Avatars for comment authors, set once on activation. */
const avatars: { ai?: vscode.Uri; human?: vscode.Uri } = {};
export function setAvatars(extensionUri: vscode.Uri) {
  avatars.ai = vscode.Uri.joinPath(extensionUri, "media", "ai.svg");
  avatars.human = vscode.Uri.joinPath(extensionUri, "media", "human.svg");
}

/** A VS Code comment that remembers which stored comment it shows. */
class ReviewComment implements vscode.Comment {
  body: vscode.MarkdownString;
  mode = vscode.CommentMode.Preview;
  author: vscode.CommentAuthorInformation;
  contextValue: string;
  label?: string;
  timestamp: Date;
  readonly commentId: string;

  constructor(
    c: Comment,
    readonly reviewId: string,
    readonly threadId: string,
  ) {
    this.body = new vscode.MarkdownString(c.body);
    this.author = { name: c.author, iconPath: c.authorKind === "ai" ? avatars.ai : avatars.human };
    this.timestamp = new Date(c.createdAt);
    this.contextValue = c.status; // "active" | "suggested"
    if (c.authorKind === "ai") this.label = c.status === "suggested" ? "✨ AI suggestion" : "✨ AI";
    this.commentId = c.id;
  }
}

interface ThreadMeta {
  reviewId: string;
  threadId: string;
}

/**
 * Shows a review's comment threads inside its diff documents (codestudy: URIs that carry a review id),
 * and turns the editor's comment actions into store updates.
 */
export class ReviewComments implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController("codestudy", "CodeStudy");
  private readonly rendered = new Map<string, vscode.CommentThread[]>();
  private readonly meta = new WeakMap<vscode.CommentThread, ThreadMeta>();
  private readonly disposables: vscode.Disposable[] = [this.controller];

  constructor(
    private readonly getStore: () => Promise<ReviewStore | null>,
    private readonly userName: () => Promise<string>,
    /** Called after this class changes a review, so other views can refresh. */
    private readonly onReviewChanged: () => void,
  ) {
    this.controller.options = { prompt: "Add a review comment", placeHolder: "Markdown supported" };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (doc) => {
        const ref = parseRevisionUri(doc.uri);
        if (!ref?.reviewId || !ref.revision || doc.lineCount === 0) return [];
        return [new vscode.Range(0, 0, doc.lineCount - 1, 0)];
      },
    };

    this.disposables.push(
      vscode.workspace.onDidOpenTextDocument((doc) => void this.render(doc)),
      vscode.workspace.onDidCloseTextDocument((doc) => this.clear(doc.uri)),
      vscode.commands.registerCommand("codestudy.comment.create", (r: vscode.CommentReply) => this.create(r)),
      vscode.commands.registerCommand("codestudy.comment.reply", (r: vscode.CommentReply) => this.reply(r)),
      vscode.commands.registerCommand("codestudy.thread.resolve", (t: vscode.CommentThread) => this.resolve(t, true)),
      vscode.commands.registerCommand("codestudy.thread.reopen", (t: vscode.CommentThread) => this.resolve(t, false)),
      vscode.commands.registerCommand("codestudy.thread.severity", (t: vscode.CommentThread) => this.severity(t)),
      vscode.commands.registerCommand("codestudy.comment.accept", (c: ReviewComment) => this.setStatus(c, "active")),
      vscode.commands.registerCommand("codestudy.comment.dismiss", (c: ReviewComment) => this.setStatus(c, "dismissed")),
    );
  }

  /** Threads currently shown in a document (used by the integration tests). */
  renderedThreads(uri: string): vscode.CommentThread[] {
    return this.rendered.get(uri) ?? [];
  }

  /** Re-render threads in every open review document. */
  async refreshAll(): Promise<void> {
    await Promise.all(vscode.workspace.textDocuments.map((d) => this.render(d)));
  }

  private clear(uri: vscode.Uri) {
    const key = uri.toString();
    this.rendered.get(key)?.forEach((t) => t.dispose());
    this.rendered.delete(key);
  }

  private async render(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== SCHEME) return;
    const ref = parseRevisionUri(doc.uri);
    if (!ref?.reviewId || !ref.revision) return;
    const store = await this.getStore();
    const review = store && (await store.load(ref.reviewId));
    this.clear(doc.uri);
    if (!review) return;

    const threads: vscode.CommentThread[] = [];
    for (const t of visibleThreads(review)) {
      if (t.anchor.path !== ref.path || t.anchor.revision !== ref.revision) continue;
      threads.push(this.createThread(doc, review.id, t));
    }
    this.rendered.set(doc.uri.toString(), threads);
  }

  private createThread(doc: vscode.TextDocument, reviewId: string, t: Thread): vscode.CommentThread {
    const last = Math.max(0, doc.lineCount - 1);
    const start = Math.min(t.anchor.startLine - 1, last);
    const end = Math.min(t.anchor.endLine - 1, last);
    const range = new vscode.Range(start, 0, end, doc.lineAt(end).range.end.character);
    const comments = visibleComments(t).map((c) => new ReviewComment(c, reviewId, t.id));
    const thread = this.controller.createCommentThread(doc.uri, range, comments);
    thread.label = SEVERITY_LABEL[t.severity] + (t.resolved ? " · ✅ resolved" : "");
    thread.contextValue = t.resolved ? "resolved" : "open";
    thread.state = t.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
    thread.collapsibleState = t.resolved
      ? vscode.CommentThreadCollapsibleState.Collapsed
      : vscode.CommentThreadCollapsibleState.Expanded;
    thread.canReply = true;
    this.meta.set(thread, { reviewId, threadId: t.id });
    return thread;
  }

  /** Run a change against the stored review, then re-render. Errors are shown, not thrown. */
  private async change(reviewId: string, message: string, mutate: Parameters<ReviewStore["update"]>[1]) {
    const store = await this.getStore();
    if (!store) return;
    try {
      await store.update(reviewId, mutate, message);
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
      return;
    }
    await this.refreshAll();
    this.onReviewChanged();
  }

  private async create(reply: vscode.CommentReply) {
    const thread = reply.thread;
    const ref = parseRevisionUri(thread.uri);
    if (!ref?.reviewId || !ref.revision || !thread.range) return;
    const doc = await vscode.workspace.openTextDocument(thread.uri);
    const author = await this.userName();
    const { reviewId, revision, path } = ref;
    const range = thread.range;
    // The draft thread VS Code created is replaced by the rendered, stored one.
    thread.dispose();
    await this.change(reviewId, `comment by ${author}`, (r) => {
      addThread(r, {
        path,
        revision,
        fileContent: doc.getText(),
        startLine: range.start.line + 1,
        endLine: range.end.line + 1,
        comment: makeComment(author, "human", reply.text),
      });
    });
  }

  private async reply(reply: vscode.CommentReply) {
    const m = this.meta.get(reply.thread);
    if (!m) return;
    const author = await this.userName();
    await this.change(m.reviewId, `reply by ${author}`, (r) => addReply(r, m.threadId, makeComment(author, "human", reply.text)));
  }

  private async resolve(thread: vscode.CommentThread, resolved: boolean) {
    const m = this.meta.get(thread);
    if (m) await this.change(m.reviewId, resolved ? "resolve thread" : "reopen thread", (r) => setResolved(r, m.threadId, resolved));
  }

  private async severity(thread: vscode.CommentThread) {
    const m = this.meta.get(thread);
    if (!m) return;
    const picked = await vscode.window.showQuickPick(
      (Object.keys(SEVERITY_LABEL) as Severity[]).map((s) => ({ label: SEVERITY_LABEL[s], severity: s })),
      { placeHolder: "Thread type" },
    );
    if (picked) await this.change(m.reviewId, `mark ${picked.severity}`, (r) => setSeverity(r, m.threadId, picked.severity));
  }

  private async setStatus(c: ReviewComment, status: "active" | "dismissed") {
    await this.change(c.reviewId, status === "active" ? "accept suggestion" : "dismiss suggestion", (r) =>
      setCommentStatus(r, c.threadId, c.commentId, status),
    );
  }

  dispose() {
    for (const threads of this.rendered.values()) threads.forEach((t) => t.dispose());
    this.rendered.clear();
    this.disposables.forEach((d) => d.dispose());
  }
}
