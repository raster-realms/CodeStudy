import * as vscode from "vscode";
import { shortSha, type Review } from "@codestudy/core";
import { requireRepo, sourceOf, userName, type Repo } from "../repo.js";

/** New Review…, and creating a review from a commit, a branch range or a file's history. */
export function createCommands(onCreated: () => void): vscode.Disposable[] {
  const withRepo = (fn: (repo: Repo) => Promise<unknown>) => async () => {
    const repo = await requireRepo();
    if (repo) await fn(repo);
  };

  async function create(repo: Repo, target: Review["target"], defaultTitle: string) {
    const title = await vscode.window.showInputBox({ prompt: "Review title", value: defaultTitle });
    if (!title) return;
    try {
      const review = await repo.store.create({ title, author: await userName(repo), target });
      onCreated();
      vscode.window.showInformationMessage(
        `CodeStudy: created ${review.id} with ${review.revisions.length} commit(s) and ${review.files.length} file(s).`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
    }
  }

  return [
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
        const sha = await pickCommit(repo);
        if (sha) await create(repo, { kind: "commit", commit: sha }, `Review of ${shortSha(sha)}`);
      }),
    ),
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
      withRepo(async (repo) => {
        const uri = vscode.window.activeTextEditor?.document.uri;
        const src = uri?.scheme === "file" ? sourceOf(repo, uri) : undefined;
        if (!src) vscode.window.showInformationMessage("CodeStudy: open the file whose history you want to review.");
        else await create(repo, { kind: "fileHistory", path: src.path }, `History of ${src.path}`);
      }),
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
  return (await vscode.window.showQuickPick(items, { placeHolder: "Commit to review", matchOnDescription: true }))?.sha;
}

async function pickBranch(repo: Repo, placeHolder: string): Promise<string | undefined> {
  const out = await repo.git.run(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]);
  return vscode.window.showQuickPick(out.split("\n").filter(Boolean), { placeHolder });
}
