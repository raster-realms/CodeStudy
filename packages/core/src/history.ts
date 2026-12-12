import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { Git } from "./git.js";
import type { FileStatus, Review, Revision, ReviewFile, ReviewTarget } from "./types.js";

const FS = "\x1f";
const RS = "\x1e";
const LOG_FORMAT = `--format=%H${FS}%P${FS}%an${FS}%aI${FS}%s${RS}`;

export function parseLog(out: string): Revision[] {
  return out
    .split(RS)
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha, parents, author, date, subject] = r.split(FS);
      return { sha, parents: parents ? parents.split(" ") : [], author, date, subject };
    });
}

export function parseNameStatus(out: string): ReviewFile[] {
  const files: ReviewFile[] = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const status = parts[0][0] as FileStatus;
    if ((status === "R" || status === "C") && parts.length >= 3) {
      files.push({ path: parts[2], oldPath: parts[1], status });
    } else {
      files.push({ path: parts[1], status });
    }
  }
  return files;
}

/** The short form of a commit id, as git prints it. */
export const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : "empty");

/** One commit's metadata. */
async function readCommit(git: Git, sha: string): Promise<Revision> {
  return parseLog(await git.run(["log", "-1", LOG_FORMAT, sha]))[0];
}

/** Files one commit changed (against its first parent, or everything for a root commit). */
async function commitFiles(git: Git, sha: string): Promise<ReviewFile[]> {
  return parseNameStatus(await git.run(["diff-tree", "--no-commit-id", "-r", "-M", "--name-status", "--root", sha]));
}

export interface ResolvedTarget {
  base: string | null;
  revisions: Revision[];
  files: ReviewFile[];
}

/** Turn a review target into concrete commits and changed files. */
export async function resolveTarget(git: Git, target: ReviewTarget): Promise<ResolvedTarget> {
  switch (target.kind) {
    case "commit":
    case "worktree": {
      const sha = await git.revParse(target.commit);
      const commit = await readCommit(git, sha);
      return { base: commit.parents[0] ?? null, revisions: [commit], files: await commitFiles(git, sha) };
    }
    case "range": {
      const head = await git.revParse(target.head);
      const baseTip = await git.revParse(target.base);
      const base = (await git.run(["merge-base", baseTip, head])).trim();
      const revisions = parseLog(await git.run(["log", "--reverse", LOG_FORMAT, `${base}..${head}`]));
      const files = parseNameStatus(await git.run(["diff", "-M", "--name-status", base, head]));
      return { base, revisions, files };
    }
    case "fileHistory": {
      const ref = await git.revParse(target.ref ?? "HEAD");
      const revisions = parseLog(
        await git.run(["log", "--reverse", "--follow", LOG_FORMAT, ref, "--", target.path]),
      );
      if (revisions.length === 0) throw new Error(`No history for ${target.path}`);
      const base = revisions[0].parents[0] ?? null;
      return { base, revisions, files: [{ path: target.path, status: "M" }] };
    }
  }
}

export const SNAPSHOT_SUBJECT = "Uncommitted changes";

/** HEAD, its tree, and a tree of the working tree as it is now (staged, unstaged and untracked; ignored left out). */
async function workingTree(git: Git, env: Record<string, string>): Promise<{ head: string | null; headTree: string; tree: string }> {
  const head = (await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { allowFailure: true }))?.trim() || null;
  const index = resolve(git.cwd, (await git.run(["rev-parse", "--git-path", "index"])).trim());
  const temp = `${index}.codestudy-${randomBytes(4).toString("hex")}`;
  try {
    // A copy of the real index: same entries as HEAD plus what's staged, with git's stat cache (unchanged files
    // aren't hashed again). HEAD, the real index and the files are never touched.
    if (existsSync(index)) copyFileSync(index, temp);
    await git.run(["add", "-A", "--", "."], { env: { ...env, GIT_INDEX_FILE: temp } });
    const tree = (await git.run(["write-tree"], { env: { ...env, GIT_INDEX_FILE: temp } })).trim();
    const headTree = head ? (await git.run(["rev-parse", `${head}^{tree}`])).trim() : await emptyTree(git);
    return { head, headTree, tree };
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Record the working tree as a commit on top of HEAD without touching HEAD, the index or any file. Returns null when
 * there is nothing uncommitted.
 */
export async function snapshotWorkingTree(git: Git, env: Record<string, string> = {}): Promise<string | null> {
  const { head, headTree, tree } = await workingTree(git, env);
  if (tree === headTree) return null;
  const args = ["commit-tree", tree, "-m", SNAPSHOT_SUBJECT, ...(head ? ["-p", head] : [])];
  return (await git.run(args, { env })).trim();
}

/** A checked-out submodule: its path from the top repository's root (forward slashes) and its git. */
export interface SubmoduleRepo {
  path: string;
  git: Git;
}

/**
 * The uncommitted changes of a repository and its submodules in one snapshot, in the top repository: two commits,
 * a base and the snapshot on it, where each submodule is a folder instead of a submodule link. A submodule folder
 * holds only the files that changed there (before and after), so only those are copied into the top repository,
 * not the submodule's whole content or history. Paths are as in the working tree ("engine/src/a.cpp"), so the
 * review's files, comments and edit suggestions all point at the real files. Returns the snapshot commit (its parent
 * is the base), or null when nothing is uncommitted anywhere.
 */
export async function snapshotWithSubmodules(git: Git, submodules: SubmoduleRepo[], env: Record<string, string> = {}): Promise<string | null> {
  const top = await workingTree(git, env);
  const before: string[] = [];
  const after: string[] = [];
  const copy: { from: Git; shas: Set<string> }[] = [];
  // Deepest first doesn't matter: every submodule's own links are left out, its nested ones are submodules too.
  for (const sub of submodules) {
    const { headTree, tree } = await workingTree(sub.git, env);
    if (headTree === tree) continue;
    const raw = await sub.git.run(["diff-tree", "-r", "--no-renames", "-z", headTree, tree]);
    const parts = raw.split("\0");
    const shas = new Set<string>();
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [, oldMode, newMode, oldSha, newSha] = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) /.exec(parts[i]) ?? [];
      const path = `${sub.path}/${parts[i + 1]}`;
      if (!oldMode) continue;
      if (oldMode !== "000000" && oldMode !== "160000") before.push(`${oldMode} ${oldSha}\t${path}`), shas.add(oldSha);
      if (newMode !== "000000" && newMode !== "160000") after.push(`${newMode} ${newSha}\t${path}`), shas.add(newSha);
    }
    if (shas.size) copy.push({ from: sub.git, shas });
  }
  if (top.tree === top.headTree && !before.length && !after.length) return null;
  for (const { from, shas } of copy) await copyObjects(from, git, [...shas]);

  const unlink = submodules.map((s) => s.path);
  const [baseTree, snapTree] = await Promise.all([flatten(git, env, top.headTree, unlink, before), flatten(git, env, top.tree, unlink, after)]);
  const base = await commitTree(git, env, baseTree, baseSubject(submodules), top.head);
  return commitTree(git, env, snapTree, `${SNAPSHOT_SUBJECT} (with submodules)`, base);
}

const BASE_SUBJECT = "Before uncommitted changes (with submodules";
const baseSubject = (submodules: SubmoduleRepo[]) => `${BASE_SUBJECT} ${submodules.map((s) => s.path).join(", ")})`;

const commitTree = async (git: Git, env: Record<string, string>, tree: string, message: string, parent: string | null) =>
  (await git.run(["commit-tree", tree, "-m", message, ...(parent ? ["-p", parent] : [])], { env })).trim();

/** `tree` with the submodule links at `unlink` removed (they become folders) and `files` ("mode sha\tpath") put in. */
async function flatten(git: Git, env: Record<string, string>, tree: string, unlink: string[], files: string[]): Promise<string> {
  const index = resolve(git.cwd, (await git.run(["rev-parse", "--git-path", "index"])).trim()) + `.codestudy-${randomBytes(4).toString("hex")}`;
  const withIndex = { ...env, GIT_INDEX_FILE: index };
  try {
    await git.run(["read-tree", tree], { env: withIndex });
    const lines = [...unlink.map((p) => `0 ${"0".repeat(40)}\t${p}`), ...files];
    if (lines.length) await git.run(["update-index", "--index-info"], { env: withIndex, input: lines.join("\n") + "\n" });
    return (await git.run(["write-tree"], { env: withIndex })).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/** Whether an uncommitted-changes review covers submodules too. */
export async function coversSubmodules(git: Git, review: Pick<Review, "target" | "base">): Promise<boolean> {
  if (review.target.kind !== "worktree" || !review.base) return false;
  return (await git.run(["log", "-1", "--format=%s", review.base])).startsWith(BASE_SUBJECT);
}

/** Files of a tree: path → "mode sha". Submodule links are left out. */
async function treeFiles(git: Git, tree: string, under?: string): Promise<Map<string, string>> {
  const out = await git.run(["ls-tree", "-r", "-z", tree, ...(under ? ["--", `${under}/`] : [])]);
  return new Map(
    out.split("\0").flatMap((l): [string, string][] => {
      const m = /^(\d+) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(l);
      return m ? [[m[3], `${m[1]} ${m[2]}`]] : [];
    }),
  );
}

/**
 * The working tree as it is now, as the next revision of an uncommitted-changes review: a commit on the last revision
 * (its parent is what it's compared with). Null when nothing changed since.
 *
 * Only the submodule files that had changed are in the snapshots, so a submodule file that changes for the first time
 * now is also added, as it was before, to copies of the last revision and of the base: `base` is the new one.
 */
export async function nextSnapshot(
  git: Git,
  review: Pick<Review, "base" | "revisions">,
  submodules: SubmoduleRepo[] = [],
  env: Record<string, string> = {},
): Promise<{ base: string | null; revision: Revision; files: ReviewFile[] } | null> {
  const last = review.revisions[review.revisions.length - 1].sha;
  const treeOf = async (commit: string | null) => (commit ? (await git.run(["rev-parse", `${commit}^{tree}`])).trim() : emptyTree(git));
  const [lastTree, baseTree] = await Promise.all([treeOf(last), treeOf(review.base)]);
  const top = await workingTree(git, env);
  const subject = `${SNAPSHOT_SUBJECT}, revision ${review.revisions.length + 1}`;
  const now: string[] = [];
  const before: string[] = [];
  for (const sub of submodules) {
    const { headTree, tree } = await workingTree(sub.git, env);
    const [head, work, inLast, inBase] = await Promise.all([treeFiles(sub.git, headTree), treeFiles(sub.git, tree), treeFiles(git, lastTree, sub.path), treeFiles(git, baseTree, sub.path)]);
    // A nested submodule's files are its own.
    const nested = submodules.filter((s) => s.path.startsWith(`${sub.path}/`)).map((s) => `${s.path}/`);
    const known = new Set([...inLast.keys(), ...inBase.keys()].filter((p) => !nested.some((n) => p.startsWith(n))).map((p) => p.slice(sub.path.length + 1)));
    const changed = [...new Set([...head.keys(), ...work.keys()])].filter((p) => head.get(p) !== work.get(p));
    const shas = new Set<string>();
    const put = (list: string[], entry: string | undefined, path: string) => entry && (list.push(`${entry}\t${sub.path}/${path}`), shas.add(entry.split(" ")[1]));
    for (const p of new Set([...known, ...changed])) put(now, work.get(p), p);
    for (const p of changed) if (!known.has(p)) put(before, head.get(p), p);
    if (shas.size) await copyObjects(sub.git, git, [...shas]);
  }
  const unlink = submodules.map((s) => s.path);
  const tree = submodules.length ? await flatten(git, env, top.tree, unlink, now) : top.tree;
  if (tree === lastTree) return null;
  let parent = last;
  let { base } = review;
  if (before.length) {
    const [p, b] = await Promise.all([flatten(git, env, lastTree, unlink, before), flatten(git, env, baseTree, unlink, before)]);
    parent = await commitTree(git, env, p, `${SNAPSHOT_SUBJECT}, with the files that changed later`, last);
    base = await commitTree(git, env, b, baseSubject(submodules), base);
  }
  const revision = await readCommit(git, await commitTree(git, env, tree, subject, parent));
  const files = parseNameStatus(await git.run(["diff", "-M", "--name-status", base ?? (await emptyTree(git)), revision.sha]));
  return { base, revision, files };
}

/** The files one revision of an uncommitted-changes review changed: the first against the base, later ones against the one before. */
export const revisionFiles = (git: Git, revision: Revision): Promise<ReviewFile[]> => commitFiles(git, revision.sha);

/** Copy objects (blobs) from one repository's object store to another's, as one pack, bytes untouched. */
function copyObjects(from: Git, to: Git, shas: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const pack = spawn("git", ["pack-objects", "--stdout"], { cwd: from.cwd, windowsHide: true });
    const unpack = spawn("git", ["unpack-objects", "-q"], { cwd: to.cwd, windowsHide: true });
    const errors: string[] = [];
    pack.stderr.on("data", (d: Buffer) => errors.push(d.toString()));
    unpack.stderr.on("data", (d: Buffer) => errors.push(d.toString()));
    pack.on("error", fail);
    unpack.on("error", fail);
    pack.stdout.pipe(unpack.stdin);
    let exits = 0;
    const exited = (code: number | null) => {
      if (code !== 0) return fail(new Error(`copying changed files from a submodule failed: ${errors.join("").trim()}`));
      if (++exits === 2) done();
    };
    pack.on("close", exited);
    unpack.on("close", exited);
    pack.stdin.end(shas.join("\n") + "\n");
  });
}

/** File content at a revision, or null if the file does not exist there. */
export async function fileAtRevision(git: Git, revision: string, path: string): Promise<string | null> {
  return git.run(["show", `${revision}:${path}`], { allowFailure: true });
}

/** Unified diff of one file between two revisions. A null "from" means the empty tree. */
export async function diffFile(git: Git, from: string | null, to: string, path: string): Promise<string> {
  const fromRev = from ?? (await emptyTree(git));
  return git.run(["diff", "-M", fromRev, to, "--", path]);
}

export interface CommitDetails extends Revision {
  /** Full commit message. */
  message: string;
  files: ReviewFile[];
  /** Unified diff of the commit, cut at maxPatchChars. */
  patch: string;
  patchTruncated: boolean;
}

/** One commit with its message and changes. */
export async function commitDetails(git: Git, rev: string, maxPatchChars = 60_000): Promise<CommitDetails> {
  const sha = await git.revParse(rev);
  const message = (await git.run(["log", "-1", "--format=%B", sha])).trim();
  const patch = await git.run(["show", "-M", "--format=", "--patch", sha]);
  return {
    ...(await readCommit(git, sha)),
    message,
    files: await commitFiles(git, sha),
    patch: patch.slice(0, maxPatchChars),
    patchTruncated: patch.length > maxPatchChars,
  };
}

async function emptyTree(git: Git): Promise<string> {
  return (await git.run(["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim();
}
