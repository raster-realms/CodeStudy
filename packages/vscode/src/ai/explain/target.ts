import * as vscode from "vscode";
import { activeSource, describeSource } from "../source.js";
import type { CodeSelection, ExplainScope } from "./prompts.js";
import { enclosingBlock, highlight } from "./scope.js";

/** What the user asked about: the selection or the cursor's line, method or class ("auto": selection, else method, else class, else line). */
export type Want = "auto" | "line" | "method" | "class";

interface Target {
  scope: ExplainScope;
  range: vscode.Range;
  name?: string;
}

/**
 * The code in the active editor that a command is about, selected and highlighted. Undefined (after telling the
 * user) when no repository file is open, or a forced method or class isn't there.
 */
export async function selectCode(want: Want): Promise<CodeSelection | undefined> {
  const active = await activeSource();
  if (!active) return;
  const { editor, src } = active;
  const target = await pickTarget(editor, want);
  if (!target) {
    vscode.window.showInformationMessage(`CodeStudy: the cursor isn't inside a ${want}. Select the code instead.`);
    return;
  }
  highlight(editor, target.range);
  return {
    path: src.path,
    startLine: target.range.start.line + 1,
    endLine: target.range.end.line + 1,
    code: editor.document.getText(target.range),
    where: describeSource(src),
    scope: target.scope,
    name: target.name,
    ...(src.revision !== "HEAD" && { revision: src.revision }),
  };
}

/** A short title for the code: its name, or its first line. */
export const codeTitle = (s: CodeSelection) => s.name ?? s.code.trim().split("\n")[0].slice(0, 40);

async function pickTarget(editor: vscode.TextEditor, want: Want): Promise<Target | undefined> {
  const doc = editor.document;
  const sel = editor.selection;
  const wholeLines = (from: number, to: number) => new vscode.Range(from, 0, to, doc.lineAt(to).text.length);
  const line: Target = { scope: "line", range: wholeLines(sel.active.line, sel.active.line) };

  if (want === "line") return line;
  if (want === "auto" && !sel.isEmpty) {
    // A selection ending at column 0 of the next line (whole-line selections) ends on the line before.
    const last = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line;
    return { scope: sel.start.line === last ? "line" : "selection", range: wholeLines(sel.start.line, last) };
  }
  for (const kind of want === "auto" ? (["method", "class"] as const) : [want]) {
    const block = await enclosingBlock(doc, sel.active, kind);
    if (block) return { scope: kind, range: block.range, name: block.name };
  }
  return want === "auto" ? line : undefined;
}
