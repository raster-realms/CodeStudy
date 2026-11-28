import * as vscode from "vscode";
import {
  isFileReviewed,
  pendingSuggestions,
  reviewedCount,
  shelfOf,
  shortSha,
  visibleComments,
  visibleThreads,
  type Review,
  type ReviewFile,
  type Shelf,
} from "@codestudy/core";
import { getRepo, userName } from "../repo.js";
import type { SessionMeta } from "../sessions/sessionFile.js";
import { sessionItem } from "../sessions/sessionItem.js";
import type { SessionStore } from "../sessions/sessionStore.js";

/** The sidebar's folders, like a mail client: always shown, each with a count. */
export type Folder = "tracked" | "active" | "sessions" | "trash";

/** A row in the sidebar: folder → review → files [→ ✓ Reviewed → files], or folder → study session. */
export type Node =
  | { kind: "group"; folder: Folder; reviews: Review[]; sessions: SessionMeta[] }
  | { kind: "review"; review: Review; shelf: Shelf; reviewed: number }
  | { kind: "session"; session: SessionMeta; trashed: boolean }
  | { kind: "reviewedGroup"; review: Review; files: ReviewFile[] }
  | { kind: "reviewSessions"; review: Review; sessions: SessionMeta[] }
  | { kind: "file"; review: Review; file: ReviewFile; reviewed: boolean };

const icon = (name: string, color: string) => new vscode.ThemeIcon(name, new vscode.ThemeColor(color));
const TRASH_ICON = icon("trash", "descriptionForeground");

const FOLDERS: Record<Folder, { label: string; icon: vscode.ThemeIcon; expanded: boolean }> = {
  tracked: { label: "Tracking", icon: icon("pinned", "charts.orange"), expanded: true },
  active: { label: "Reviews", icon: icon("checklist", "charts.blue"), expanded: true },
  sessions: { label: "Study sessions", icon: icon("book", "charts.green"), expanded: true },
  trash: { label: "Trash", icon: TRASH_ICON, expanded: false },
};

/** Teal sparkle: AI suggestions wait for you. Yellow: open threads. Green: all threads resolved. */
function reviewIcon(r: Review, pendingAi: number): vscode.ThemeIcon {
  if (pendingAi) return icon("sparkle", "terminal.ansiCyan");
  const threads = visibleThreads(r);
  if (threads.some((t) => !t.resolved)) return icon("comment-discussion", "charts.yellow");
  if (threads.length || r.summary) return icon("pass-filled", "charts.green");
  return icon({ fileHistory: "history", commit: "git-commit", range: "git-pull-request" }[r.target.kind], "charts.blue");
}

/** The CodeStudy sidebar: Tracking, Reviews, Study sessions and Trash. */
export class ReviewTree implements vscode.TreeDataProvider<Node> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly sessions: SessionStore) {
    sessions.onDidChange(() => this.refresh());
  }

  refresh() {
    this.changed.fire();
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
      const answers = sessions.filter((s) => s.reviewId === node.review.id && !s.trashed);
      return [
        ...todo.map((file): Node => ({ kind: "file", review: node.review, file, reviewed: false })),
        ...(done.length ? [{ kind: "reviewedGroup", review: node.review, files: done } as Node] : []),
        ...(answers.length ? [{ kind: "reviewSessions", review: node.review, sessions: answers } as Node] : []),
      ];
    }
    if (node?.kind === "reviewedGroup") return node.files.map((file) => ({ kind: "file", review: node.review, file, reviewed: true }));
    if (node?.kind === "reviewSessions") return node.sessions.map((session) => ({ kind: "session", session, trashed: false }));
    if (node) return [];

    const repo = await getRepo();
    if (!repo) return [];
    const [reviews, sessions, user] = await Promise.all([repo.store.loadAll(), this.sessions.list(), userName(repo)]);
    reviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const by: Record<Shelf, Review[]> = { tracked: [], active: [], trash: [] };
    for (const r of reviews) by[shelfOf(r, user)].push(r);
    // A review's own answers show inside the review; answers whose review is gone fall back to Study sessions.
    const ids = new Set(reviews.map((r) => r.id));
    const standalone = sessions.filter((s) => !s.trashed && !(s.reviewId && ids.has(s.reviewId)));
    const group = (folder: Folder, rs: Review[], ss: SessionMeta[]): Node => ({ kind: "group", folder, reviews: rs, sessions: ss });
    return [
      group("tracked", by.tracked, []),
      group("active", by.active, []),
      group("sessions", [], standalone),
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
    const parts = [r.id, `${reviewed}/${r.files.length} reviewed`, `${r.revisions.length} commit(s)`, pending ? `${pending} AI to review` : ""];
    item.description = parts.filter(Boolean).join(" · ");
    item.iconPath = reviewIcon(r, pending);
  }
  const commits = r.revisions.map((c) => `- \`${shortSha(c.sha)}\` ${c.subject} — ${c.author}`).join("\n");
  item.tooltip = new vscode.MarkdownString(`**${r.title}** (${r.id})\n\n${commits}` + (r.summary ? `\n\n---\n${r.summary}` : ""));
  // "review.active" | "review.tracked" | "review.trash"; the menus key off these.
  item.contextValue = `review.${shelf}`;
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

/** A file of a review: its change, how many comments it has (and how many threads are open), click to open its diff. */
function fileItem(node: Extract<Node, { kind: "file" }>): vscode.TreeItem {
  const { file, review, reviewed } = node;
  const item = new vscode.TreeItem(file.path, vscode.TreeItemCollapsibleState.None);
  const threads = visibleThreads(review).filter((t) => t.anchor.path === file.path);
  const comments = threads.reduce((n, t) => n + visibleComments(t).length, 0);
  const open = threads.filter((t) => !t.resolved).length;
  item.description = [file.status, comments && `💬 ${comments}`, open && `${open} open`].filter(Boolean).join(" · ");
  item.tooltip = `${file.path}\n${comments} comment(s) in ${threads.length} thread(s), ${open} open${reviewed ? "\nMarked as reviewed" : ""}`;
  item.iconPath = vscode.ThemeIcon.File;
  item.resourceUri = vscode.Uri.file(file.path);
  item.contextValue = reviewed ? "file.reviewed" : "file";
  item.command = { command: "codestudy.openFileDiff", title: "Open diff", arguments: [node] };
  return item;
}
