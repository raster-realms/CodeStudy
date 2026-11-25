import * as vscode from "vscode";
import type { SessionStore } from "../sessions/sessionStore.js";
import { explainCommands, offerSections } from "./explain/commands.js";
import { playgroundCommands } from "./playground/commands.js";
import { plotCommands } from "./plot/commands.js";
import { reviewCommands } from "./review/commands.js";
import { AiRunner } from "./runner.js";
import { whyCommands } from "./why/commands.js";

/** Commands that exist as codestudy.claude.<name> and as a provider-neutral twin codestudy.ai.<name>. */
const AI_COMMANDS = ["review", "reviewFile", "ask", "explain", "explainLine", "explainMethod", "explainClass", "whyLine", "playground", "plot"];

/**
 * Registers every AI command. `onReviewsChanged` is called when a run may have changed reviews (comments, summary).
 * To add a feature: give it a folder with commands.ts and prompts.ts, and add its commands here.
 */
export function registerAiCommands(context: vscode.ExtensionContext, onReviewsChanged: () => void, sessions: SessionStore): void {
  const runner = new AiRunner(context.extensionUri, onReviewsChanged, sessions);
  context.subscriptions.push(
    ...reviewCommands(runner),
    ...explainCommands(runner),
    ...whyCommands(runner),
    ...playgroundCommands(runner),
    ...plotCommands(runner),

    // Reopen a saved study session: its answer and usage as they were, and, for an explanation, the section buttons
    // not used yet (those run the AI again when clicked).
    vscode.commands.registerCommand("codestudy.session.open", async (node?: { session?: { id: string } }) => {
      const session = node?.session && (await sessions.load(node.session.id));
      if (!session) return;
      const panel = runner.restore(session);
      if (session.meta.code && session.meta.remaining?.length) offerSections(runner, panel, session.meta.code, session.meta.remaining);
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
    vscode.commands.registerCommand("codestudy._answerAction", (id: string) => runner.lastPanel?.onAction(id)),
    vscode.commands.registerCommand("codestudy._exportAnswer", (format: "markdown" | "html" | "svg", folder: string) =>
      runner.lastPanel?.exportTo(format, vscode.Uri.file(folder)),
    ),
  );
}
