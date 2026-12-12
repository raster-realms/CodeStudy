import * as vscode from "vscode";
import {
  revisionFiles,
  fileReviewers,
  isFileReviewed,
  pendingEdits,
  reviewConversations,
  reviewProgress,
  pendingSuggestions,
  reviewedChangeCount,
  reviewedCount,
  shelfOf,
  shortSha,
  visibleComments,
  visibleThreads,
  type Review,
  type ReviewFile,
  type Revision,
  type Shelf,
  type Thread,
} from "@codestudy/core";
import { conversationTitle } from "./conversations.js";
import { getRepo, userName } from "../repo.js";
import type { SessionMeta } from "../sessions/sessionFile.js";
import { sessionItem } from "../sessions/sessionItem.js";
import type { SessionStore } from "../sessions/sessionStore.js";

/** The sidebar's folders, like a mail client: always shown, each with a count. */
export type Folder = "tracked" | "active" | "sessions" | "archive" | "trash";

/** A row in the sidebar: folder → review → files [→ ✓ Reviewed → files], or folder → study session. */
export type Node =
  | { kind: "group"; folder: Folder; reviews: Review[]; sessions: SessionMeta[] }
  | { kind: "review"; review: Review; shelf: Shelf; reviewed: number }
  | { kind: "session"; session: SessionMeta; trashed: boolean }
  | { kind: "reviewedGroup"; review: Review; files: ReviewFile[] }
  | { kind: "reviewSessions"; review: Review; sessions: SessionMeta[] }
  | { kind: "conversations"; review: Review; threads: Thread[] }
  | { kind: "conversation"; review: Review; thread: Thread }
  | { kind: "folder"; review: Review; path: string; label: string; files: ReviewFile[]; reviewed: boolean; user: string; revision?: number }
  | { kind: "revisions"; review: Review; shown?: number }
  /** A choice in Revisions: all changes together (`index` undefined), or one revision on its own. */
  | { kind: "revision"; review: Review; index?: number; shown: boolean; files: number }
  /** `revision`: the file as one revision changed it (shown on its own), without marks. */
  | { kind: "file"; review: Review; file: ReviewFile; reviewed: boolean; changesReviewed: number; inTree?: boolean; revision?: number };

/** How a review's files show: grouped in folders, or one flat list of paths. */
export const FILES_VIEW_SETTING = "codestudy.files.viewAs";
const asTree = () => vscode.workspace.getConfiguration().get<string>(FILES_VIEW_SETTING, "tree") !== "list";

/**
 * Rows for files under `prefix`: folders first (a chain of single-child folders shown as one row, "src/core"),
 * then files. In list mode, every file with its full path.
 */
function fileRows(review: Review, files: ReviewFile[], reviewed: boolean, user: string, prefix = "", revision?: number): Node[] {
  const file = (f: ReviewFile): Node => ({ kind: "file", review, file: f, reviewed, changesReviewed: reviewedChangeCount(review, user, f.path), inTree: asTree(), revision });
  if (!asTree()) return files.map(file);
  const folders = new Map<string, ReviewFile[]>();
  const here: ReviewFile[] = [];
  for (const f of files) {
    const rest = f.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) here.push(f);
    else folders.set(rest.slice(0, slash), [...(folders.get(rest.slice(0, slash)) ?? []), f]);
  }
  const rows: Node[] = [...folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, inside]) => {
    let label = name;
    let path = prefix + name + "/";
    // Compact: while everything below is in one subfolder, show it on the same row.
    for (;;) {
      const next = inside.map((f) => f.path.slice(path.length).split("/"));
      if (next.some((parts) => parts.length < 2) || new Set(next.map((parts) => parts[0])).size !== 1) break;
      label += "/" + next[0][0];
      path += next[0][0] + "/";
    }
    return { kind: "folder", review, path, label, files: inside, reviewed, user, revision };
  });
  return [...rows, ...here.sort((a, b) => a.path.localeCompare(b.path)).map(file)];
}

const icon = (name: string, color: string) => new vscode.ThemeIcon(name, new vscode.ThemeColor(color));
const TRASH_ICON = icon("trash", "descriptionForeground");

const FOLDERS: Record<Folder, { label: string; icon: vscode.ThemeIcon; expanded: boolean }> = {
  tracked: { label: "Tracking", icon: icon("pinned", "charts.orange"), expanded: true },
  active: { label: "Reviews", icon: icon("checklist", "charts.blue"), expanded: true },
  sessions: { label: "Study sessions", icon: icon("book", "charts.green"), expanded: true },
  archive: { label: "Archive", icon: icon("archive", "descriptionForeground"), expanded: false },
  trash: { label: "Trash", icon: TRASH_ICON, expanded: false },
};

/** Teal sparkle: AI suggestions wait for you. Yellow: open threads. Green: all threads resolved. */
function reviewIcon(r: Review, pendingAi: number): vscode.ThemeIcon {
  if (pendingAi) return icon("sparkle", "terminal.ansiCyan");
  const threads = visibleThreads(r);
  if (threads.some((t) => !t.resolved)) return icon("comment-discussion", "charts.yellow");
  if (threads.length || r.summary) return icon("pass-filled", "charts.green");
  return icon({ fileHistory: "history", commit: "git-commit", range: "git-pull-request", worktree: "diff" }[r.target.kind], "charts.blue");
}

/** The CodeStudy sidebar: Tracking, Reviews, Study sessions and Trash. */
export class ReviewTree implements vscode.TreeDataProvider<Node> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly sessions: SessionStore) {
    sessions.onDidChange(() => this.refresh());
  }

  /** The revision each review shows on its own; the others show all changes. */
  private readonly shown = new Map<string, number>();

  /** Shows one revision of a review's changes in its file list, or (undefined) all of them. */
  showRevision(reviewId: string, index: number | undefined) {
    if (index === undefined) this.shown.delete(reviewId);
    else this.shown.set(reviewId, index);
    this.refresh();
  }

  refresh() {
    this.changed.fire();
  }

  /** What a revision changed; it never changes itself. */
  private readonly revisionFiles = new Map<string, Promise<ReviewFile[]>>();
  private filesOf(revision: Revision): Promise<ReviewFile[]> {
    let files = this.revisionFiles.get(revision.sha);
    if (!files) {
      files = getRepo().then((repo) => (repo ? revisionFiles(repo.git, revision) : []));
      files.catch(() => this.revisionFiles.delete(revision.sha));
      this.revisionFiles.set(revision.sha, files);
    }
    return files;
  }

  private async user(): Promise<string> {
    const repo = await getRepo();
    return repo ? userName(repo) : "me";
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case "group":
        return folderItem(node.folder, node.reviews.length + node.sessions.length);
      case "review":
        return reviewItem(node.review, node.shelf, node.reviewed);
      case "session":
        return sessionItem(node.session, node.trashed, node);
      case "reviewedGroup":
        return reviewedGroupItem(node.review, node.files.length);
      case "reviewSessions":
        return reviewSessionsItem(node.review, node.sessions.length);
      case "conversations":
        return conversationsItem(node.review, node.threads.length);
      case "conversation":
        return conversationItem(node);
      case "revisions":
        return revisionsItem(node);
      case "revision":
        return revisionItem(node);
      case "folder":
        return folderRowItem(node);
      case "file":
        return fileItem(node);
    }
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node?.kind === "group") {
      const shelf: Shelf = node.folder === "sessions" ? "active" : node.folder;
      const user = await this.user();
      return [
        ...node.reviews.map((review): Node => ({ kind: "review", review, shelf, reviewed: reviewedCount(review, user) })),
        ...node.sessions.map((session): Node => ({ kind: "session", session, trashed: node.folder === "trash" })),
      ];
    }
    if (node?.kind === "review") {
      // Files still to review first; the ones marked reviewed in a folder of their own; then the review's AI answers.
      const [user, sessions] = await Promise.all([this.user(), this.sessions.list()]);
      const done = node.review.files.filter((f) => isFileReviewed(node.review, user, f.path));
      const todo = node.review.files.filter((f) => !done.includes(f));
      const answers = sessions.filter((s) => s.reviewId === node.review.id && !s.trashed && !s.archived);
      const conversations = visibleThreads(node.review).filter((t) => reviewConversations(node.review).includes(t));
      const { revisions, target } = node.review;
      const pick = this.shown.get(node.review.id);
      const shown = pick !== undefined && pick < revisions.length ? pick : undefined;
      const one = shown !== undefined ? await this.filesOf(revisions[shown]) : undefined;
      return [
        ...(target.kind === "worktree" && revisions.length > 1 ? [{ kind: "revisions", review: node.review, shown } as Node] : []),
        ...(one ? fileRows(node.review, one, false, user, "", shown) : fileRows(node.review, todo, false, user)),
        ...(!one && done.length ? [{ kind: "reviewedGroup", review: node.review, files: done } as Node] : []),
        ...(conversations.length ? [{ kind: "conversations", review: node.review, threads: conversations } as Node] : []),
        ...(answers.length ? [{ kind: "reviewSessions", review: node.review, sessions: answers } as Node] : []),
      ];
    }
    if (node?.kind === "reviewedGroup") return fileRows(node.review, node.files, true, await this.user());
    if (node?.kind === "folder") return fileRows(node.review, node.files, node.reviewed, node.user, node.path, node.revision);
    if (node?.kind === "revisions") {
      const { review, shown } = node;
      const counts = await Promise.all(review.revisions.map(async (r) => (await this.filesOf(r)).length));
      return [
        { kind: "revision", review, shown: shown === undefined, files: review.files.length },
        ...review.revisions.map((_, index): Node => ({ kind: "revision", review, index, shown: shown === index, files: counts[index] })),
      ];
    }
    if (node?.kind === "conversations") return node.threads.map((thread): Node => ({ kind: "conversation", review: node.review, thread }));
    if (node?.kind === "reviewSessions") return node.sessions.map((session) => ({ kind: "session", session, trashed: false }));
    if (node) return [];

    const repo = await getRepo();
    if (!repo) return [];
    const [reviews, sessions, user] = await Promise.all([repo.store.loadAll(), this.sessions.list(), userName(repo)]);
    reviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const by: Record<Shelf, Review[]> = { tracked: [], active: [], archive: [], trash: [] };
    for (const r of reviews) by[shelfOf(r, user)].push(r);
    // A review's own answers show inside the review; answers whose review is gone fall back to Study sessions.
    const ids = new Set(reviews.map((r) => r.id));
    const standalone = sessions.filter((s) => !s.trashed && !s.archived && !(s.reviewId && ids.has(s.reviewId)));
    const group = (folder: Folder, rs: Review[], ss: SessionMeta[]): Node => ({ kind: "group", folder, reviews: rs, sessions: ss });
    return [
      group("tracked", by.tracked, []),
      group("active", by.active, []),
      group("sessions", [], standalone),
      group("archive", by.archive, sessions.filter((s) => s.archived && !s.trashed)),
      group("trash", by.trash, sessions.filter((s) => s.trashed)),
    ];
  }
}

function folderItem(folder: Folder, count: number): vscode.TreeItem {
  const f = FOLDERS[folder];
  const item = new vscode.TreeItem(f.label, f.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `group:${folder}`;
  item.description = String(count);
  item.iconPath = f.icon;
  item.contextValue = `group.${folder}`;
  return item;
}

function reviewItem(r: Review, shelf: Shelf, reviewed: number): vscode.TreeItem {
  const item = new vscode.TreeItem(r.title, vscode.TreeItemCollapsibleState.Collapsed);
  const pending = pendingSuggestions(r);
  if (shelf === "trash") {
    item.description = `${r.id}${r.trashedAt ? ` · trashed ${r.trashedAt.slice(0, 10)}` : ""}`;
    item.iconPath = TRASH_ICON;
  } else {
    const edits = pendingEdits(r);
    const parts = [
      r.id,
      `${reviewed}/${r.files.length} reviewed`,
      r.target.kind === "worktree" ? `uncommitted${r.revisions.length > 1 ? ` · ${r.revisions.length} revisions` : ""}` : `${r.revisions.length} commit(s)`,
      pending ? `${pending} AI to review` : "",
      edits ? `${edits} edit(s) to approve` : "",
    ];
    item.description = parts.filter(Boolean).join(" · ");
    item.iconPath = reviewIcon(r, pending);
  }
  const commits = r.revisions.map((c) => `- \`${shortSha(c.sha)}\` ${c.subject} — ${c.author}`).join("\n");
  const progress = reviewProgress(r).map((p) => `- ${p.user}: ${p.files}/${r.files.length} files reviewed`).join("\n");
  item.tooltip = new vscode.MarkdownString(
    `**${r.title}** (${r.id})\n\n${commits}` + (progress ? `\n\n**Reviewers**\n${progress}` : "") + (r.summary ? `\n\n---\n${r.summary}` : ""),
  );
  // "review.active" | "review.tracked" | "review.archive" | "review.trash"; the menus key off these. Uncommitted changes can be updated.
  item.contextValue = `review.${shelf}${r.target.kind === "worktree" && (shelf === "active" || shelf === "tracked") ? ".uncommitted" : ""}`;
  return item;
}

const when = (r: Revision) => new Date(r.date).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

function revisionsItem({ review, shown }: Extract<Node, { kind: "revisions" }>): vscode.TreeItem {
  const item = new vscode.TreeItem("Revisions", vscode.TreeItemCollapsibleState.Expanded);
  item.id = `revisions:${review.id}`;
  item.description = shown === undefined ? "showing all changes" : `showing revision ${shown + 1}`;
  item.iconPath = icon("versions", "charts.blue");
  item.tooltip = "Choose which changes the files below show";
  item.contextValue = "revisions";
  return item;
}

function revisionItem({ review, index, shown, files }: Extract<Node, { kind: "revision" }>): vscode.TreeItem {
  const item = new vscode.TreeItem(index === undefined ? "All changes" : `Revision ${index + 1}`, vscode.TreeItemCollapsibleState.None);
  item.id = `revision:${review.id}:${index ?? "all"}`;
  const count = `${files} file${files === 1 ? "" : "s"}`;
  item.description = index === undefined ? count : [index ? "" : "original", when(review.revisions[index]), count].filter(Boolean).join(" · ");
  item.iconPath = shown ? icon("circle-filled", "charts.blue") : icon("circle-outline", "descriptionForeground");
  item.tooltip =
    index === undefined ? "Everything, from before the first revision to the last one. Mark changes as reviewed here." : index ? `Only what changed since revision ${index}` : "The changes when the review was created";
  item.contextValue = "revision";
  item.command = { command: "codestudy.review.showRevision", title: "Show", arguments: [review.id, index] };
  return item;
}

function reviewedGroupItem(review: Review, count: number): vscode.TreeItem {
  const item = new vscode.TreeItem("Reviewed", vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `reviewed:${review.id}`;
  item.description = String(count);
  item.iconPath = icon("pass-filled", "charts.green");
  item.contextValue = "reviewedGroup";
  return item;
}

function reviewSessionsItem(review: Review, count: number): vscode.TreeItem {
  const item = new vscode.TreeItem("Questions & AI reviews", vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `answers:${review.id}`;
  item.description = String(count);
  item.iconPath = icon("comment-discussion", "terminal.ansiCyan");
  item.tooltip = "Review with Claude, Review This File and Ask answers about this review";
  item.contextValue = "reviewSessions";
  return item;
}

function folderRowItem(node: Extract<Node, { kind: "folder" }>): vscode.TreeItem {
  const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
  const list = node.revision !== undefined ? `r${node.revision}` : node.reviewed ? "reviewed" : "todo";
  item.id = `folder:${node.review.id}:${list}:${node.path}`;
  item.iconPath = vscode.ThemeIcon.Folder;
  item.resourceUri = vscode.Uri.file(node.path);
  item.description = String(node.files.length);
  item.tooltip = `${node.path}\n${node.files.length} file(s)`;
  item.contextValue = node.revision !== undefined ? "revision.folder" : node.reviewed ? "folder.reviewed" : "folder";
  return item;
}

function conversationsItem(review: Review, count: number): vscode.TreeItem {
  const item = new vscode.TreeItem("Conversations", vscode.TreeItemCollapsibleState.Collapsed);
  item.id = `conversations:${review.id}`;
  item.description = String(count);
  item.iconPath = icon("comment-discussion", "terminal.ansiCyan");
  item.tooltip = "Questions about the review as a whole (Ask about This Review, Review with Claude) and their answers. Shared with the review.";
  item.contextValue = "conversations";
  return item;
}

function conversationItem(node: Extract<Node, { kind: "conversation" }>): vscode.TreeItem {
  const { thread } = node;
  const shown = visibleComments(thread);
  const item = new vscode.TreeItem(conversationTitle(thread), vscode.TreeItemCollapsibleState.None);
  item.id = `conversation:${node.review.id}:${thread.id}`;
  const people = [...new Set(shown.map((c) => c.author))].join(", ");
  item.description = `${shown.length} message${shown.length === 1 ? "" : "s"} · ${people}`;
  item.iconPath = icon(thread.resolved ? "pass-filled" : "comment", thread.resolved ? "charts.green" : "terminal.ansiCyan");
  item.tooltip = new vscode.MarkdownString(shown.map((c) => `**${c.author}**: ${c.body.slice(0, 200)}`).join("\n\n"));
  item.contextValue = "conversation";
  item.command = { command: "codestudy.conversation.open", title: "Open conversation", arguments: [node] };
  return item;
}

/** A file of a review: its change, how many comments it has (and how many threads are open), click to open its diff. */
function fileItem(node: Extract<Node, { kind: "file" }>): vscode.TreeItem {
  const { file, review, reviewed, changesReviewed } = node;
  const item = new vscode.TreeItem(node.inTree ? file.path.split("/").pop()! : file.path, vscode.TreeItemCollapsibleState.None);
  const threads = visibleThreads(review).filter((t) => t.anchor.path === file.path);
  const comments = threads.reduce((n, t) => n + visibleComments(t).length, 0);
  const open = threads.filter((t) => !t.resolved).length;
  const partly = !reviewed && changesReviewed ? `✓ ${changesReviewed} change${changesReviewed > 1 ? "s" : ""}` : "";
  const reviewers = fileReviewers(review, file.path);
  const who = reviewers.length ? `👥 ${reviewers.join(", ")}` : "";
  item.description = [file.status, ...(node.revision !== undefined ? [] : [partly, who]), comments && `💬 ${comments}`, open && `${open} open`].filter(Boolean).join(" · ");
  item.tooltip =
    `${file.path}\n${comments} comment(s) in ${threads.length} thread(s), ${open} open` +
    (reviewers.length ? `\nReviewed by: ${reviewers.join(", ")}` : "\nNobody has marked it as reviewed yet");
  item.iconPath = vscode.ThemeIcon.File;
  item.resourceUri = vscode.Uri.file(file.path);
  // One revision on its own: nothing to mark there.
  item.contextValue = node.revision !== undefined ? "revision.file" : reviewed ? "file.reviewed" : "file";
  item.command = { command: "codestudy.openFileDiff", title: "Open diff", arguments: [node] };
  return item;
}
