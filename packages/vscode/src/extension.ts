import * as vscode from "vscode";
import type { Review } from "@codestudy/core";
import { registerAiCommands } from "./ai/index.js";
import { ReviewComments } from "./comments/reviewComments.js";
import { initRepos, listRepos, onDidChangeRepo, pickRepo, repoLabel, rescanRepos, getRepo } from "./repo.js";
import { ChangeMarks } from "./reviews/changes.js";
import { editSuggestionProvider } from "./reviews/editSuggestions.js";
import { syncCommands } from "./reviews/sync.js";
import { refreshConversations } from "./reviews/conversations.js";
import { createCommands } from "./reviews/create.js";
import { diffCommands } from "./reviews/diff.js";
import { fileMarkCommands } from "./reviews/fileMarks.js";
import { shelfCommands } from "./reviews/shelf.js";
import { FILES_VIEW_SETTING, ReviewTree } from "./reviews/tree.js";
import { sessionCommands } from "./sessions/commands.js";
import { SessionStore } from "./sessions/sessionStore.js";

/** Wires the features together. Each feature lives in its own folder: reviews/, comments/, sessions/, ai/. */
export function activate(context: vscode.ExtensionContext) {
  const repoState = initRepos(context);
  const sessions = new SessionStore(context);
  const tree = new ReviewTree(sessions);
  const comments = new ReviewComments(context.extensionUri, () => tree.refresh());
  const marks = new ChangeMarks(context.extensionUri, () => {
    tree.refresh();
    void comments.refreshAll();
  });

  // Reviews also change from outside (the AI via MCP, git fetch). Debounced, since one save touches several files.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const refreshEverything = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      tree.refresh();
      marks.refresh();
      void refreshConversations();
      void comments.refreshAll();
    }, 250);
  };
  // A submodule's refs live under the workspace repository's .git/modules/<name>/.
  const watchers = ["**/.git/refs/codestudy/**", "**/.git/modules/**/refs/codestudy/**"].map((glob) => {
    const w = vscode.workspace.createFileSystemWatcher(glob);
    w.onDidCreate(refreshEverything);
    w.onDidChange(refreshEverything);
    w.onDidDelete(refreshEverything);
    return w;
  });

  const view = vscode.window.createTreeView("codestudy.reviews", { treeDataProvider: tree, canSelectMany: true, showCollapseAll: true });
  // With submodules, the header names the repository the sidebar shows, and Switch Repository… appears.
  const showRepo = async () => {
    const [repos, repo] = await Promise.all([listRepos(), getRepo()]);
    await vscode.commands.executeCommand("setContext", "codestudy.hasSubmodules", repos.length > 1);
    view.description = repos.length > 1 && repo ? repoLabel(repo) : undefined;
  };
  void showRepo();

  registerAiCommands(context, refreshEverything, sessions);
  context.subscriptions.push(
    sessions,
    comments,
    repoState,
    ...watchers,
    view,
    onDidChangeRepo(() => {
      void showRepo();
      refreshEverything();
    }),
    vscode.commands.registerCommand("codestudy.refresh", () => {
      rescanRepos();
      void showRepo();
      refreshEverything();
    }),
    vscode.commands.registerCommand("codestudy.switchRepository", async () => {
      rescanRepos();
      await pickRepo("Show reviews of which repository?");
    }),
    ...createCommands(() => tree.refresh(), (id, index) => tree.showRevision(id, index)),
    ...shelfCommands(refreshEverything, sessions),
    ...sessionCommands(sessions),
    ...fileMarkCommands(refreshEverything),
    marks,
    ...diffCommands(marks),
    editSuggestionProvider(refreshEverything),
    ...syncCommands(refreshEverything),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration(FILES_VIEW_SETTING) && tree.refresh()),
    vscode.commands.registerCommand("codestudy.files.viewAsTree", () =>
      vscode.workspace.getConfiguration().update(FILES_VIEW_SETTING, "tree", vscode.ConfigurationTarget.Global),
    ),
    vscode.commands.registerCommand("codestudy.files.viewAsList", () =>
      vscode.workspace.getConfiguration().update(FILES_VIEW_SETTING, "list", vscode.ConfigurationTarget.Global),
    ),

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
