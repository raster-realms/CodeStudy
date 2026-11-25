import * as vscode from "vscode";
import { setFilesReviewed, type Review } from "@codestudy/core";
import { requireRepo, userName } from "../repo.js";
import type { Node } from "./tree.js";

/** Files picked for a sidebar command, grouped by review: the multi-selection when the clicked row is in it. */
function pickedFiles(node?: Node, selected?: Node[]): Map<Review, string[]> {
  const nodes = node && selected?.includes(node) ? selected : node ? [node] : [];
  const byReview = new Map<Review, string[]>();
  for (const n of nodes) {
    if (n.kind !== "file" && n.kind !== "reviewedGroup") continue;
    const files = n.kind === "file" ? [n.file.path] : n.files.map((f) => f.path);
    byReview.set(n.review, [...(byReview.get(n.review) ?? []), ...files]);
  }
  return byReview;
}

/** Mark as Reviewed / Mark as Not Reviewed for review files. Marks are per person (git user name). */
export function fileMarkCommands(onChanged: () => void): vscode.Disposable[] {
  const mark = (reviewed: boolean) => async (node?: Node, selected?: Node[]) => {
    const repo = await requireRepo();
    const picked = pickedFiles(node, selected);
    if (!repo || !picked.size) return;
    const user = await userName(repo);
    for (const [review, paths] of picked) {
      await repo.store.update(review.id, (r) => setFilesReviewed(r, user, paths, reviewed), reviewed ? "mark reviewed" : "mark not reviewed");
    }
    onChanged();
  };
  return [
    vscode.commands.registerCommand("codestudy.file.markReviewed", mark(true)),
    vscode.commands.registerCommand("codestudy.file.markUnreviewed", mark(false)),
  ];
}
