import * as vscode from "vscode";
import { coversSubmodules, shortSha, type Review } from "@codestudy/core";
import { getMainRepo, listRepos, pickRepo, repoLabel, repoOfFile, requireRepo, setActiveRepo, sourceOf, userName, type Repo } from "../repo.js";
import type { Node } from "./tree.js";

/** New Review…, and creating a review from a commit, a branch range or a file's history. */
export function createCommands(onCreated: () => void, showRevision: (reviewId: string, index: number | undefined) => void): vscode.Disposable[] {
  // With submodules, first ask which repository: the review lives in the git of the repository whose commits it covers.
  const withRepo = (fn: (repo: Repo) => Promise<unknown>) => async () => {
    const repo = await pickRepo("Review commits of which repository?");
    if (repo) await fn(repo);
  };

  /**
   * `target` undefined: the uncommitted changes, snapshotted when the review is created; with `submodules`, theirs
   * too, in the same review.
   */
  async function create(repo: Repo, target: Review["target"] | undefined, defaultTitle: string, submodules?: Repo[]) {
    const title = await vscode.window.showInputBox({ prompt: "Review title", value: defaultTitle });
    if (!title) return;
    try {
      const author = await userName(repo);
      const review = target
        ? await repo.store.create({ title, author, target })
        : await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Window, title: "CodeStudy: snapshotting uncommitted changes" },
            () => repo.store.createFromWorkingTree({ title, author, submodules: submodules?.map((s) => ({ path: s.path, git: s.git })) }),
          );
      await setActiveRepo(repo);
      onCreated();
      vscode.window.showInformationMessage(
        `CodeStudy: created ${review.id}${repo.path ? ` in ${repoLabel(repo)}` : ""} with ${review.revisions.length} commit(s) and ${review.files.length} file(s).`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
    }
  }

  /** Update on an uncommitted-changes review: the working tree as it is now becomes its next revision. */
  async function update(node?: Node) {
    const repo = await requireRepo();
    if (!repo || !node || !("review" in node)) return;
    try {
      const updated = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "CodeStudy: adding the changes made since" }, async () => {
        // A review of everything stays one: with all the submodules there are now.
        const subs = (await coversSubmodules(repo.git, node.review)) ? (await listRepos()).filter((r) => r.path) : [];
        return repo.store.addRevision(node.review.id, subs.map((s) => ({ path: s.path, git: s.git })));
      });
      if (!updated) return void vscode.window.showInformationMessage("CodeStudy: nothing changed since the last revision.");
      showRevision(updated.id, undefined);
      onCreated();
      const n = updated.revisions.length;
      void vscode.window.showInformationMessage(`CodeStudy: added revision ${n}. The review shows all changes; pick a revision under Revisions to see it on its own.`, `Show Revision ${n} Only`).then((pick) => pick && showRevision(updated.id, n - 1));
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
    }
  }

  return [
    vscode.commands.registerCommand("codestudy.review.update", update),
    vscode.commands.registerCommand("codestudy.review.showRevision", showRevision),
    vscode.commands.registerCommand("codestudy.newReview", async () => {
      const picked = await vscode.window.showQuickPick(
        [
          { label: "$(git-branch) Branch", detail: "Everything a branch changed compared to another, e.g. main", command: "codestudy.createFromRange" },
          { label: "$(git-commit) Commit", detail: "One commit", command: "codestudy.createFromCommit" },
          {
            label: "$(diff) Uncommitted changes",
            detail: "Staged, unstaged and new files in the working tree, as they are now",
            command: "codestudy.createFromWorkingTree",
          },
          { label: "$(history) File history", detail: "Every commit that touched the open file", command: "codestudy.createFromFileHistory" },
        ],
        { placeHolder: "What do you want to review?" },
      );
      if (picked) await vscode.commands.executeCommand(picked.command);
    }),
    vscode.commands.registerCommand(
      "codestudy.createFromCommit",
      withRepo(async (repo) => {
        const sha = await pickCommit(repo);
        if (sha) await create(repo, { kind: "commit", commit: sha }, `Review of ${shortSha(sha)}`);
      }),
    ),
    vscode.commands.registerCommand("codestudy.createFromWorkingTree", async () => {
      // With submodules: everything in one review (the default), or one repository's changes.
      const [main, repos] = await Promise.all([getMainRepo(), listRepos()]);
      let repo: Repo | undefined;
      let submodules: Repo[] | undefined;
      if (main && repos.length > 1) {
        const subs = repos.filter((r) => r.path);
        const picked = await vscode.window.showQuickPick(
          [
            {
              label: `$(layers) Everything: ${repoLabel(main)} and its ${subs.length} submodule${subs.length > 1 ? "s" : ""}`,
              detail: `One review with the uncommitted changes of all of them, under their folders (${subs.map((s) => s.path).join(", ")})`,
              repos: [main, ...subs],
            },
            ...repos.map((r) => ({ label: `${r.path ? "$(file-submodule)" : "$(repo)"} ${repoLabel(r)} only`, detail: undefined, repos: [r] })),
          ],
          { placeHolder: "Review the uncommitted changes of…" },
        );
        if (!picked) return;
        [repo, ...submodules] = picked.repos;
      } else repo = await pickRepo();
      if (!repo) return;
      const branch = (await repo.git.run(["branch", "--show-current"], { allowFailure: true }))?.trim();
      const when = new Date().toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
      const scope = submodules?.length ? " + submodules" : "";
      await create(repo, undefined, `Uncommitted changes${branch ? ` on ${branch}` : ""}${scope} (${when})`, submodules);
    }),
    vscode.commands.registerCommand(
      "codestudy.createFromRange",
      withRepo(async (repo) => {
        const base = await pickBranch(repo, "Base branch (e.g. main)");
        const head = base && (await pickBranch(repo, "Branch with the changes"));
        if (base && head) await create(repo, { kind: "range", base, head }, `${head} → ${base}`);
      }),
    ),
    vscode.commands.registerCommand(
      "codestudy.createFromFileHistory",
      async () => {
        // The file's own repository: a file inside a submodule has its history in the submodule.
        const uri = vscode.window.activeTextEditor?.document.uri;
        const repo = uri && (await repoOfFile(uri));
        const src = repo && sourceOf(repo, uri);
        if (!repo || !src) vscode.window.showInformationMessage("CodeStudy: open the file whose history you want to review.");
        else await create(repo, { kind: "fileHistory", path: src.path }, `History of ${src.path}`);
      },
    ),
  ];
}

async function pickCommit(repo: Repo): Promise<string | undefined> {
  const out = await repo.git.run(["log", "-50", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar"]);
  const items = out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, h, subject, author, when] = l.split("\x1f");
      return { label: subject, description: `${h} · ${author} · ${when}`, sha };
    });
  return (await vscode.window.showQuickPick(items, { placeHolder: repo.path ? `Commit of ${repoLabel(repo)} to review` : "Commit to review", matchOnDescription: true }))?.sha;
}

async function pickBranch(repo: Repo, placeHolder: string): Promise<string | undefined> {
  const out = await repo.git.run(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]);
  return vscode.window.showQuickPick(out.split("\n").filter(Boolean), { placeHolder });
}
