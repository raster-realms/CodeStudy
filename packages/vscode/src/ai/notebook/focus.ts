import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import { resolvePath } from "../citations.js";
import type { CodeSelection } from "../explain/prompts.js";

/** The code an answer says it is about: "path:start-end method|class name". */
export interface Focus {
  path: string;
  startLine: number;
  endLine: number;
  scope: "method" | "class";
  name?: string;
}

/** Reads a reply's "focus"; undefined when it names no code. */
export function parseFocus(text: string | undefined): Focus | undefined {
  const f = /^`?(\S+?):(\d+)(?:-(\d+))?(?:\s+(method|function|class)\b)?\s*(.*?)`?$/i.exec((text ?? "").trim());
  if (!f) return undefined;
  const startLine = Number(f[2]);
  return {
    path: f[1],
    startLine,
    endLine: Math.max(startLine, Number(f[3] ?? f[2])),
    scope: f[4]?.toLowerCase() === "class" ? "class" : "method",
    name: f[5].trim() || undefined,
  };
}

/** The focus as code to pin, read from the working tree; undefined if the file or the lines aren't there. */
export async function focusCode(focus: Focus | undefined): Promise<CodeSelection | undefined> {
  const repo = await getRepo();
  if (!focus || !repo) return undefined;
  const path = await resolvePath(repo.root, focus.path);
  if (!path) return undefined;
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(repo.root), path));
  if (focus.startLine > doc.lineCount) return undefined;
  const end = Math.min(focus.endLine, doc.lineCount);
  const range = new vscode.Range(focus.startLine - 1, 0, end - 1, doc.lineAt(end - 1).text.length);
  return { path, startLine: focus.startLine, endLine: end, code: doc.getText(range), where: "in the working tree", scope: focus.scope, name: focus.name };
}
