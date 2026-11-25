import * as vscode from "vscode";
import { shortSha } from "@codestudy/core";
import { getRepo, sourceOf, type SourceRef } from "../repo.js";

/** The active editor and where its text comes from, or undefined after telling the user what to open. */
export async function activeSource(): Promise<{ editor: vscode.TextEditor; src: SourceRef } | undefined> {
  const editor = vscode.window.activeTextEditor;
  const repo = await getRepo();
  const src = editor && repo && sourceOf(repo, editor.document.uri);
  if (src) return { editor, src };
  vscode.window.showInformationMessage("CodeStudy: open a file from the repository first.");
}

/** How a prompt describes where code comes from. */
export function describeSource(src: SourceRef): string {
  if (src.revision === "HEAD") return "in the working tree";
  return `at commit ${shortSha(src.revision)}${src.reviewId ? ` (in review ${src.reviewId})` : ""}; read it with get_file`;
}
