import * as vscode from "vscode";
import { visibleComments, type Comment, type Severity, type Thread } from "@codestudy/core";

export const SEVERITY_LABEL: Record<Severity, string> = { note: "📝 Note", question: "❓ Question", defect: "🐞 Defect" };

/** Avatar per kind of author. */
export type Avatars = Record<Comment["authorKind"], vscode.Uri>;

/** A VS Code comment that remembers which stored comment it shows. */
export class ReviewComment implements vscode.Comment {
  body: vscode.MarkdownString;
  mode = vscode.CommentMode.Preview;
  author: vscode.CommentAuthorInformation;
  contextValue: string;
  label?: string;
  timestamp: Date;
  readonly commentId: string;

  constructor(
    c: Comment,
    avatar: vscode.Uri,
    readonly reviewId: string,
    readonly threadId: string,
    /** Who is looking: their own approval decides which approve button shows. */
    user: string,
  ) {
    this.body = new vscode.MarkdownString(c.body);
    this.author = { name: c.author, iconPath: avatar };
    this.timestamp = new Date(c.createdAt);
    // "active" | "suggested" | "editSuggested" | "editApprovedByMe" | "editApplied"; the comment menus key off it
    const approvedByMe = c.approvedBy?.includes(user) ?? false;
    this.contextValue = !c.edit ? c.status : c.status !== "suggested" ? "editApplied" : approvedByMe ? "editApprovedByMe" : "editSuggested";
    if (c.edit) {
      const approvals = c.approvedBy?.length ? ` · 👍 approved by ${c.approvedBy.join(", ")}` : " · waiting for approval";
      this.label = (c.status === "suggested" ? "✏️ Edit suggestion" : `✏️ Edit · applied${c.appliedBy ? ` by ${c.appliedBy}` : ""}`) + approvals;
    } else if (c.authorKind === "ai") this.label = c.status === "suggested" ? "✨ AI suggestion" : "✨ AI";
    this.commentId = c.id;
  }
}

/** Draws one stored thread in a document: its range, comments, type label and resolved state. */
export function createThreadView(
  controller: vscode.CommentController,
  doc: vscode.TextDocument,
  reviewId: string,
  t: Thread,
  avatars: Avatars,
  user: string,
): vscode.CommentThread {
  const last = Math.max(0, doc.lineCount - 1);
  const start = Math.min(t.anchor.startLine - 1, last);
  const end = Math.min(t.anchor.endLine - 1, last);
  const range = new vscode.Range(start, 0, end, doc.lineAt(end).range.end.character);
  const comments = visibleComments(t).map((c) => new ReviewComment(c, avatars[c.authorKind], reviewId, t.id, user));
  const thread = controller.createCommentThread(doc.uri, range, comments);
  thread.label = SEVERITY_LABEL[t.severity] + (t.resolved ? " · ✅ resolved" : "");
  // The thread menus key off it. With ".chat" (the AI wrote in it, or it's a question) it can be opened as a notebook.
  const chat = t.severity === "question" || visibleComments(t).some((c) => c.authorKind === "ai");
  thread.contextValue = (t.resolved ? "resolved" : "open") + (chat ? ".chat" : "");
  thread.state = t.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
  thread.collapsibleState = t.resolved ? vscode.CommentThreadCollapsibleState.Collapsed : vscode.CommentThreadCollapsibleState.Expanded;
  thread.canReply = true;
  return thread;
}
