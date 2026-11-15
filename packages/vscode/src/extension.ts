import * as vscode from "vscode";
import {
  Git,
  ReviewStore,
  blame,
  fileAtRevision,
  pendingSuggestions,
  reviewsByCommit,
  visibleThreads,
  type Review,
  type ReviewFile,
} from "@codestudy/core";
import { registerClaudeCommands } from "./claude/commands.js";
import { ReviewComments, setAvatars } from "./comments.js";
import { SCHEME, parseRevisionUri, revisionUri } from "./uris.js";

/** Repository context, resolved once from the first workspace folder. */
interface Repo {
  root: string;
  git: Git;
  store: ReviewStore;
}

let repoPromise: Promise<Repo | null> | undefined;

function getRepo(): Promise<Repo | null> {
  repoPromise ??= (async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return null;
    try {
      const root = await new Git(folder.uri.fsPath).toplevel();
      const git = new Git(root);
      return { root, git, store: new ReviewStore(git) };
    } catch {
      return null;
    }
  })();
  return repoPromise;
}

async function requireRepo(): Promise<Repo | undefined> {
  const repo = await getRepo();
  if (!repo) vscode.window.showErrorMessage("CodeStudy: open a folder inside a git repository first.");
  return repo ?? undefined;
}

// ---- Files at a revision, served as read-only virtual documents (see uris.ts) ----

class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const repo = await getRepo();
    const ref = parseRevisionUri(uri);
    if (!repo || !ref?.revision) return "";
    return (await fileAtRevision(repo.git, ref.revision, ref.path)) ?? "";
  }
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "empty");

async function openDiff(file: ReviewFile, from: string | null, to: string, review: Review) {
  const reviewId = review.id;
  const leftRev = file.status === "A" && from === review.base ? null : from;
  const left = revisionUri({ path: file.oldPath ?? file.path, revision: leftRev, reviewId });
  const right = revisionUri({ path: file.path, revision: file.status === "D" ? null : to, reviewId });
  await vscode.commands.executeCommand("vscode.diff", left, right, `${file.path} (${short(from)} ↔ ${short(to)})`);
}

// ---- Tree view: reviews -> files ----

const icon = (name: string, color: string) => new vscode.ThemeIcon(name, new vscode.ThemeColor(color));

/** Purple sparkle: Claude's suggestions wait for you. Yellow: open threads. Green: all threads resolved. */
function reviewIcon(r: Review, pendingAi: number): vscode.ThemeIcon {
  if (pendingAi) return icon("sparkle", "charts.purple");
  const threads = visibleThreads(r);
  if (threads.some((t) => !t.resolved)) return icon("comment-discussion", "charts.yellow");
  if (threads.length || r.summary) return icon("pass-filled", "charts.green");
  return icon(r.target.kind === "fileHistory" ? "history" : r.target.kind === "commit" ? "git-commit" : "git-pull-request", "charts.blue");
}

type Node = { kind: "review"; review: Review } | { kind: "file"; review: Review; file: ReviewFile };

class ReviewTree implements vscode.TreeDataProvider<Node> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  refresh() {
    this.changed.fire();
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === "review") {
      const r = node.review;
      const item = new vscode.TreeItem(r.title, vscode.TreeItemCollapsibleState.Collapsed);
      const pending = pendingSuggestions(r);
      item.description =
        `${r.id} · ${r.state} · ${r.revisions.length} commit(s)` + (pending ? ` · ${pending} AI to review` : "");
      item.tooltip = new vscode.MarkdownString(
        `**${r.title}** (${r.id})\n\n${r.revisions.map((c) => `- \`${short(c.sha)}\` ${c.subject} — ${c.author}`).join("\n")}` +
          (r.summary ? `\n\n---\n${r.summary}` : ""),
      );
      item.iconPath = reviewIcon(r, pending);
      item.contextValue = "review";
      return item;
    }
    const { file, review } = node;
    const item = new vscode.TreeItem(file.path, vscode.TreeItemCollapsibleState.None);
    const fileThreads = visibleThreads(review).filter((t) => t.anchor.path === file.path);
    const open = fileThreads.filter((t) => !t.resolved).length;
    const resolved = fileThreads.length - open;
    item.description = [file.status, open ? `${open} open` : "", resolved ? `${resolved} resolved` : ""]
      .filter(Boolean)
      .join(" · ");
    item.iconPath = vscode.ThemeIcon.File;
    item.resourceUri = vscode.Uri.file(file.path);
    item.contextValue = "file";
    item.command = {
      command: "codestudy.openFileDiff",
      title: "Open diff",
      arguments: [node],
    };
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    const repo = await getRepo();
    if (!repo) return [];
    if (!node) {
      const reviews = await repo.store.loadAll();
      reviews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return reviews.map((review) => ({ kind: "review", review }));
    }
    if (node.kind === "review") return node.review.files.map((file) => ({ kind: "file", review: node.review, file }));
    return [];
  }
}

// ---- Commands ----

async function pickCommit(repo: Repo, placeHolder: string): Promise<string | undefined> {
  const out = await repo.git.run(["log", "-50", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar"]);
  const items = out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, h, subject, author, when] = l.split("\x1f");
      return { label: subject, description: `${h} · ${author} · ${when}`, sha };
    });
  return (await vscode.window.showQuickPick(items, { placeHolder, matchOnDescription: true }))?.sha;
}

async function pickBranch(repo: Repo, placeHolder: string): Promise<string | undefined> {
  const out = await repo.git.run(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]);
  const branches = out.trim().split("\n").filter(Boolean);
  return vscode.window.showQuickPick(branches, { placeHolder });
}

async function createReview(repo: Repo, tree: ReviewTree, target: Review["target"], defaultTitle: string) {
  const title = await vscode.window.showInputBox({ prompt: "Review title", value: defaultTitle });
  if (!title) return;
  const author = (await repo.git.run(["config", "user.name"], { allowFailure: true }))?.trim() || "me";
  try {
    const review = await repo.store.create({ title, author, target });
    tree.refresh();
    vscode.window.showInformationMessage(
      `CodeStudy: created ${review.id} with ${review.revisions.length} commit(s) and ${review.files.length} file(s).`,
    );
  } catch (e) {
    vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
  }
}

/** The revision slider: pick any two points (base or a commit in the review) and diff the file between them. */
async function compareRevisions(node: Node) {
  if (node.kind !== "file") return;
  const { review, file } = node;
  const points: { label: string; description: string; sha: string | null }[] = [
    { label: "Base", description: short(review.base), sha: review.base },
    ...review.revisions.map((r, i) => ({ label: `${i + 1}. ${r.subject}`, description: `${short(r.sha)} · ${r.author}`, sha: r.sha })),
  ];
  const from = await vscode.window.showQuickPick(points, { placeHolder: `${file.path}: compare FROM` });
  if (!from) return;
  const later = points.slice(points.indexOf(from) + 1);
  if (later.length === 0) return;
  const to = await vscode.window.showQuickPick(later, { placeHolder: `${file.path}: compare TO` });
  if (!to || !to.sha) return;
  await openDiff(file, from.sha, to.sha, review);
}

async function blameCurrentLine(repo: Repo) {
  const editor = vscode.window.activeTextEditor;
  const uri = editor?.document.uri;
  const ref = uri && parseRevisionUri(uri);
  // A review diff document is blamed at its own commit; a normal file at HEAD.
  let rel: string | undefined;
  let rev = "HEAD";
  if (ref?.revision) {
    rel = ref.path;
    rev = ref.revision;
  } else if (uri?.scheme === "file") {
    rel = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
  }
  if (!editor || !rel) {
    vscode.window.showInformationMessage("CodeStudy: open a file from the repository to blame a line.");
    return;
  }
  const line = editor.selection.active.line + 1;
  try {
    const [b] = await blame(repo.git, rev, rel, { start: line, end: line });
    const reviews = reviewsByCommit(await repo.store.loadAll()).get(b.commit) ?? [];
    const reviewed = reviews.length ? `reviewed in ${reviews.join(", ")}` : "not reviewed in CodeStudy";
    const msg = `Line ${line}: ${short(b.commit)} by ${b.author} on ${b.authorTime.slice(0, 10)} — "${b.summary}" (${reviewed})`;
    // Not awaited, so the command finishes while the message stays up.
    void vscode.window.showInformationMessage(msg, "Ask Claude Why", "Copy Commit").then((pick) => {
      if (pick === "Ask Claude Why") void vscode.commands.executeCommand("codestudy.claude.whyLine");
      if (pick === "Copy Commit") void vscode.env.clipboard.writeText(b.commit);
    });
  } catch (e) {
    vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
  }
}

export function activate(context: vscode.ExtensionContext) {
  setAvatars(context.extensionUri);
  const tree = new ReviewTree();
  const comments = new ReviewComments(
    async () => (await getRepo())?.store ?? null,
    async () => {
      const repo = await getRepo();
      return (repo && (await repo.git.run(["config", "user.name"], { allowFailure: true }))?.trim()) || "me";
    },
    () => tree.refresh(),
  );
  context.subscriptions.push(
    comments,
    // Hidden; lets the integration tests see what the Comments UI is showing.
    vscode.commands.registerCommand("codestudy._renderedThreads", (uri: string) => comments.renderedThreads(uri)),
  );

  // Reviews also change from outside (Claude via MCP, git fetch). Debounced, since one save touches several files.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const refreshEverything = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      tree.refresh();
      void comments.refreshAll();
    }, 250);
  };

  registerClaudeCommands(context, { getRepo, onReviewsChanged: refreshEverything });
  const withRepo = (fn: (repo: Repo) => Promise<unknown>) => async () => {
    const repo = await requireRepo();
    if (repo) await fn(repo);
  };

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new RevisionContentProvider()),
    vscode.window.registerTreeDataProvider("codestudy.reviews", tree),
    vscode.commands.registerCommand("codestudy.refresh", refreshEverything),
    vscode.commands.registerCommand("codestudy.newReview", async () => {
      const picked = await vscode.window.showQuickPick(
        [
          { label: "$(git-branch) Branch", detail: "Everything a branch changed compared to another, e.g. main", command: "codestudy.createFromRange" },
          { label: "$(git-commit) Commit", detail: "One commit", command: "codestudy.createFromCommit" },
          { label: "$(history) File history", detail: "Every commit that touched the open file", command: "codestudy.createFromFileHistory" },
        ],
        { placeHolder: "What do you want to review?" },
      );
      if (picked) await vscode.commands.executeCommand(picked.command);
    }),
    vscode.commands.registerCommand(
      "codestudy.createFromCommit",
      withRepo(async (repo) => {
        const sha = await pickCommit(repo, "Commit to review");
        if (sha) await createReview(repo, tree, { kind: "commit", commit: sha }, `Review of ${short(sha)}`);
      }),
    ),
    vscode.commands.registerCommand(
      "codestudy.createFromRange",
      withRepo(async (repo) => {
        const base = await pickBranch(repo, "Base branch (e.g. main)");
        if (!base) return;
        const head = await pickBranch(repo, "Branch with the changes");
        if (head) await createReview(repo, tree, { kind: "range", base, head }, `${head} → ${base}`);
      }),
    ),
    vscode.commands.registerCommand(
      "codestudy.createFromFileHistory",
      withRepo(async (repo) => {
        const doc = vscode.window.activeTextEditor?.document;
        if (!doc || doc.uri.scheme !== "file") {
          vscode.window.showInformationMessage("CodeStudy: open the file whose history you want to review.");
          return;
        }
        const path = vscode.workspace.asRelativePath(doc.uri, false).replace(/\\/g, "/");
        await createReview(repo, tree, { kind: "fileHistory", path }, `History of ${path}`);
      }),
    ),
    vscode.commands.registerCommand("codestudy.openFileDiff", async (node: Node) => {
      if (node.kind !== "file") return;
      await openDiff(node.file, node.review.base, node.review.revisions[node.review.revisions.length - 1].sha, node.review);
    }),
    vscode.commands.registerCommand("codestudy.compareRevisions", compareRevisions),
    vscode.commands.registerCommand("codestudy.blameLine", withRepo(blameCurrentLine)),
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/.git/refs/codestudy/**");
  watcher.onDidCreate(refreshEverything);
  watcher.onDidChange(refreshEverything);
  watcher.onDidDelete(refreshEverything);
  context.subscriptions.push(watcher);
}

export function deactivate() {}
