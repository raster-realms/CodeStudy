import type { Comment, Review, Thread } from "./types.js";

/**
 * Three-way merge of two versions of a review that were changed in two places (two people, or two clones) since
 * their common version `base`. Nothing anyone did is lost:
 * - per-person data (reviewed files and changes, tracking, approvals) merges item by item, so one person's marks
 *   never undo another's, and a mark someone removed stays removed;
 * - comment threads and comments are joined by id, so everyone's comments and replies are kept;
 * - single values (title, state, resolved, a comment's status…) take the side that changed them; if both did,
 *   the more recently saved version wins.
 */
export function mergeReviews(base: Review | null, ours: Review, theirs: Review): Review {
  const oursNewer = ours.updatedAt >= theirs.updatedAt;
  const value = <T>(get: (r: Review) => T): T => pick(base && get(base), get(ours), get(theirs), oursNewer);

  const merged: Review = { ...ours };
  merged.title = value((r) => r.title);
  merged.state = value((r) => r.state);
  setOptional(merged, "summary", value((r) => r.summary));
  const trash = value((r) => ({ trashed: r.trashed, trashedAt: r.trashedAt }));
  setOptional(merged, "trashed", trash.trashed);
  setOptional(merged, "trashedAt", trash.trashedAt);
  merged.updatedAt = oursNewer ? ours.updatedAt : theirs.updatedAt;

  // Per person: "user\0path" for reviewed files, "user\0path\0change" for reviewed changes.
  const readAtoms = (r: Review | null) => Object.entries(r?.readBy ?? {}).flatMap(([u, paths]) => paths.map((p) => `${u}\0${p}`));
  merged.readBy = {};
  for (const atom of mergeSet(readAtoms(base), readAtoms(ours), readAtoms(theirs))) {
    const [u, p] = atom.split("\0");
    (merged.readBy[u] ??= []).push(p);
  }
  Object.values(merged.readBy).forEach((paths) => paths.sort());

  const changeAtoms = (r: Review | null) =>
    Object.entries(r?.reviewedChanges ?? {}).flatMap(([u, byPath]) => Object.entries(byPath).flatMap(([p, ids]) => ids.map((id) => `${u}\0${p}\0${id}`)));
  const changes: NonNullable<Review["reviewedChanges"]> = {};
  for (const atom of mergeSet(changeAtoms(base), changeAtoms(ours), changeAtoms(theirs))) {
    const [u, p, id] = atom.split("\0");
    ((changes[u] ??= {})[p] ??= []).push(id);
  }
  Object.values(changes).forEach((byPath) => Object.values(byPath).forEach((ids) => ids.sort()));
  setOptional(merged, "reviewedChanges", Object.keys(changes).length ? changes : undefined);

  // New revisions of uncommitted changes. Added on both sides: all are kept, the more recent side's is the last.
  const [older, newer] = oursNewer ? [theirs, ours] : [ours, theirs];
  const has = (r: Review, sha: string) => r.revisions.some((x) => x.sha === sha);
  const ahead = newer.revisions.every((x) => has(older, x.sha)) ? older : newer;
  const other = ahead === ours ? theirs : ours;
  const common = ahead.revisions.filter((x) => has(other, x.sha));
  merged.revisions = [...common, ...other.revisions.filter((x) => !has(ahead, x.sha)), ...ahead.revisions.filter((x) => !has(other, x.sha))];
  merged.base = ahead.base;
  merged.files = ahead.files;

  const tracked = mergeSet(base?.trackedBy ?? [], ours.trackedBy ?? [], theirs.trackedBy ?? []);
  setOptional(merged, "trackedBy", tracked.length ? tracked : undefined);

  const archived = mergeSet(base?.archivedBy ?? [], ours.archivedBy ?? [], theirs.archivedBy ?? []);
  setOptional(merged, "archivedBy", archived.length ? archived : undefined);

  merged.threads = mergeById(base?.threads ?? [], ours.threads, theirs.threads, (b, o, t) => mergeThread(b, o, t, oursNewer));
  return merged;
}

function mergeThread(base: Thread | undefined, ours: Thread, theirs: Thread, oursNewer: boolean): Thread {
  return {
    ...ours,
    severity: pick(base?.severity, ours.severity, theirs.severity, oursNewer),
    resolved: pick(base?.resolved, ours.resolved, theirs.resolved, oursNewer),
    comments: mergeById(base?.comments ?? [], ours.comments, theirs.comments, (b, o, t) => mergeComment(b, o, t, oursNewer)).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    ),
  };
}

function mergeComment(base: Comment | undefined, ours: Comment, theirs: Comment, oursNewer: boolean): Comment {
  const merged: Comment = {
    ...ours,
    body: pick(base?.body, ours.body, theirs.body, oursNewer),
    status: pick(base?.status, ours.status, theirs.status, oursNewer),
  };
  const approved = mergeSet(base?.approvedBy ?? [], ours.approvedBy ?? [], theirs.approvedBy ?? []);
  setOptional(merged, "approvedBy", approved.length ? approved : undefined);
  setOptional(merged, "appliedBy", pick(base?.appliedBy, ours.appliedBy, theirs.appliedBy, oursNewer));
  return merged;
}

/** Items by id: everything either side has, merged where both have it, in our order then theirs. */
function mergeById<T extends { id: string }>(base: T[], ours: T[], theirs: T[], merge: (b: T | undefined, o: T, t: T) => T): T[] {
  const baseById = new Map(base.map((x) => [x.id, x]));
  const theirsById = new Map(theirs.map((x) => [x.id, x]));
  const oursIds = new Set(ours.map((x) => x.id));
  return [
    ...ours.map((o) => (theirsById.has(o.id) ? merge(baseById.get(o.id), o, theirsById.get(o.id)!) : o)),
    ...theirs.filter((t) => !oursIds.has(t.id)),
  ];
}

/** A set changed on two sides: kept if neither side removed it, added if either side added it. Our order first. */
export function mergeSet(base: string[], ours: string[], theirs: string[]): string[] {
  const b = new Set(base);
  const o = new Set(ours);
  const t = new Set(theirs);
  const keep = (x: string) => (b.has(x) ? o.has(x) && t.has(x) : o.has(x) || t.has(x));
  return [...new Set([...ours, ...theirs])].filter(keep);
}

/** A value changed on two sides: the side that changed it; when both did, the newer side. */
function pick<T>(base: T | null | undefined, ours: T, theirs: T, oursNewer: boolean): T {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (same(ours, theirs) || same(base, theirs)) return ours;
  if (same(base, ours)) return theirs;
  return oursNewer ? ours : theirs;
}

function setOptional<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | undefined) {
  if (value === undefined) delete obj[key];
  else obj[key] = value;
}
