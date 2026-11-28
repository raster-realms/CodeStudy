import * as vscode from "vscode";
import type { AiRunner } from "../runner.js";
import { activeSource } from "../source.js";
import { whyLinePrompt } from "./prompts.js";

/** Why Is This Line Like This?: blame, history and review discussion of the cursor line. */
export function whyCommands(runner: AiRunner): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("codestudy.claude.whyLine", async () => {
      const active = await activeSource();
      if (!active) return;
      const { editor, src } = active;
      const line = editor.selection.active.line + 1;
      const text = editor.document.lineAt(line - 1).text;
      await runner.run(`Why: ${src.path}:${line}`, whyLinePrompt(src.path, line, text, src.revision), {
        kind: "why",
        question: `Why is ${src.path}:${line} like this?`,
      });
    }),
  ];
}
