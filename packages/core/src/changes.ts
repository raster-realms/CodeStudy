import { createHash } from "node:crypto";
import { Git } from "./git.js";
import { setFilesReviewed } from "./shelf.js";
import type { Anchor, Review, ReviewFile } from "./types.js";

/**
 * One change (hunk) of a file's diff: lines removed from the old side and lines put in their place.
 * Lines keep their own "\r" when the file has CRLF endings, so applying a change reproduces the file byte for byte.
 */
export interface Change {
  /** Stable within a review: a hash of the removed and added text (with a suffix for repeats in one file). */
  id: string;
  /** 1-based first removed line; for a pure insertion, the old line the new lines come after (0 = top of file). */
  oldStart: number;
  oldLines: string[];
  /** 1-based first added line; for a pure deletion, the new line the removal comes after (0 = top of file). */
  newStart: number;
  newLines: string[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The changes of a zero-context unified diff (`git diff -U0`), in file order. */
export function parseChanges(diff: string): Change[] {
  const changes: Omit<Change, "id">[] = [];
  let cur: Omit<Change, "id"> | undefined;
  for (const line of diff.split("\n")) {
    const h = HUNK.exec(line);
    if (h) {
      cur = { oldStart: Number(h[1]), oldLines: [], newStart: Number(h[3]), newLines: [] };
      changes.push(cur);
    } else if (cur && line.startsWith("-") && !line.startsWith("---")) cur.oldLines.push(line.slice(1));
    else if (cur && line.startsWith("+") && !line.startsWith("+++")) cur.newLines.push(line.slice(1));
  }
  const seen = new Map<string, number>();
  return changes.map((c) => {
    const hash = createHash("sha1").update(c.oldLines.join("\n")).update("\0").update(c.newLines.join("\n")).digest("hex").slice(0, 12);
    const n = seen.get(hash) ?? 0;
    seen.set(hash, n + 1);
    return { ...c, id: n ? `${hash}-${n}` : hash };
  });
}

/** The changes between a file at two revisions; null on either side means the file doesn't exist there. */
export async function fileChanges(git: Git, from: string | null, oldPath: string, to: string | null, newPath: string): Promise<Change[]> {
  const blob = async (rev: string | null, path: string) =>
    rev ? `${rev}:${path}` : (await git.run(["hash-object", "-w", "--stdin"], { input: "" })).trim();
  const [a, b] = await Promise.all([blob(from, oldPath), blob(to, newPath)]);
  const out = await git.run(["diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", a, b], { allowFailure: true });
  return parseChanges(out ?? "");
}

/** The old text with the given changes applied: those changes stop showing as differences against the new text. */
export function applyChanges(oldText: string, changes: Change[]): string {
  const lines = oldText.split("\n");
  for (const c of [...changes].sort((x, y) => y.oldStart - x.oldStart)) {
    const at = c.oldLines.length ? c.oldStart - 1 : c.oldStart;
    lines.splice(at, c.oldLines.length, ...c.newLines);
  }
  return lines.join("\n");
}

/** Line numbers between the old text and the old text with `applied` changes in it (both 1-based). */
export class LineMap {
  private readonly applied: Change[];
  constructor(applied: Change[]) {
    this.applied = [...applied].sort((a, b) => a.oldStart - b.oldStart);
  }

  /** Where an old line is after applying; a removed line goes to the first line that replaced it. */
  toApplied(line: number): number {
    let shift = 0;
    for (const c of this.applied) {
      const first = c.oldLines.length ? c.oldStart : c.oldStart + 1; // first old line at or after the change
      if (line < first) break;
      if (c.oldLines.length && line < c.oldStart + c.oldLines.length) return c.oldStart + shift;
      shift += c.newLines.length - c.oldLines.length;
    }
    return line + shift;
  }

  /** Where a line of the applied text was in the old text; an inserted line goes to the old line at its place. */
  toOld(line: number): number {
    let shift = 0;
    for (const c of this.applied) {
      const start = (c.oldLines.length ? c.oldStart : c.oldStart + 1) + shift; // in applied numbering
      if (line < start) break;
      if (line < start + c.newLines.length) return Math.max(1, c.oldStart);
      shift += c.newLines.length - c.oldLines.length;
    }
    return line - shift;
  }
}

/** The changes of a review's file, from the base to the last revision. */
export function reviewFileChanges(git: Git, review: Review, file: ReviewFile): Promise<Change[]> {
  const head = review.revisions[review.revisions.length - 1].sha;
  return fileChanges(git, file.status === "A" ? null : review.base, file.oldPath ?? file.path, file.status === "D" ? null : head, file.path);
}

/**
 * Everyone's marks after a review got a new revision: in a file that changed again, only the changes that are still
 * the same stay reviewed. Returns what to do to the stored review.
 */
export async function carryMarks(git: Git, before: Review, after: Review): Promise<(r: Review) => void> {
  const head = (r: Review) => r.revisions[r.revisions.length - 1].sha;
  const touched = new Set((await git.run(["diff", "--name-only", "--no-renames", "-z", head(before), head(after)])).split("\0").filter(Boolean));
  const people = [...new Set([...Object.keys(before.readBy), ...Object.keys(before.reviewedChanges ?? {})])];
  const marked = (f: ReviewFile) => people.some((u) => before.readBy[u]?.includes(f.path) || before.reviewedChanges?.[u]?.[f.path]);
  const left = new Set(after.files.map((f) => f.path));
  const files = before.files.filter((f) => marked(f) && (touched.has(f.path) || !left.has(f.path)));
  const ids = new Map<string, { old: string[]; now: string[] }>();
  for (const f of files) {
    const next = after.files.find((x) => x.path === f.path);
    const [old, now] = await Promise.all([reviewFileChanges(git, before, f), next ? reviewFileChanges(git, after, next) : []]);
    ids.set(f.path, { old: old.map((c) => c.id), now: now.map((c) => c.id) });
  }
  return (r) => {
    for (const user of new Set([...Object.keys(r.readBy), ...Object.keys(r.reviewedChanges ?? {})]))
      for (const [path, { old, now }] of ids) {
        const read = r.readBy[user]?.includes(path) ?? false;
        const had = new Set([...(read ? old : []), ...reviewedChangeIds(r, user, path)]);
        const kept = now.filter((id) => had.has(id));
        resetChangesReviewed(r, user, [path]);
        setChangesReviewed(r, user, path, kept, true);
        setFilesReviewed(r, user, [path], !!now.length && kept.length === now.length);
      }
  };
}

/**
 * Where a comment made on one revision of an uncommitted-changes review is in a later one (its lines moved with the
 * edits in between), or null when it isn't shown there: the comment is newer, or on the other side of the diff.
 */
export async function anchorIn(git: Git, review: Review, anchor: Anchor, revision: string): Promise<{ startLine: number; endLine: number } | null> {
  const same = { startLine: anchor.startLine, endLine: anchor.endLine };
  if (anchor.revision === revision) return same;
  if (review.target.kind !== "worktree") return null;
  const at = (sha: string) => review.revisions.findIndex((r) => r.sha === sha);
  const isBase = (sha: string) => sha === review.base || sha === review.revisions[0].parents[0];
  // An update may have made a new base: the same files, and more.
  if (isBase(anchor.revision)) return isBase(revision) ? same : null;
  if (at(anchor.revision) < 0 || at(anchor.revision) > at(revision)) return null;
  const lines = new LineMap(await fileChanges(git, anchor.revision, anchor.path, revision, anchor.path));
  const startLine = Math.max(1, lines.toApplied(anchor.startLine));
  return { startLine, endLine: Math.max(startLine, lines.toApplied(anchor.endLine)) };
}

/** Ids of the changes one person marked as reviewed in one file of a review. */
export function reviewedChangeIds(review: Review, user: string, path: string): Set<string> {
  return new Set(review.reviewedChanges?.[user]?.[path] ?? []);
}

/** Mark changes of a file as reviewed, or not, for one person. Others' marks don't change. */
export function setChangesReviewed(review: Review, user: string, path: string, ids: string[], reviewed: boolean): void {
  const mine = reviewedChangeIds(review, user, path);
  for (const id of ids) reviewed ? mine.add(id) : mine.delete(id);
  const byUser = (review.reviewedChanges ??= {});
  const byPath = (byUser[user] ??= {});
  if (mine.size) byPath[path] = [...mine].sort();
  else delete byPath[path];
  if (!Object.keys(byPath).length) delete byUser[user];
  if (!Object.keys(byUser).length) delete review.reviewedChanges;
}

/** Forget one person's change marks for these files. */
export function resetChangesReviewed(review: Review, user: string, paths: string[]): void {
  for (const p of paths) setChangesReviewed(review, user, p, [...reviewedChangeIds(review, user, p)], false);
}

/** How many changes of a file one person marked as reviewed. */
export function reviewedChangeCount(review: Review, user: string, path: string): number {
  return review.reviewedChanges?.[user]?.[path]?.length ?? 0;
}

/** Everyone who marked one change of a file as reviewed. */
export function changeReviewers(review: Review, path: string, id: string): string[] {
  const byUser = review.reviewedChanges ?? {};
  return Object.keys(byUser).filter((u) => byUser[u][path]?.includes(id)).sort();
}
