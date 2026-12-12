import * as vscode from "vscode";
import type { Node } from "../reviews/tree.js";
import type { SessionMeta } from "./sessionFile.js";
import type { SessionStore } from "./sessionStore.js";

/** Sessions picked for a sidebar command: the whole multi-selection when the clicked row is in it, else that row. */
function pickedSessions(node?: Node, selected?: Node[]): SessionMeta[] {
  const nodes = node && selected?.includes(node) ? selected : node ? [node] : [];
  return nodes.flatMap((n) => (n.kind === "session" ? [n.session] : n.kind === "group" ? n.sessions : []));
}

/** Deletes sessions for good, after asking. Returns whether it did. */
export async function deleteSessions(store: SessionStore, sessions: SessionMeta[]): Promise<boolean> {
  if (!sessions.length) return false;
  const what = sessions.length === 1 ? `"${sessions[0].title}"` : `${sessions.length} study sessions`;
  const pick = await vscode.window.showWarningMessage(
    `Delete ${what} permanently?`,
    { modal: true, detail: "The saved answers and their diagrams are deleted from disk. This can't be undone." },
    "Delete Permanently",
  );
  if (pick !== "Delete Permanently") return false;
  for (const s of sessions) await store.delete(s.id);
  return true;
}

/** Rename, Move to Trash, Restore and Delete Permanently for study sessions. */
export function sessionCommands(store: SessionStore): vscode.Disposable[] {
  const each = (mutate: (s: SessionMeta) => void) => async (node?: Node, selected?: Node[]) => {
    for (const s of pickedSessions(node, selected)) await store.update(s.id, mutate);
  };
  return [
    vscode.commands.registerCommand("codestudy.session.rename", async (node?: Node) => {
      const [session] = pickedSessions(node);
      const title = session && (await vscode.window.showInputBox({ prompt: "Study session title", value: session.title }));
      if (session && title?.trim()) await store.update(session.id, (s) => (s.title = title.trim()));
    }),
    vscode.commands.registerCommand("codestudy.session.trash", each((s) => (s.trashed = true))),
    vscode.commands.registerCommand("codestudy.session.restore", each((s) => delete s.trashed)),
    vscode.commands.registerCommand("codestudy.session.archive", each((s) => (s.archived = true))),
    vscode.commands.registerCommand("codestudy.session.unarchive", each((s) => delete s.archived)),
    vscode.commands.registerCommand("codestudy.session.delete", async (node?: Node, selected?: Node[]) => {
      // Only sessions already in the trash can be deleted, so nothing is lost by a mis-click.
      await deleteSessions(store, pickedSessions(node, selected).filter((s) => s.trashed));
    }),
    // Hidden hook for the integration tests: the saved sessions.
    vscode.commands.registerCommand("codestudy._sessions", () => store.list()),
  ];
}
