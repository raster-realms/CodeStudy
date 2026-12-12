import * as vscode from "vscode";
import type { FetchResult } from "@codestudy/core";
import { repoLabel, requireRepo, type Repo } from "../repo.js";

export const REMOTE_SETTING = "codestudy.reviews.remote";

/** The remote to share reviews through: the setting, else origin, else the only remote, else ask. */
async function pickRemote(repo: Repo): Promise<string | undefined> {
  const remotes = (await repo.git.run(["remote"])).split("\n").map((r) => r.trim()).filter(Boolean);
  if (!remotes.length) {
    vscode.window.showErrorMessage(`CodeStudy: ${repoLabel(repo)} has no git remote to share reviews through.`);
    return undefined;
  }
  const configured = vscode.workspace.getConfiguration().get<string>(REMOTE_SETTING);
  if (configured && remotes.includes(configured)) return configured;
  if (remotes.includes("origin")) return "origin";
  if (remotes.length === 1) return remotes[0];
  return vscode.window.showQuickPick(remotes, { placeHolder: "Share reviews through which remote?" });
}

function describe(result: FetchResult): string {
  const parts = [
    result.added.length && `${result.added.length} new`,
    result.updated.length && `${result.updated.length} updated`,
    result.merged.length && `${result.merged.length} merged with your changes`,
  ].filter(Boolean);
  return parts.length ? `reviews ${parts.join(", ")}` : "no new review changes from others";
}

/** Sync Reviews (fetch, merge, push) and Fetch Reviews (fetch and merge only). */
export function syncCommands(onChanged: () => void): vscode.Disposable[] {
  const run = (push: boolean) => async () => {
    const repo = await requireRepo();
    const remote = repo && (await pickRemote(repo));
    if (!repo || !remote) return;
    try {
      const result = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `CodeStudy: ${push ? "syncing" : "fetching"} reviews with ${remote}…` },
        () => (push ? repo.store.sync(remote) : repo.store.fetch(remote)),
      );
      onChanged();
      vscode.window.showInformationMessage(`CodeStudy: ${push ? "synced with" : "fetched from"} ${remote}: ${describe(result)}.`);
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: couldn't ${push ? "sync" : "fetch"} reviews with ${remote}. ${(e as Error).message}`);
    }
  };
  return [
    vscode.commands.registerCommand("codestudy.reviews.sync", run(true)),
    vscode.commands.registerCommand("codestudy.reviews.fetch", run(false)),
  ];
}
