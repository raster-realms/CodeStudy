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

/** AI suggestions waiting for a human to accept or dismiss them. */
export function pendingSuggestions(review: Review): number {
  return review.threads.reduce((n, t) => n + t.comments.filter((c) => c.status === "suggested" && !c.edit).length, 0);
}

/** Edit suggestions waiting to be approved or dismissed. */
export function pendingEdits(review: Review): number {
  return review.threads.reduce((n, t) => n + t.comments.filter((c) => c.status === "suggested" && c.edit).length, 0);
}

/** Approve an edit suggestion, or take the approval back, for one person. Others' approvals don't change. */
export function setApproved(review: Review, threadId: string, commentId: string, user: string, approved: boolean): void {
  const comment = findThread(review, threadId).comments.find((c) => c.id === commentId);
  if (!comment) throw new Error(`Comment ${commentId} not found`);
  const others = (comment.approvedBy ?? []).filter((u) => u !== user);
  comment.approvedBy = approved ? [...others, user] : others;
  if (!comment.approvedBy.length) delete comment.approvedBy;
}

/** The anchor path of review-level conversations: about the review as a whole, not a file. */
export const REVIEW_LEVEL = "";

/** A conversation about the review as a whole: a question thread with no file or lines. */
export function addConversation(review: Review, comment: Comment, topic?: string): Thread {
  const thread: Thread = {
    id: id("t"),
    anchor: { path: REVIEW_LEVEL, revision: "", startLine: 0, endLine: 0, contextHash: "" },
    severity: "question",
    resolved: false,
    comments: [comment],
    ...(topic && { topic }),
  };
  review.threads.push(thread);
  return thread;
}

/** The review's review-level conversations, oldest first. */
export function reviewConversations(review: Review): Thread[] {
  return review.threads.filter((t) => t.anchor.path === REVIEW_LEVEL);
}

/** What an AI review of a whole review, or of one of its files, is kept under (Thread.topic). */
export const reviewTopic = (path?: string) => (path ? `review:${path}` : "review");

/** The latest saved AI review of a file (or of the whole review), if there is one. */
export function findReviewConversation(review: Review, path?: string): Thread | undefined {
  return reviewConversations(review)
    .filter((t) => {
      const shown = visibleComments(t);
      if (!shown.length) return false;
      // Saved before threads had a topic: the first message says what was reviewed.
      const first = t.comments[0].body;
      return t.topic ? t.topic === reviewTopic(path) : path ? first === `Review ${path}` : /^Review ".*"$/.test(first);
    })
    .at(-1);
}
