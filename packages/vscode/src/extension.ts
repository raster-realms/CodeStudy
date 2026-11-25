import * as vscode from "vscode";
import type { Review } from "@codestudy/core";
import { registerAiCommands } from "./ai/index.js";
import { ReviewComments } from "./comments/reviewComments.js";
import { Licensing } from "./licensing/licence.js";
import { blameCommands } from "./reviews/blame.js";
import { createCommands } from "./reviews/create.js";
import { diffCommands } from "./reviews/diff.js";
import { fileMarkCommands } from "./reviews/fileMarks.js";
import { shelfCommands } from "./reviews/shelf.js";
import { ReviewTree } from "./reviews/tree.js";
import { sessionCommands } from "./sessions/commands.js";
import { SessionStore } from "./sessions/sessionStore.js";

/** Wires the features together. Each feature lives in its own folder: reviews/, comments/, sessions/, ai/, licensing/. */
export function activate(context: vscode.ExtensionContext) {
  const sessions = new SessionStore(context);
  const tree = new ReviewTree(sessions);
  const comments = new ReviewComments(context.extensionUri, () => tree.refresh());

  // Reviews also change from outside (the AI via MCP, git fetch). Debounced, since one save touches several files.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const refreshEverything = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      tree.refresh();
      void comments.refreshAll();
    }, 250);
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/.git/refs/codestudy/**");
  watcher.onDidCreate(refreshEverything);
  watcher.onDidChange(refreshEverything);
  watcher.onDidDelete(refreshEverything);

  registerAiCommands(context, refreshEverything, sessions);
  const licensing = new Licensing(context);
  // Not in the integration tests: there the welcome question would sit over every step.
  if (!process.env.CODESTUDY_TEST_REVIEW) licensing.greet();
  context.subscriptions.push(
    sessions,
    licensing,
    comments,
    watcher,
    vscode.window.createTreeView("codestudy.reviews", { treeDataProvider: tree, canSelectMany: true, showCollapseAll: true }),
    vscode.commands.registerCommand("codestudy.refresh", refreshEverything),
    ...createCommands(() => tree.refresh()),
    ...shelfCommands(refreshEverything, sessions),
    ...sessionCommands(sessions),
    ...fileMarkCommands(refreshEverything),
    ...diffCommands(),
    ...blameCommands(),

    // Hidden hooks for the integration tests: the sidebar's top level, "group:<folder>:<count>".
    vscode.commands.registerCommand("codestudy._renderedThreads", (uri: string) => comments.renderedThreads(uri)),
    vscode.commands.registerCommand("codestudy._treeRoots", async () =>
      (await tree.getChildren()).map((n) => (n.kind === "group" ? `group:${n.folder}:${n.reviews.length + n.sessions.length}` : n.kind)),
    ),
    // A review's rows: "file:<path>" for files to review, "reviewed:<n>" for the Reviewed folder, "answers:<n>" for its AI answers.
    vscode.commands.registerCommand("codestudy._reviewRows", async (review: Review) =>
      (await tree.getChildren({ kind: "review", review, shelf: "active", reviewed: 0 })).map((n) =>
        n.kind === "file" ? `file:${n.file.path}` : n.kind === "reviewedGroup" ? `reviewed:${n.files.length}` : n.kind === "reviewSessions" ? `answers:${n.sessions.length}` : n.kind,
      ),
    ),
  );
}
