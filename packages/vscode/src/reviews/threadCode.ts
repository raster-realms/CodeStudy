import * as vscode from "vscode";
import type { Review, Thread } from "@codestudy/core";
import type { CodeSelection } from "../ai/explain/prompts.js";
import { enclosingBlock } from "../ai/explain/scope.js";
import { codeFinder } from "../ai/playground/finder.js";
import { movedBy } from "../ai/playground/snapshot.js";
import { describeSource } from "../ai/source.js";
import type { Repo } from "../repo.js";
import { revisionUri } from "../uris.js";

/**
 * The code a line thread is about, for its notebook to work on: the method around its lines, else the class, else the
 * lines. From the working tree when that still has it, else from the commit the thread is on. Undefined for a thread
 * about no lines.
 */
export async function threadCode(repo: Repo, review: Review, thread: Thread): Promise<CodeSelection | undefined> {
  const { path, revision, startLine, endLine } = thread.anchor;
  if (!path) return undefined;
  const doc = await vscode.workspace.openTextDocument(revisionUri({ path, revision }));
  if (!startLine || startLine > doc.lineCount) return undefined;
  const pos = new vscode.Position(startLine - 1, doc.lineAt(startLine - 1).firstNonWhitespaceCharacterIndex);
  const method = await enclosingBlock(doc, pos, "method");
  const block = method ?? (await enclosingBlock(doc, pos, "class"));
  const last = Math.min(Math.max(endLine, startLine), doc.lineCount) - 1;
  const range = block?.range ?? new vscode.Range(startLine - 1, 0, last, doc.lineAt(last).text.length);
  const found = { path, startLine: range.start.line + 1, endLine: range.end.line + 1, code: doc.getText(range), name: block?.name };
  const scope = method ? "method" : block ? "class" : last >= startLine ? "selection" : "line";
  const now = await codeFinder(repo).read(path);
  const by = now === undefined ? undefined : movedBy(now, found.startLine, found.code);
  if (by !== undefined) return { ...found, startLine: found.startLine + by, endLine: found.endLine + by, scope, where: describeSource({ path, revision: "HEAD" }) };
  return { ...found, scope, revision, where: describeSource({ path, revision, reviewId: review.id }) };
}
