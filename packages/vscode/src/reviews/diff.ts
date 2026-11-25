import * as vscode from "vscode";
import { fileAtRevision, headOf, shortSha, type Review, type ReviewFile } from "@codestudy/core";
import { getRepo } from "../repo.js";
import { SCHEME, parseRevisionUri, revisionUri } from "../uris.js";
import type { Node } from "./tree.js";

/** Serves files at a revision as read-only documents (codestudy: URIs, see uris.ts). */
class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const repo = await getRepo();
    const ref = parseRevisionUri(uri);
    if (!repo || !ref?.revision) return "";
    return (await fileAtRevision(repo.git, ref.revision, ref.path)) ?? "";
  }
}

async function openDiff(review: Review, file: ReviewFile, from: string | null, to: string) {
  const leftRev = file.status === "A" && from === review.base ? null : from;
  const left = revisionUri({ path: file.oldPath ?? file.path, revision: leftRev, reviewId: review.id });
  const right = revisionUri({ path: file.path, revision: file.status === "D" ? null : to, reviewId: review.id });
  await vscode.commands.executeCommand("vscode.diff", left, right, `${file.path} (${shortSha(from)} ↔ ${shortSha(to)})`);
}

/** Pick any two points (base or a commit in the review) and diff the file between them. */
async function compareRevisions(node: Node) {
  if (node.kind !== "file") return;
  const { review, file } = node;
  const points = [
    { label: "Base", description: shortSha(review.base), sha: review.base },
    ...review.revisions.map((r, i) => ({ label: `${i + 1}. ${r.subject}`, description: `${shortSha(r.sha)} · ${r.author}`, sha: r.sha })),
  ];
  const from = await vscode.window.showQuickPick(points, { placeHolder: `${file.path}: compare FROM` });
  if (!from) return;
  const to = await vscode.window.showQuickPick(points.slice(points.indexOf(from) + 1), { placeHolder: `${file.path}: compare TO` });
  if (to?.sha) await openDiff(review, file, from.sha, to.sha);
}

/** The review diff documents, opening a file's diff, and Compare Revisions… */
export function diffCommands(): vscode.Disposable[] {
  return [
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new RevisionContentProvider()),
    vscode.commands.registerCommand("codestudy.openFileDiff", async (node: Node) => {
      if (node.kind === "file") await openDiff(node.review, node.file, node.review.base, headOf(node.review));
    }),
    vscode.commands.registerCommand("codestudy.compareRevisions", compareRevisions),
  ];
}
