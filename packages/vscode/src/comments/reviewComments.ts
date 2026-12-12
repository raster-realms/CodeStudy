import * as vscode from "vscode";
import {
  addReply,
  addThread,
  anchorIn,
  fileAtRevision,
  findThread,
  makeComment,
  setApproved,
  setCommentStatus,
  setResolved,
  setSeverity,
  visibleThreads,
  type Review,
  type Severity,
} from "@codestudy/core";
import { getRepo, userName } from "../repo.js";
import { leftSideLines } from "../reviews/changes.js";
import { applyEditToWorkingTree } from "../reviews/editSuggestions.js";
import { isRevisionUri, parseRevisionUri } from "../uris.js";
import { SEVERITY_LABEL, createThreadView, type Avatars, type ReviewComment } from "./threadView.js";

/**
 * Shows a review's comment threads inside its diff documents (codestudy: URIs that carry a review id),
 * and turns the editor's comment actions into store updates.
 */
export class ReviewComments implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController("codestudy", "CodeStudy");
  private readonly rendered = new Map<string, vscode.CommentThread[]>();
  /** Which stored review and thread each rendered thread shows. */
  private readonly meta = new WeakMap<vscode.CommentThread, { reviewId: string; threadId: string }>();
  private readonly avatars: Avatars;
  private readonly disposables: vscode.Disposable[] = [this.controller];

  constructor(
    extensionUri: vscode.Uri,
    /** Called after this class changes a review, so other views can refresh. */
    private readonly onReviewChanged: () => void,
  ) {
    this.avatars = {
      ai: vscode.Uri.joinPath(extensionUri, "media", "ai.svg"),
      human: vscode.Uri.joinPath(extensionUri, "media", "human.svg"),
    };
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
      vscode.commands.registerCommand("codestudy.thread.followUp", (t: vscode.CommentThread) => {
        const m = this.meta.get(t);
        if (m) return vscode.commands.executeCommand("codestudy.conversation.followUp", m);
      }),
      vscode.commands.registerCommand("codestudy.thread.openChat", (t: vscode.CommentThread) => {
        const m = this.meta.get(t);
        if (m) return vscode.commands.executeCommand("codestudy.conversation.open", m);
      }),
      vscode.commands.registerCommand("codestudy.comment.applyEdit", (c: ReviewComment) => this.applyEdit(c)),
      vscode.commands.registerCommand("codestudy.comment.approveEdit", (c: ReviewComment) => this.approve(c, true)),
      vscode.commands.registerCommand("codestudy.comment.unapproveEdit", (c: ReviewComment) => this.approve(c, false)),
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

  dispose() {
    for (const threads of this.rendered.values()) threads.forEach((t) => t.dispose());
    this.rendered.clear();
    this.disposables.forEach((d) => d.dispose());
  }

  // ---- Rendering ----

  private clear(uri: vscode.Uri) {
    this.rendered.get(uri.toString())?.forEach((t) => t.dispose());
    this.rendered.delete(uri.toString());
  }

  private async render(doc: vscode.TextDocument): Promise<void> {
    if (!isRevisionUri(doc.uri)) return;
    const ref = parseRevisionUri(doc.uri);
    if (!ref?.reviewId || !ref.revision) return;
    const repo = await getRepo();
    const review = await repo?.store.load(ref.reviewId);
    // A diff's left side has the reader's reviewed changes applied: anchors (base lines) move with them.
    const lines = await leftSideLines(doc.uri).catch(() => undefined);
    const user = await this.author();
    // After an update, a comment made on an earlier revision shows where its lines are now.
    const here = repo && review ? visibleThreads(review).filter((t) => t.anchor.path === ref.path) : [];
    const places = await Promise.all(here.map((t) => anchorIn(repo!.git, review!, t.anchor, ref.revision!).catch(() => null)));
    this.clear(doc.uri);
    if (!review) return;
    const threads = here
      .flatMap((t, i) => (places[i] ? [{ ...t, anchor: { ...t.anchor, ...places[i] } }] : []))
      .map((t) => {
        const shown = lines ? { ...t, anchor: { ...t.anchor, startLine: lines.toApplied(t.anchor.startLine), endLine: lines.toApplied(t.anchor.endLine) } } : t;
        const view = createThreadView(this.controller, doc, review.id, shown, this.avatars, user);
        this.meta.set(view, { reviewId: review.id, threadId: t.id });
        return view;
      });
    this.rendered.set(doc.uri.toString(), threads);
  }

  // ---- Actions ----

  /** Run a change against the stored review, then re-render. Errors are shown, not thrown. */
  private async change(reviewId: string, message: string, mutate: (review: Review) => void) {
    const repo = await getRepo();
    if (!repo) return;
    try {
      await repo.store.update(reviewId, mutate, message);
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
      return;
    }
    await this.refreshAll();
    this.onReviewChanged();
  }

  private async author(): Promise<string> {
    const repo = await getRepo();
    return repo ? userName(repo) : "me";
  }

  private async create(reply: vscode.CommentReply) {
    const { thread } = reply;
    const ref = parseRevisionUri(thread.uri);
    const range = thread.range;
    if (!ref?.reviewId || !ref.revision || !range) return;
    const { reviewId, revision, path } = ref;
    const doc = await vscode.workspace.openTextDocument(thread.uri);
    const author = await this.author();
    // On a diff's left side (reviewed changes applied), store the base revision's lines and text.
    const lines = await leftSideLines(thread.uri).catch(() => undefined);
    const repo = lines && (await getRepo());
    const fileContent = (repo && (await fileAtRevision(repo.git, revision, path))) ?? doc.getText();
    const [startLine, endLine] = [range.start.line + 1, range.end.line + 1].map((l) => (lines ? lines.toOld(l) : l));
    // The draft thread VS Code created is replaced by the rendered, stored one.
    thread.dispose();
    await this.change(reviewId, `comment by ${author}`, (r) => {
      const comment = makeComment(author, "human", reply.text);
      addThread(r, { path, revision, fileContent, startLine, endLine, comment });
    });
  }

  private async reply(reply: vscode.CommentReply) {
    const m = this.meta.get(reply.thread);
    if (!m) return;
    const author = await this.author();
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

  /** Approve an edit suggestion, or take your approval back. Everyone approves for themselves; files don't change. */
  private async approve(c: ReviewComment, approved: boolean) {
    const user = await this.author();
    await this.change(c.reviewId, approved ? `approve edit (${user})` : `withdraw approval (${user})`, (r) =>
      setApproved(r, c.threadId, c.commentId, user, approved),
    );
  }

  /** Apply an edit suggestion to your working-tree file, then mark it applied (by you) and resolve its thread. */
  private async applyEdit(c: ReviewComment) {
    const repo = await getRepo();
    const review = repo && (await repo.store.load(c.reviewId));
    if (!repo || !review) return;
    const thread = findThread(review, c.threadId);
    const edit = thread.comments.find((x) => x.id === c.commentId)?.edit;
    if (!edit) return;
    try {
      await applyEditToWorkingTree(repo, thread.anchor.path, edit);
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
      return;
    }
    const user = await this.author();
    await this.change(c.reviewId, "apply edit suggestion", (r) => {
      setCommentStatus(r, c.threadId, c.commentId, "active");
      const applied = findThread(r, c.threadId).comments.find((x) => x.id === c.commentId);
      if (applied) applied.appliedBy = user;
      setResolved(r, c.threadId, true);
    });
    void vscode.window.showInformationMessage(`CodeStudy: edit applied to ${thread.anchor.path}.`);
  }

  private async setStatus(c: ReviewComment, status: "active" | "dismissed") {
    const message = status === "active" ? "accept suggestion" : "dismiss suggestion";
    await this.change(c.reviewId, message, (r) => setCommentStatus(r, c.threadId, c.commentId, status));
  }
}
