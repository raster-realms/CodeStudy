import * as vscode from "vscode";
import { fileAtRevision, headOf, shortSha, type Review, type ReviewFile } from "@codestudy/core";
import { getRepo } from "../repo.js";
import { SCHEME, parseRevisionUri, revisionUri } from "../uris.js";
import { leftSideText, mainDiffUris, type ChangeMarks } from "./changes.js";
import type { Node } from "./tree.js";

/** A file of one revision on its own: before and after that update. */
async function openRevisionDiff(review: Review, file: ReviewFile, index: number) {
  const { sha, parents } = review.revisions[index];
  const before = file.status === "A" ? null : (parents[0] ?? null);
  // Comments on the first revision's old side are the base's; later on, the old side is the revision before.
  const left = revisionUri({ path: file.oldPath ?? file.path, revision: before, reviewId: index ? undefined : review.id, single: true });
  const right = revisionUri({ path: file.path, revision: file.status === "D" ? null : sha, reviewId: review.id, single: true });
  await vscode.commands.executeCommand("vscode.diff", left, right, `${file.path} (revision ${index + 1})`);
}

/**
 * Serves files at a revision as read-only documents (codestudy: URIs, see uris.ts). The left side of a file's
 * main diff comes with the reader's reviewed changes applied, so they don't show as differences.
 */
class RevisionContentProvider implements vscode.TextDocumentContentProvider {
  constructor(readonly onDidChange: vscode.Event<vscode.Uri>) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const repo = await getRepo();
    const ref = parseRevisionUri(uri);
    if (!repo || !ref) return "";
    if (ref.hideReviewedOf) {
      const text = await leftSideText(uri).catch(() => undefined);
      if (text !== undefined) return text;
    }
    if (!ref.revision) return "";
    return (await fileAtRevision(repo.git, ref.revision, ref.path)) ?? "";
  }
}

async function openDiff(review: Review, file: ReviewFile, from: string | null, to: string) {
  const main = from === review.base && to === headOf(review);
  const leftRev = file.status === "A" && from === review.base ? null : from;
  const { left, right } = main
    ? mainDiffUris(review, file)
    : {
        left: revisionUri({ path: file.oldPath ?? file.path, revision: leftRev, reviewId: review.id }),
        right: revisionUri({ path: file.path, revision: file.status === "D" ? null : to, reviewId: review.id }),
      };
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
export function diffCommands(marks: ChangeMarks): vscode.Disposable[] {
  return [
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, new RevisionContentProvider(marks.onDidChangeDiffDoc)),
    vscode.commands.registerCommand("codestudy.openFileDiff", async (node: Node) => {
      if (node.kind === "file" && node.revision !== undefined) await openRevisionDiff(node.review, node.file, node.revision);
      else if (node.kind === "file") await openDiff(node.review, node.file, node.review.base, headOf(node.review));
    }),
    vscode.commands.registerCommand("codestudy.compareRevisions", compareRevisions),
  ];
}
