import * as vscode from "vscode";

export const SCHEME = "codestudy";

/** A file at a revision, optionally inside a review: codestudy:/path?rev=<sha|empty>&review=<id> */
export interface RevisionRef {
  path: string;
  /** null = the file does not exist on this side (empty document). */
  revision: string | null;
  reviewId?: string;
}

export function revisionUri(ref: RevisionRef): vscode.Uri {
  const q = new URLSearchParams({ rev: ref.revision ?? "empty" });
  if (ref.reviewId) q.set("review", ref.reviewId);
  return vscode.Uri.from({ scheme: SCHEME, path: "/" + ref.path, query: q.toString() });
}

export function parseRevisionUri(uri: vscode.Uri): RevisionRef | null {
  if (uri.scheme !== SCHEME) return null;
  const q = new URLSearchParams(uri.query);
  const rev = q.get("rev");
  return {
    path: uri.path.slice(1),
    revision: !rev || rev === "empty" ? null : rev,
    reviewId: q.get("review") ?? undefined,
  };
}
