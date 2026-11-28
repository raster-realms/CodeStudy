import * as vscode from "vscode";
import { citedPath } from "./citationPath.js";

/**
 * A `path:line` reference from an answer, made openable. The AI doesn't always write the path from the repository
 * root: it may give just the file name (`sorting.h:16`), part of the path (`world/routes.h:179`), a shortened one
 * (`…/build.inl:47`), Windows slashes, or an absolute path. `citedPath` (citationPath.ts) cleans it up; this finds
 * the file, and asks which one when several match.
 */

const EXCLUDE = "**/{node_modules,.git,dist,out,build,Library,Temp,obj,bin}/**";

/** Opens `target` ("path:line") from an answer at that line, in the first editor column. */
export async function openCitation(root: string, target: string): Promise<void> {
  const m = /^(.*):(\d+)$/.exec(target);
  if (!m) return;
  const path = citedPath(m[1], root);
  const uri = await findFile(root, path);
  if (!uri) {
    vscode.window.showWarningMessage(`CodeStudy: couldn't find ${path} in this repository.`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(uri);
  const line = Math.max(0, Math.min(Number(m[2]) - 1, doc.lineCount - 1));
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(line, 0, line, 0) });
}

/**
 * For checking an answer's references before showing them (notebook/refs.ts): the path from the repository root of
 * the file `written` names, or undefined if there's none. Several matches: the shortest path (the chip still opens,
 * and opening asks again only if it's ambiguous).
 */
export async function resolvePath(root: string, written: string): Promise<string | undefined> {
  const path = citedPath(written, root);
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path)) return undefined;
  try {
    await vscode.workspace.fs.stat(vscode.Uri.joinPath(vscode.Uri.file(root), path));
    return path;
  } catch {
    // Not at that path from the root: look for it anywhere.
  }
  const found = await vscode.workspace.findFiles(`**/${path}`, EXCLUDE, 30);
  const rel = found.map((u) => vscode.workspace.asRelativePath(u, false).replace(/\\/g, "/")).sort((a, b) => a.length - b.length);
  return rel[0];
}

/** The file at `path` from the repository root; else the files whose path ends with it (asking if there are several). */
async function findFile(root: string, path: string): Promise<vscode.Uri | undefined> {
  const exact = vscode.Uri.joinPath(vscode.Uri.file(root), path);
  try {
    await vscode.workspace.fs.stat(exact);
    return exact;
  } catch {
    // Not at that path from the root: look for it anywhere.
  }
  const found = await vscode.workspace.findFiles(`**/${path}`, EXCLUDE, 30);
  if (found.length <= 1) return found[0];
  const rel = (u: vscode.Uri) => vscode.workspace.asRelativePath(u, false);
  const pick = await vscode.window.showQuickPick(
    found.map((u) => ({ label: rel(u), uri: u })).sort((a, b) => a.label.length - b.label.length),
    { placeHolder: `Several files match ${path}: which one?` },
  );
  return pick?.uri;
}
