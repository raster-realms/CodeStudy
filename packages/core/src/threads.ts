import { randomBytes } from "node:crypto";
import { contextHash } from "./anchor.js";
import type { AuthorKind, Comment, Review, Severity, Thread } from "./types.js";

const id = (prefix: string) => `${prefix}-${randomBytes(4).toString("hex")}`;

/** Pure operations on a review's comment threads. Use them inside ReviewStore.update(). */

export function makeComment(author: string, authorKind: AuthorKind, body: string): Comment {
  return {
    id: id("c"),
    author,
    authorKind,
    body,
    createdAt: new Date().toISOString(),
    // AI comments wait for a human to accept or dismiss them.
    status: authorKind === "ai" ? "suggested" : "active",
  };
}

export interface NewThread {
  path: string;
  revision: string;
  /** Full file content at `revision`, used to validate the range and hash the anchored lines. */
  fileContent: string;
  startLine: number;
  endLine?: number;
  severity?: Severity;
  comment: Comment;
}

export function addThread(review: Review, t: NewThread): Thread {
  const end = t.endLine ?? t.startLine;
  const lineCount = t.fileContent.split(/\r?\n/).length;
  if (t.startLine < 1 || end < t.startLine || end > lineCount) {
    throw new RangeError(`Line range ${t.startLine}-${end} is outside ${t.path} (${lineCount} lines)`);
  }
  const thread: Thread = {
    id: id("t"),
    anchor: {
      path: t.path,
      revision: t.revision,
      startLine: t.startLine,
      endLine: end,
      contextHash: contextHash(t.fileContent, t.startLine, end),
    },
    severity: t.severity ?? "note",
    resolved: false,
    comments: [t.comment],
  };
  review.threads.push(thread);
  return thread;
}

export function findThread(review: Review, threadId: string): Thread {
  const thread = review.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error(`Thread ${threadId} not found in ${review.id}`);
  return thread;
}

export function addReply(review: Review, threadId: string, comment: Comment): void {
  const thread = findThread(review, threadId);
  thread.comments.push(comment);
  // A reply on a resolved thread reopens the discussion.
  thread.resolved = false;
}

export function setResolved(review: Review, threadId: string, resolved: boolean): void {
  findThread(review, threadId).resolved = resolved;
}

export function setSeverity(review: Review, threadId: string, severity: Severity): void {
  findThread(review, threadId).severity = severity;
}

/** Accept (status "active") or dismiss an AI suggestion. */
export function setCommentStatus(review: Review, threadId: string, commentId: string, status: Comment["status"]): void {
  const comment = findThread(review, threadId).comments.find((c) => c.id === commentId);
  if (!comment) throw new Error(`Comment ${commentId} not found`);
  comment.status = status;
}

export function visibleComments(thread: Thread): Comment[] {
  return thread.comments.filter((c) => c.status !== "dismissed");
}

/** Threads to show: dismissed-only threads are hidden. */
export function visibleThreads(review: Review): Thread[] {
  return review.threads.filter((t) => visibleComments(t).length > 0);
}

export function pendingSuggestions(review: Review): number {
  return review.threads.reduce((n, t) => n + t.comments.filter((c) => c.status === "suggested").length, 0);
}
