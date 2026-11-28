import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { selectCode } from "../explain/target.js";
import { startNotebook } from "../notebook/commands.js";
import type { AiRunner } from "../runner.js";

/**
 * 💬 Ask Claude…: a notebook that starts from a question of your own. It's about the selected code, or else the code
 * the first answer names; every next cell works on that.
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
              placeHolder: "How does a saved car get loaded back?",
              ignoreFocusOut: true,
            });
      const q = asked?.trim();
      if (!q) return;
      const code = await selectedCode();
      await startNotebook(runner, { title: `Ask: ${q.length > 60 ? `${q.slice(0, 57)}…` : q}`, kind: "ask", type: "chat", question: q, code });
    }),
  ];
}

/** The code selected in the active editor, if there is a selection (a bare cursor doesn't count). */
async function selectedCode(): Promise<CodeSelection | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return undefined;
  return selectCode("auto");
}
