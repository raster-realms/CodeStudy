import { randomBytes } from "node:crypto";
import { Git } from "./git.js";
import { carryMarks } from "./changes.js";
import { nextSnapshot, resolveTarget, snapshotWithSubmodules, snapshotWorkingTree, type SubmoduleRepo } from "./history.js";
import { mergeReviews } from "./merge.js";
import type { Review, ReviewTarget } from "./types.js";

/** What fetching reviews did: ids of reviews that arrived new, moved ahead to the remote's version, or were merged. */
export interface FetchResult {
  added: string[];
  updated: string[];
  merged: string[];
}

/** Never let git ask for a password on a terminal nobody sees; credential helpers (GUI) still work. */
const NO_PROMPT = { GIT_TERMINAL_PROMPT: "0" };

export const REVIEW_REF_PREFIX = "refs/codestudy/reviews/";
const REVIEW_FILE = "review.json";

/** The review's last commit: the right side of its diffs. */
export const headOf = (review: Review): string => review.revisions[review.revisions.length - 1].sha;

/**
 * Reviews live in git itself: each review is a ref pointing at a commit chain whose tree holds review.json.
 * Every save is a new commit, so a review keeps its own edit history and syncs with plain push/fetch.
 */
export class ReviewStore {
  constructor(public readonly git: Git) {}

  static newId(): string {
    return "cr-" + randomBytes(4).toString("hex");
  }

  async create(opts: { title: string; author: string; target: ReviewTarget }): Promise<Review> {
    const resolved = await resolveTarget(this.git, opts.target);
    const now = new Date().toISOString();
    const review: Review = {
      schema: 1,
      id: ReviewStore.newId(),
      title: opts.title,
      author: opts.author,
      createdAt: now,
      updatedAt: now,
      state: "draft",
      target: opts.target,
      base: resolved.base,
      revisions: resolved.revisions,
      files: resolved.files,
      threads: [],
      readBy: {},
    };
    await this.save(review, null);
    return review;
  }

  /**
   * A review of the uncommitted changes: snapshots the working tree (see snapshotWorkingTree), then reviews the
   * snapshot. With `submodules`, their uncommitted changes are in the same review (see snapshotWithSubmodules).
   */
  async createFromWorkingTree(opts: { title: string; author: string; submodules?: SubmoduleRepo[] }): Promise<Review> {
    const env = await this.identityEnv();
    const commit = opts.submodules?.length ? await snapshotWithSubmodules(this.git, opts.submodules, env) : await snapshotWorkingTree(this.git, env);
    if (!commit) throw new Error("There are no uncommitted changes to review.");
    return this.create({ title: opts.title, author: opts.author, target: { kind: "worktree", commit } });
  }

  /**
   * Adds the working tree as it is now to an uncommitted-changes review, as its next revision. Changes people reviewed
   * stay reviewed while they're still the same; a file that changed again is to be reviewed again. Null when nothing
   * changed since the last revision.
   */
  async addRevision(id: string, submodules?: SubmoduleRepo[]): Promise<Review | null> {
    const review = await this.load(id);
    if (!review) throw new Error(`Review ${id} not found`);
    if (review.target.kind !== "worktree") throw new Error("Only a review of uncommitted changes can be updated.");
    const next = await nextSnapshot(this.git, review, submodules, await this.identityEnv());
    if (!next) return null;
    const updated: Review = { ...review, base: next.base, revisions: [...review.revisions, next.revision], files: next.files };
    const marks = await carryMarks(this.git, review, updated);
    return this.update(
      id,
      (r) => {
        if (headOf(r) !== headOf(review)) throw new Error("The review was updated somewhere else in the meantime: try again.");
        Object.assign(r, { base: next.base, revisions: updated.revisions, files: next.files });
        marks(r);
      },
      `add revision ${updated.revisions.length}`,
      // Like the first snapshot: kept, and pushed, with the review.
      [next.revision.sha, ...(next.base && next.base !== review.base ? [next.base] : [])],
    );
  }

  async list(): Promise<string[]> {
    const out = await this.git.run(["for-each-ref", "--format=%(refname)", REVIEW_REF_PREFIX]);
    return out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((ref) => ref.slice(REVIEW_REF_PREFIX.length));
  }

  async load(id: string): Promise<Review | null> {
    const json = await this.git.run(["cat-file", "blob", `${REVIEW_REF_PREFIX}${id}:${REVIEW_FILE}`], {
      allowFailure: true,
    });
    return json === null ? null : (JSON.parse(json) as Review);
  }

  async loadAll(): Promise<Review[]> {
    const ids = await this.list();
    const reviews = await Promise.all(ids.map((id) => this.load(id)));
    return reviews.filter((r): r is Review => r !== null);
  }

  /** Load, modify, save, with a compare-and-swap so concurrent writers don't silently overwrite each other. */
  async update(id: string, mutate: (review: Review) => void, message = "update review", keep: string[] = []): Promise<Review> {
    const ref = REVIEW_REF_PREFIX + id;
    const oldCommit = (await this.git.run(["rev-parse", "--verify", ref], { allowFailure: true }))?.trim();
    if (!oldCommit) throw new Error(`Review ${id} not found`);
    const review = await this.load(id);
    if (!review) throw new Error(`Review ${id} not found`);
    mutate(review);
    review.updatedAt = new Date().toISOString();
    await this.save(review, oldCommit, message, keep);
    return review;
  }

  private async save(review: Review, expectedOld: string | null, message = "create review", alsoParents: string[] = []): Promise<void> {
    const blob = (
      await this.git.run(["hash-object", "-w", "--stdin"], { input: JSON.stringify(review, null, 2) + "\n" })
    ).trim();
    const tree = (await this.git.run(["mktree"], { input: `100644 blob ${blob}\t${REVIEW_FILE}\n` })).trim();
    const commitArgs = ["commit-tree", tree, "-m", `${review.id}: ${message}`];
    if (expectedOld) commitArgs.push("-p", expectedOld);
    // A working-tree snapshot is no branch's commit: the review's first commit keeps it reachable (safe from gc, pushed along).
    else if (review.target.kind === "worktree") commitArgs.push("-p", review.target.commit);
    // A merge of two versions keeps both histories; a new revision is kept like the first.
    for (const p of alsoParents) commitArgs.push("-p", p);
    const commit = (await this.git.run(commitArgs, { env: await this.identityEnv() })).trim();
    // An all-zero old value means "must not exist yet".
    const old = expectedOld ?? "0".repeat(40);
    await this.git.run(["update-ref", REVIEW_REF_PREFIX + review.id, commit, old]);
  }

  /** Fall back to a neutral identity if the repo has no user configured, so creating a review never fails on that. */
  private async identityEnv(): Promise<Record<string, string>> {
    const name = await this.git.userName();
    const email = (await this.git.run(["config", "user.email"], { allowFailure: true }))?.trim();
    const env: Record<string, string> = {};
    if (!name) env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = "codestudy";
    if (!email) env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "codestudy@localhost";
    return env;
  }

  /**
   * Delete a review for good: removes its ref, so the review and its edit history are gone from this repository
   * (git may keep the objects until its next garbage collection). Copies already pushed to a remote stay there.
   */
  async delete(id: string): Promise<void> {
    const ref = REVIEW_REF_PREFIX + id;
    const exists = await this.git.run(["rev-parse", "--verify", "--quiet", ref], { allowFailure: true });
    if (!exists) throw new Error(`Review ${id} not found`);
    await this.git.run(["update-ref", "-d", ref]);
  }

/** Where fetched reviews are kept before they're merged into yours. */
  static remoteRefPrefix(remote: string): string {
    return `refs/codestudy/remotes/${remote}/reviews/`;
  }

  /**
   * Send your reviews to the remote. Only moves the remote's reviews forward: if someone pushed a review since you
   * last fetched, git rejects it and you fetch (which merges) first. sync() does both.
   */
  async push(remote = "origin"): Promise<void> {
    if (!(await this.list()).length) return;
    try {
      await this.git.run(["push", "--porcelain", remote, `${REVIEW_REF_PREFIX}*:${REVIEW_REF_PREFIX}*`], { env: NO_PROMPT });
    } catch (e) {
      const text = (e as Error).message;
      if (/rejected|non-fast-forward|fetch first/.test(text)) throw new Error("Someone pushed reviews in the meantime: sync again to merge them first.");
      throw e;
    }
  }

  /**
   * Get the remote's reviews and merge them into yours, review by review: new ones are added, ones only the remote
   * changed move ahead, and ones changed on both sides are merged (see mergeReviews) into a commit with both
   * histories. Your unpushed work is never thrown away.
   */
  async fetch(remote = "origin"): Promise<FetchResult> {
    const tracking = ReviewStore.remoteRefPrefix(remote);
    await this.git.run(["fetch", "--prune", "--no-tags", remote, `+${REVIEW_REF_PREFIX}*:${tracking}*`], { env: NO_PROMPT });
    const out = await this.git.run(["for-each-ref", "--format=%(refname) %(objectname)", tracking]);
    const result: FetchResult = { added: [], updated: [], merged: [] };
    for (const line of out.split("\n").filter(Boolean)) {
      const [ref, theirs] = line.split(" ");
      const id = ref.slice(tracking.length);
      const local = REVIEW_REF_PREFIX + id;
      const ours = (await this.git.run(["rev-parse", "--verify", "--quiet", local], { allowFailure: true }))?.trim();
      if (!ours) {
        await this.git.run(["update-ref", local, theirs, "0".repeat(40)]);
        result.added.push(id);
      } else if (ours === theirs || (await this.isAncestor(theirs, ours))) {
        continue; // nothing new there, or yours already has it
      } else if (await this.isAncestor(ours, theirs)) {
        await this.git.run(["update-ref", local, theirs, ours]);
        result.updated.push(id);
      } else {
        const baseCommit = (await this.git.run(["merge-base", ours, theirs], { allowFailure: true }))?.trim();
        const [base, mine, other] = await Promise.all([baseCommit ? this.loadAt(baseCommit) : null, this.loadAt(ours), this.loadAt(theirs)]);
        await this.save(mergeReviews(base, mine, other), ours, `merge ${remote}`, [theirs]);
        result.merged.push(id);
      }
    }
    return result;
  }

  /** Fetch (and merge), then push: afterwards you and the remote have the same reviews. */
  async sync(remote = "origin"): Promise<FetchResult> {
    const result = await this.fetch(remote);
    await this.push(remote);
    return result;
  }

  private async isAncestor(a: string, b: string): Promise<boolean> {
    return (await this.git.run(["merge-base", "--is-ancestor", a, b], { allowFailure: true })) !== null;
  }

  private async loadAt(commit: string): Promise<Review> {
    return JSON.parse(await this.git.run(["cat-file", "blob", `${commit}:${REVIEW_FILE}`])) as Review;
  }
}
