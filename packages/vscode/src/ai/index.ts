import * as vscode from "vscode";
import type { SessionStore } from "../sessions/sessionStore.js";
import { askCommands } from "./ask/commands.js";
import { explainCommands } from "./explain/commands.js";
import { wireNotebook } from "./notebook/commands.js";
import { playgroundCommands, repairPlaygrounds } from "./playground/commands.js";
import { plotCommands } from "./plot/commands.js";
import { reviewCommands } from "./review/commands.js";
import { conversationCommands } from "../reviews/conversations.js";
import { AiRunner } from "./runner.js";

/** Commands that exist as codestudy.claude.<name> and as a provider-neutral twin codestudy.ai.<name>. */
const AI_COMMANDS = ["review", "reviewFile", "ask", "askAnything", "explain", "explainLine", "explainMethod", "explainClass", "playground", "plot"];

/**
 * Registers every AI command. `onReviewsChanged` is called when a run may have changed reviews (comments, summary).
 * To add a feature: give it a folder with commands.ts and prompts.ts, and add its commands here.
 */
export function registerAiCommands(context: vscode.ExtensionContext, onReviewsChanged: () => void, sessions: SessionStore): void {
  const runner = new AiRunner(context.extensionUri, onReviewsChanged, sessions);
  runner.onPanel = (panel) => wireNotebook(runner, panel);
  context.subscriptions.push(
    ...reviewCommands(runner),
    ...conversationCommands(runner, onReviewsChanged),
    ...askCommands(runner),
    ...explainCommands(runner),
    ...playgroundCommands(runner),
    ...plotCommands(runner),

    // Reopen a saved study session: its notebook as it was (sessions saved before notebooks get a cell per section),
    // with its live tools; new cells can be run in it.
    vscode.commands.registerCommand("codestudy.session.open", async (node?: { session?: { id: string } }) => {
      const session = node?.session && (await sessions.load(node.session.id));
      if (!session) return;
      const fixed = await repairPlaygrounds(session.meta.tools ?? []);
      const panel = runner.restore(session);
      if (fixed) await runner.saveSession(panel);
    }),

    // Provider-neutral twins ("Review with AI", …). Menus show these instead of the Claude-named commands when the
    // AI provider isn't Claude Code; both run the same handler.
    ...AI_COMMANDS.map((name) =>
      vscode.commands.registerCommand(`codestudy.ai.${name}`, (...args: unknown[]) =>
        vscode.commands.executeCommand(`codestudy.claude.${name}`, ...args),
      ),
    ),

    // Hidden hooks for the integration tests: read the latest answer panel, and click one of its buttons.
    vscode.commands.registerCommand("codestudy._lastAnswer", () => runner.lastPanel?.snapshot()),
    // Run a new cell at the end of the latest notebook.
    vscode.commands.registerCommand("codestudy._cellRun", (type: string, question: string) => runner.lastPanel?.run({ type, question })),
    vscode.commands.registerCommand("codestudy._cellDelete", (n: number) => {
      const cell = runner.lastPanel?.cellAt(n);
      if (cell) runner.lastPanel?.deleteCell(cell.id);
    }),
    vscode.commands.registerCommand("codestudy._exportAnswer", (format: "markdown" | "html" | "svg", folder: string) =>
      runner.lastPanel?.exportTo(format, vscode.Uri.file(folder)),
    ),
    // Drives the latest live tool of `kind` ("example", "set", "choose", "keep"…), for the demo recordings.
    vscode.commands.registerCommand("codestudy._tool", (kind: string, call: string, ...args: unknown[]) => runner.lastPanel?.callTool(kind, call, args)),
  );
}
