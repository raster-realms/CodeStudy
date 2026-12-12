import * as vscode from "vscode";
import { setArchived, setTracked, setTrashed, type Review } from "@codestudy/core";
import { requireRepo, userName } from "../repo.js";
import type { SessionStore } from "../sessions/sessionStore.js";
import type { Node } from "./tree.js";

/**
 * Reviews picked for a sidebar command: everything selected when the clicked row is part of a multi-selection,
 * else just the clicked row. Groups stand for all their reviews.
 */
function pickedReviews(node?: Node, selected?: Node[]): Review[] {
  const nodes = node && selected?.includes(node) ? selected : node ? [node] : [];
  return nodes.flatMap((n) => (n.kind === "review" ? [n.review] : n.kind === "group" ? n.reviews : []));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Track / Stop Tracking, Move to Trash / Restore, Delete Permanently, Empty Trash. */
export function shelfCommands(onChanged: () => void, sessions: SessionStore): vscode.Disposable[] {
  /** Applies `mutate` to each picked review and saves it. */
  const each =
    (message: string, mutate: (r: Review, user: string) => void) =>
    async (node?: Node, selected?: Node[]) => {
      const repo = await requireRepo();
      const reviews = pickedReviews(node, selected);
      if (!repo || !reviews.length) return;
      const user = await userName(repo);
      for (const r of reviews) await repo.store.update(r.id, (x) => mutate(x, user), message);
      onChanged();
    };

  async function deleteForGood(reviews: Review[], what: string) {
    const repo = await requireRepo();
    if (!repo || !reviews.length) return;
    const pick = await vscode.window.showWarningMessage(
      `Delete ${what} permanently?`,
      {
        modal: true,
        detail:
          `${reviews.map((r) => `• ${r.title} (${r.id})`).join("\n")}\n\n` +
          "Their comments and history are removed from this repository and can't be restored here. " +
          "Copies you already pushed stay on the remote until you delete them there too.",
      },
      "Delete Permanently",
    );
    if (pick !== "Delete Permanently") return;
    for (const r of reviews) await repo.store.delete(r.id);
    onChanged();
  }

  return [
    vscode.commands.registerCommand("codestudy.review.track", each("track", (r, user) => setTracked(r, user, true))),
    vscode.commands.registerCommand("codestudy.review.untrack", each("untrack", (r, user) => setTracked(r, user, false))),
    vscode.commands.registerCommand("codestudy.review.rename", async (node?: Node) => {
      const repo = await requireRepo();
      const [review] = pickedReviews(node);
      if (!repo || !review) return;
      const title = (await vscode.window.showInputBox({ prompt: "Review title", value: review.title }))?.trim();
      if (!title || title === review.title) return;
      await repo.store.update(review.id, (r) => (r.title = title), "rename");
      onChanged();
    }),
    vscode.commands.registerCommand("codestudy.review.archive", each("archive", (r, user) => setArchived(r, user, true))),
    vscode.commands.registerCommand("codestudy.review.unarchive", each("unarchive", (r, user) => setArchived(r, user, false))),
    vscode.commands.registerCommand("codestudy.review.trash", each("move to trash", (r) => setTrashed(r, true))),
    vscode.commands.registerCommand("codestudy.review.restore", each("restore from trash", (r) => setTrashed(r, false))),
    vscode.commands.registerCommand("codestudy.review.delete", async (node?: Node, selected?: Node[]) => {
      // Only reviews already in the trash can be deleted, so nothing is lost by a mis-click on a live review.
      const reviews = pickedReviews(node, selected).filter((r) => r.trashed);
      await deleteForGood(reviews, reviews.length === 1 ? `"${reviews[0].title}"` : plural(reviews.length, "review"));
    }),
    vscode.commands.registerCommand("codestudy.trash.empty", async () => {
      const repo = await requireRepo();
      if (!repo) return;
      const reviews = (await repo.store.loadAll()).filter((r) => r.trashed);
      const studies = (await sessions.list()).filter((s) => s.trashed);
      if (!reviews.length && !studies.length) return void vscode.window.showInformationMessage("CodeStudy: the trash is empty.");
      const what = [reviews.length && plural(reviews.length, "review"), studies.length && plural(studies.length, "study session")]
        .filter(Boolean)
        .join(" and ");
      const pick = await vscode.window.showWarningMessage(
        `Delete all ${what} in the trash permanently?`,
        { modal: true, detail: "This can't be undone here. Reviews you already pushed stay on the remote until deleted there." },
        "Delete Permanently",
      );
      if (pick !== "Delete Permanently") return;
      for (const r of reviews) await repo.store.delete(r.id);
      for (const s of studies) await sessions.delete(s.id);
      onChanged();
    }),
  ];
}
