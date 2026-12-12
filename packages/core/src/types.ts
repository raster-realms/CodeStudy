/** What a review covers. */
export type ReviewTarget =
  | { kind: "commit"; commit: string }
  | { kind: "range"; base: string; head: string }
  | { kind: "fileHistory"; path: string; ref?: string }
  /** Uncommitted changes: `commit` is a snapshot of the working tree whose parent is the HEAD it was taken on. */
  | { kind: "worktree"; commit: string };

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
  /** An edit suggestion: lines of the thread's file to replace. "suggested" until approved (applied) or dismissed. */
  edit?: EditSuggestion;
  /** Edit suggestions: the people (git user names) who approved it, in the order they did. */
  approvedBy?: string[];
  /** Edit suggestions: who applied it to their working tree ("active" status from then on). */
  appliedBy?: string;
}

/** Replace `oldLines` (starting at `startLine` of the thread's revision) with `newLines`. */
export interface EditSuggestion {
  /** 1-based first line replaced; for a pure insertion, the line the new lines come after (0 = top). */
  startLine: number;
  oldLines: string[];
  newLines: string[];
}

export type Severity = "note" | "question" | "defect";

export interface Thread {
  id: string;
  anchor: Anchor;
  severity: Severity;
  resolved: boolean;
  comments: Comment[];
  /** What an AI review conversation covers: "review" (all of it) or "review:<path>". Reviewing that again reopens it. */
  topic?: string;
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
  /** Commits in the review, oldest first. For uncommitted changes, the snapshots taken: the first and one per update. */
  revisions: Revision[];
  files: ReviewFile[];
  threads: Thread[];
  summary?: string;
  /** reviewer -> paths they marked as read. */
  readBy: Record<string, string[]>;
  /** reviewer -> path -> ids of the changes (diff hunks, base to last commit) they marked as reviewed. */
  reviewedChanges?: Record<string, Record<string, string[]>>;
  /** In the trash: hidden from the main list until restored or deleted. */
  trashed?: boolean;
  trashedAt?: string;
  /** People (git user names) who pinned this review to the top of their list. */
  trackedBy?: string[];
  /** People who archived this review: it moves to their Archive folder; others' lists don't change. */
  archivedBy?: string[];
}
