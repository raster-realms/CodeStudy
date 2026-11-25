import * as vscode from "vscode";
import { blame, reviewsByCommit, shortSha } from "@codestudy/core";
import { requireRepo, sourceOf } from "../repo.js";

/** Blame This Line: a review diff document at its own commit, a working-tree file at HEAD. */
export function blameCommands(): vscode.Disposable[] {
  return [vscode.commands.registerCommand("codestudy.blameLine", blameCurrentLine)];
}

async function blameCurrentLine() {
  const repo = await requireRepo();
  const editor = vscode.window.activeTextEditor;
  const src = repo && editor && sourceOf(repo, editor.document.uri);
  if (!repo || !editor || !src) {
    if (repo) vscode.window.showInformationMessage("CodeStudy: open a file from the repository to blame a line.");
    return;
  }
  const line = editor.selection.active.line + 1;
  try {
    const [b] = await blame(repo.git, src.revision, src.path, { start: line, end: line });
    const reviews = reviewsByCommit(await repo.store.loadAll()).get(b.commit) ?? [];
    const reviewed = reviews.length ? `reviewed in ${reviews.join(", ")}` : "not reviewed in CodeStudy";
    const msg = `Line ${line}: ${shortSha(b.commit)} by ${b.author} on ${b.authorTime.slice(0, 10)} — "${b.summary}" (${reviewed})`;
    // Not awaited, so the command finishes while the message stays up.
    void vscode.window.showInformationMessage(msg, "Ask Claude Why", "Copy Commit").then((pick) => {
      if (pick === "Ask Claude Why") void vscode.commands.executeCommand("codestudy.claude.whyLine");
      if (pick === "Copy Commit") void vscode.env.clipboard.writeText(b.commit);
    });
  } catch (e) {
    vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
  }
}
