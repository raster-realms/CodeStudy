import * as vscode from "vscode";
import { startNotebook } from "../notebook/commands.js";
import type { AiRunner } from "../runner.js";
import { codeTitle, selectCode, type Want } from "./target.js";

/**
 * Explain with Claude: a selection explains that code (one line → a line explanation). No selection → the method
 * around the cursor, else the class, else the line. The variants force one of those. It opens a notebook about that
 * code, with the explanation as its first cell.
 */
export function explainCommands(runner: AiRunner): vscode.Disposable[] {
  const explain = (want: Want) => () => explainCode(runner, want);
  return [
    vscode.commands.registerCommand("codestudy.claude.explain", explain("auto")),
    vscode.commands.registerCommand("codestudy.claude.explainLine", explain("line")),
    vscode.commands.registerCommand("codestudy.claude.explainMethod", explain("method")),
    vscode.commands.registerCommand("codestudy.claude.explainClass", explain("class")),
  ];
}

async function explainCode(runner: AiRunner, want: Want) {
  const s = await selectCode(want);
  if (!s) return;
  const what = s.scope === "line" ? "this line" : s.scope === "selection" ? "this code" : `this ${s.scope}`;
  const question = s.scope === "line" ? "What does this line do, and why is it here?" : `What does ${what}${s.name ? ` (\`${s.name}\`)` : ""} do?`;
  await startNotebook(runner, { title: `Explain: ${codeTitle(s)}`, kind: "explain", type: "chat", question, code: s });
}
