import type { Review } from "./types.js";

/** Where a review shows in someone's list. Trash wins over the archive, the archive over tracking. */
export type Shelf = "tracked" | "active" | "archive" | "trash";

export function shelfOf(review: Review, user: string): Shelf {
  if (review.trashed) return "trash";
  if (isArchived(review, user)) return "archive";
  return isTracked(review, user) ? "tracked" : "active";
}

export function isArchived(review: Review, user: string): boolean {
  return review.archivedBy?.includes(user) ?? false;
}

/** Archive a review for one person, or bring it back. Per person, like tracking. */
export function setArchived(review: Review, user: string, archived: boolean): void {
  const others = (review.archivedBy ?? []).filter((u) => u !== user);
  review.archivedBy = archived ? [...others, user] : others;
  if (review.archivedBy.length === 0) delete review.archivedBy;
}

export function isTracked(review: Review, user: string): boolean {
  return review.trackedBy?.includes(user) ?? false;
}

/** Pin or unpin a review for one person. Tracking is per person, so others' lists don't change. */
export function setTracked(review: Review, user: string, tracked: boolean): void {
  const others = (review.trackedBy ?? []).filter((u) => u !== user);
  review.trackedBy = tracked ? [...others, user] : others;
  if (review.trackedBy.length === 0) delete review.trackedBy;
}

/** Whether one person marked a file of the review as reviewed (stored in `readBy`, per person). */
export function isFileReviewed(review: Review, user: string, path: string): boolean {
  return review.readBy[user]?.includes(path) ?? false;
}

/** Marks files as reviewed, or not, for one person. Others' marks don't change. */
export function setFilesReviewed(review: Review, user: string, paths: string[], reviewed: boolean): void {
  const mine = new Set(review.readBy[user] ?? []);
  for (const p of paths) reviewed ? mine.add(p) : mine.delete(p);
  if (mine.size) review.readBy[user] = [...mine].sort();
  else delete review.readBy[user];
}

/** Everyone who marked a file of the review as reviewed. */
export function fileReviewers(review: Review, path: string): string[] {
  return Object.keys(review.readBy).filter((u) => review.readBy[u].includes(path)).sort();
}

/** Everyone who has reviewed something in the review, with how many of its files they marked as reviewed. */
export function reviewProgress(review: Review): { user: string; files: number }[] {
  const users = new Set([...Object.keys(review.readBy), ...Object.keys(review.reviewedChanges ?? {})]);
  return [...users].sort().map((user) => ({ user, files: reviewedCount(review, user) }));
}

/** How many of the review's files one person has marked as reviewed. */
export function reviewedCount(review: Review, user: string): number {
  return review.files.filter((f) => isFileReviewed(review, user, f.path)).length;
}

/** Move a review to the trash, or restore it. Trash is shared: everyone sees it there. */
export function setTrashed(review: Review, trashed: boolean, now = new Date()): void {
  if (trashed) {
    review.trashed = true;
    review.trashedAt = now.toISOString();
  } else {
    delete review.trashed;
    delete review.trashedAt;
  }
}
