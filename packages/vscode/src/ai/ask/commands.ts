import * as vscode from "vscode";
import { chatSection, readFocus, type Focus } from "../chat.js";
import { citedPath } from "../citationPath.js";
import { offerSections } from "../explain/commands.js";
import type { CodeSelection } from "../explain/prompts.js";
import { selectCode } from "../explain/target.js";
import type { AiRunner } from "../runner.js";
import { getRepo } from "../../repo.js";
import { askPrompt } from "./prompts.js";

/**
 * 💬 Ask Claude…: a study session that starts from a question of your own, as a 💬 Chat section. Then the section
 * buttons (Pseudocode, Math, Examples & Playground, Plot, Where it's used, UML) expand it, for the selected code, or
 * else for the code the answer is mostly about.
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
      const selected = await selectedCode();
      const q = asked.trim();
      const title = `Ask: ${q.length > 60 ? `${q.slice(0, 57)}…` : q}`;
      const res = await runner.run(title, askPrompt(q, selected), {
        kind: "ask",
        code: selected,
        present: (text) => chatSection(readFocus(text).body),
      });
      if (!res?.ok) return;
      const code = selected ?? (await focusCode(readFocus(res.text).focus));
      if (!code || code.scope === "line") return;
      res.panel.code = code;
      offerSections(runner, res.panel, code);
    }),
  ];
}

/** The code selected in the active editor, if there is a selection (a bare cursor doesn't count). */
async function selectedCode(): Promise<CodeSelection | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return undefined;
  return selectCode("auto");
}

/** The code the answer named as its focus, read from the working tree; undefined if it isn't there. */
async function focusCode(focus: Focus | undefined): Promise<CodeSelection | undefined> {
  const repo = await getRepo();
  if (!focus || !repo) return undefined;
  const path = citedPath(focus.path, repo.root);
  let uri = vscode.Uri.joinPath(vscode.Uri.file(repo.root), path);
  try {
    await vscode.workspace.fs.stat(uri);
  } catch {
    // Not from the root: accept it only if exactly one file in the repository ends with that path.
    const found = await vscode.workspace.findFiles(`**/${path}`, "**/{node_modules,.git}/**", 2);
    if (found.length !== 1) return undefined;
    uri = found[0];
  }
  const doc = await vscode.workspace.openTextDocument(uri);
  if (focus.startLine > doc.lineCount) return undefined;
  const end = Math.min(focus.endLine, doc.lineCount);
  const range = new vscode.Range(focus.startLine - 1, 0, end - 1, doc.lineAt(end - 1).text.length);
  return {
    path: vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/"),
    startLine: focus.startLine,
    endLine: end,
    code: doc.getText(range),
    where: "in the working tree",
    scope: focus.scope,
    name: focus.name,
  };
}
