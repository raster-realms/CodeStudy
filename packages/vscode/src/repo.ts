import * as vscode from "vscode";
import { relative } from "node:path";
import { Git, ReviewStore } from "@codestudy/core";
import { parseRevisionUri } from "./uris.js";

/** The git repository of the first workspace folder, resolved once. */
export interface Repo {
  root: string;
  git: Git;
  store: ReviewStore;
}

let repoPromise: Promise<Repo | null> | undefined;

export function getRepo(): Promise<Repo | null> {
  repoPromise ??= (async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return null;
    try {
      const git = new Git(await new Git(folder.uri.fsPath).toplevel());
      return { root: git.cwd, git, store: new ReviewStore(git) };
    } catch {
      return null;
    }
  })();
  return repoPromise;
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
