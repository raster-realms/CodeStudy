import * as vscode from "vscode";
import { offerSections } from "../explain/commands.js";
import type { CodeSelection } from "../explain/prompts.js";
import { selectCode } from "../explain/target.js";
import type { AiRunner } from "../runner.js";
import { askPrompt } from "./prompts.js";

/**
 * 💬 Ask Claude…: a study session that starts from a question of your own. Code you have selected goes with it,
 * and then the section buttons (Math, Playground…) are offered for that code too.
 */
export function askCommands(runner: AiRunner): vscode.Disposable[] {
  return [
    // `question` is given by the integration tests; menus pass a file or nothing, so then it's asked for.
    vscode.commands.registerCommand("codestudy.claude.askAnything", async (question?: unknown) => {
      const asked =
        typeof question === "string"
          ? question
          : await vscode.window.showInputBox({
              title: `Ask ${runner.aiName}`,
              prompt: "Anything about this repository. Code you have selected goes with the question.",
              placeHolder: "e.g. How does a saved car get loaded back?",
              ignoreFocusOut: true,
            });
      if (!asked?.trim()) return;
      const code = await selectedCode();
      const title = `Ask: ${asked.trim().length > 60 ? `${asked.trim().slice(0, 57)}…` : asked.trim()}`;
      const first = await runner.run(title, askPrompt(asked.trim(), code), { kind: "ask", code });
      if (first?.ok && code && code.scope !== "line") offerSections(runner, first.panel, code);
    }),
  ];
}

/** The code selected in the active editor, if there is a selection (a bare cursor doesn't count). */
async function selectedCode(): Promise<CodeSelection | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return undefined;
  return selectCode("auto");
}
