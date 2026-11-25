/** What a review covers. */
export type ReviewTarget =
  | { kind: "commit"; commit: string }
  | { kind: "range"; base: string; head: string }
  | { kind: "fileHistory"; path: string; ref?: string };

export type ReviewState = "draft" | "open" | "summarized" | "closed";

export interface Revision {
  sha: string;
  parents: string[];
  author: string;
  /** ISO 8601 author date. */
  date: string;
  subject: string;
}

export type FileStatus = "A" | "M" | "D" | "R" | "C" | "T";

export interface ReviewFile {
  path: string;
  status: FileStatus;
  /** Set for renames and copies. */
  oldPath?: string;
}

/** Where a comment thread is attached. The context hash lets us re-find the lines after the code moves. */
export interface Anchor {
  path: string;
  revision: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  contextHash: string;
}

export type AuthorKind = "human" | "ai";

export interface Comment {
  id: string;
  author: string;
  authorKind: AuthorKind;
  body: string;
  createdAt: string;
  /** AI comments start as "suggested" until a human accepts or dismisses them. */
  status: "active" | "suggested" | "dismissed";
}

export type Severity = "note" | "question" | "defect";

export interface Thread {
  id: string;
  anchor: Anchor;
  severity: Severity;
  resolved: boolean;
  comments: Comment[];
}

export interface Review {
  schema: 1;
  id: string;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  state: ReviewState;
  target: ReviewTarget;
  /** Base revision the first diff is taken against (null for a root commit). */
  base: string | null;
  /** Commits in the review, oldest first. */
  revisions: Revision[];
  files: ReviewFile[];
  threads: Thread[];
  summary?: string;
  /** reviewer -> paths they marked as read. */
  readBy: Record<string, string[]>;
  /** In the trash: hidden from the main list until restored or deleted. */
  trashed?: boolean;
  trashedAt?: string;
  /** People (git user names) who pinned this review to the top of their list. */
  trackedBy?: string[];
}
