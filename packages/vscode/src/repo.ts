import * as vscode from "vscode";
import { join, relative } from "node:path";
import { Git, ReviewStore } from "@codestudy/core";
import { parseRevisionUri } from "./uris.js";

/**
 * A git repository CodeStudy works in: the workspace's own repository, or one of its submodules.
 * Reviews of a submodule's commits live in that submodule's git, like any other review.
 */
export interface Repo {
  root: string;
  git: Git;
  store: ReviewStore;
  /** Path from the workspace repository's root, with forward slashes: "" for the workspace repository itself. */
  path: string;
}

const ACTIVE_KEY = "codestudy.activeRepo";
const changed = new vscode.EventEmitter<Repo>();
/** Fires after the active repository changes (Switch Repository…, or picking a submodule commit). */
export const onDidChangeRepo = changed.event;

let state: vscode.Memento | undefined;
let mainPromise: Promise<Repo | null> | undefined;
let reposPromise: Promise<Repo[]> | undefined;
let activePath = "";

/** Restores the repository the sidebar showed last time. Call once from activate. */
export function initRepos(context: vscode.ExtensionContext): vscode.Disposable {
  state = context.workspaceState;
  activePath = state.get<string>(ACTIVE_KEY) ?? "";
  return changed;
}

function makeRepo(root: string, path: string): Repo {
  const git = new Git(root);
  return { root, git, store: new ReviewStore(git), path };
}

/** A `git submodule status` line: status character, sha, path (may contain spaces), optional " (describe)". */
export const SUBMODULE_LINE = /^.[0-9a-f]+ (.+?)(?: \([^()]*\))?$/;

/** The git repository of the first workspace folder, resolved once. */
export function getMainRepo(): Promise<Repo | null> {
  mainPromise ??= (async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return null;
    try {
      return makeRepo(await new Git(folder.uri.fsPath).toplevel(), "");
    } catch {
      return null;
    }
  })();
  return mainPromise;
}

/** The workspace repository and every checked-out submodule (nested ones too), the workspace repository first. */
export function listRepos(): Promise<Repo[]> {
  reposPromise ??= (async () => {
    const main = await getMainRepo();
    if (!main) return [];
    // Lines look like " <sha> <path> (<describe>)"; "-" in front means not checked out, so there is nothing to read.
    const out = await main.git.run(["submodule", "status", "--recursive"], { allowFailure: true });
    const subs = (out ?? "")
      .split("\n")
      .filter((l) => l.trim() && !l.startsWith("-"))
      .map((l) => SUBMODULE_LINE.exec(l.trimEnd())?.[1])
      .filter((p): p is string => !!p)
      .map((p) => makeRepo(join(main.root, p), p.replace(/\\/g, "/")));
    return [main, ...subs];
  })();
  return reposPromise;
}

/** Forget the submodule list, so a submodule added or checked out since shows up. */
export function rescanRepos() {
  reposPromise = undefined;
}

/** The repository CodeStudy works in now: the workspace repository unless a submodule was picked. */
export async function getRepo(): Promise<Repo | null> {
  const repos = await listRepos();
  return repos.find((r) => r.path === activePath) ?? repos[0] ?? null;
}

/** Make `repo` the one the sidebar, diffs, comments and the AI work in. */
export async function setActiveRepo(repo: Repo): Promise<void> {
  if (repo.path === activePath) return;
  activePath = repo.path;
  await state?.update(ACTIVE_KEY, activePath);
  changed.fire(repo);
}

/** "codestudy" for the workspace repository, "libs/engine" for a submodule. */
export function repoLabel(repo: Repo): string {
  return repo.path || repo.root.replace(/\\/g, "/").split("/").pop() || repo.root;
}

/** The repository a working-tree file belongs to: the deepest submodule that contains it. */
export async function repoOfFile(uri: vscode.Uri): Promise<Repo | undefined> {
  if (uri.scheme !== "file") return undefined;
  const inside = (r: Repo) => !relative(r.root, uri.fsPath).startsWith("..");
  return (await listRepos()).filter(inside).sort((a, b) => b.root.length - a.root.length)[0];
}

/**
 * The repository to create a review in: asks which one when the workspace has submodules
 * (the active one first), and makes the chosen one active.
 */
export async function pickRepo(placeHolder = "Which repository?"): Promise<Repo | undefined> {
  const repos = await listRepos();
  if (!repos.length) {
    vscode.window.showErrorMessage("CodeStudy: open a folder inside a git repository first.");
    return undefined;
  }
  if (repos.length === 1) return repos[0];
  const active = await getRepo();
  const ordered = [...repos].sort((a, b) => Number(b === active) - Number(a === active));
  const picked = await vscode.window.showQuickPick(
    ordered.map((repo) => ({
      label: `${repo.path ? "$(file-submodule)" : "$(repo)"} ${repoLabel(repo)}`,
      description: [repo.path ? "submodule" : "workspace repository", repo === active ? "current" : ""].filter(Boolean).join(" · "),
      repo,
    })),
    { placeHolder },
  );
  if (picked) await setActiveRepo(picked.repo);
  return picked?.repo;
}

/** The repository, or undefined after telling the user to open one. */
export async function requireRepo(): Promise<Repo | undefined> {
  const repo = await getRepo();
  if (!repo) vscode.window.showErrorMessage("CodeStudy: open a folder inside a git repository first.");
  return repo ?? undefined;
}

/** Who is commenting, tracking, creating reviews: `git config user.name`. */
export async function userName(repo: Repo): Promise<string> {
  return (await repo.git.userName()) ?? "me";
}

export interface SourceRef {
  /** Repository-relative path with forward slashes. */
  path: string;
  /** The commit a review diff document shows, or "HEAD" for a working-tree file. */
  revision: string;
  reviewId?: string;
}

/** Where a document's text comes from: a file at a commit (review diffs) or the working tree. */
export function sourceOf(repo: Repo, uri: vscode.Uri): SourceRef | undefined {
  const ref = parseRevisionUri(uri);
  if (ref?.revision) return { path: ref.path, revision: ref.revision, reviewId: ref.reviewId };
  if (uri.scheme !== "file") return undefined;
  const path = relative(repo.root, uri.fsPath).replace(/\\/g, "/");
  return path.startsWith("..") ? undefined : { path, revision: "HEAD" };
}
