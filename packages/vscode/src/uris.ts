import * as vscode from "vscode";

export const SCHEME = "codestudy";
/** The editable right side of an uncommitted-changes review: saving it turns the edits into suggestions. */
export const EDIT_SCHEME = "codestudy-edit";

/** A review document (read-only or editable). */
export const isRevisionUri = (uri: vscode.Uri) => uri.scheme === SCHEME || uri.scheme === EDIT_SCHEME;

/** A file at a revision, optionally inside a review: codestudy:/path?rev=<sha|empty>&review=<id> */
export interface RevisionRef {
  path: string;
  /** null = the file does not exist on this side (empty document). */
  revision: string | null;
  reviewId?: string;
  /**
   * Left side of a review file's main diff: the review file (its new path) whose reviewed changes are applied to this
   * text, so they stop showing as differences.
   */
  hideReviewedOf?: string;
  /** One revision of an uncommitted-changes review on its own: no change marks there. */
  single?: boolean;
  /** Editable (see EDIT_SCHEME). */
  editable?: boolean;
}

export function revisionUri(ref: RevisionRef): vscode.Uri {
  const q = new URLSearchParams({ rev: ref.revision ?? "empty" });
  if (ref.reviewId) q.set("review", ref.reviewId);
  if (ref.hideReviewedOf) q.set("hide", ref.hideReviewedOf);
  if (ref.single) q.set("single", "1");
  return vscode.Uri.from({ scheme: ref.editable ? EDIT_SCHEME : SCHEME, path: "/" + ref.path, query: q.toString() });
}

export function parseRevisionUri(uri: vscode.Uri): RevisionRef | null {
  if (!isRevisionUri(uri)) return null;
  const q = new URLSearchParams(uri.query);
  const rev = q.get("rev");
  return {
    path: uri.path.slice(1),
    revision: !rev || rev === "empty" ? null : rev,
    reviewId: q.get("review") ?? undefined,
    hideReviewedOf: q.get("hide") ?? undefined,
    single: q.has("single") || undefined,
    editable: uri.scheme === EDIT_SCHEME || undefined,
  };
}
