import type { Review } from "./types.js";

/** Where a review shows in someone's list. Trash wins over tracking. */
export type Shelf = "tracked" | "active" | "trash";

export function shelfOf(review: Review, user: string): Shelf {
  if (review.trashed) return "trash";
  return isTracked(review, user) ? "tracked" : "active";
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
