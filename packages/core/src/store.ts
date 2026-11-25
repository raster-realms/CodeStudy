import { randomBytes } from "node:crypto";
import { Git } from "./git.js";
import { resolveTarget } from "./history.js";
import type { Review, ReviewTarget } from "./types.js";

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
  async update(id: string, mutate: (review: Review) => void, message = "update review"): Promise<Review> {
    const ref = REVIEW_REF_PREFIX + id;
    const oldCommit = (await this.git.run(["rev-parse", "--verify", ref], { allowFailure: true }))?.trim();
    if (!oldCommit) throw new Error(`Review ${id} not found`);
    const review = await this.load(id);
    if (!review) throw new Error(`Review ${id} not found`);
    mutate(review);
    review.updatedAt = new Date().toISOString();
    await this.save(review, oldCommit, message);
    return review;
  }

  private async save(review: Review, expectedOld: string | null, message = "create review"): Promise<void> {
    const blob = (
      await this.git.run(["hash-object", "-w", "--stdin"], { input: JSON.stringify(review, null, 2) + "\n" })
    ).trim();
    const tree = (await this.git.run(["mktree"], { input: `100644 blob ${blob}\t${REVIEW_FILE}\n` })).trim();
    const commitArgs = ["commit-tree", tree, "-m", `${review.id}: ${message}`];
    if (expectedOld) commitArgs.push("-p", expectedOld);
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

  async push(remote = "origin"): Promise<void> {
    await this.git.run(["push", remote, `${REVIEW_REF_PREFIX}*:${REVIEW_REF_PREFIX}*`]);
  }

  async fetch(remote = "origin"): Promise<void> {
    // The + allows a fetched review to replace the local one; merging divergent reviews comes later.
    await this.git.run(["fetch", remote, `+${REVIEW_REF_PREFIX}*:${REVIEW_REF_PREFIX}*`]);
  }
}
