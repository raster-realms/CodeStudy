import { Git } from "./git.js";
import type { FileStatus, Revision, ReviewFile, ReviewTarget } from "./types.js";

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

export interface ResolvedTarget {
  base: string | null;
  revisions: Revision[];
  files: ReviewFile[];
}

/** Turn a review target into concrete commits and changed files. */
export async function resolveTarget(git: Git, target: ReviewTarget): Promise<ResolvedTarget> {
  switch (target.kind) {
    case "commit": {
      const sha = await git.revParse(target.commit);
      const revisions = parseLog(await git.run(["log", "-1", LOG_FORMAT, sha]));
      const base = revisions[0].parents[0] ?? null;
      const files = parseNameStatus(
        await git.run(["diff-tree", "--no-commit-id", "-r", "-M", "--name-status", "--root", sha]),
      );
      return { base, revisions, files };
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

/** One commit with its message and changes, for "why is this line like this?". */
export async function commitDetails(git: Git, rev: string, maxPatchChars = 60_000): Promise<CommitDetails> {
  const sha = await git.revParse(rev);
  const [info] = parseLog(await git.run(["log", "-1", LOG_FORMAT, sha]));
  const message = (await git.run(["log", "-1", "--format=%B", sha])).trim();
  const files = parseNameStatus(
    await git.run(["diff-tree", "--no-commit-id", "-r", "-M", "--name-status", "--root", sha]),
  );
  const fullPatch = await git.run(["show", "-M", "--format=", "--patch", sha]);
  const patchTruncated = fullPatch.length > maxPatchChars;
  return {
    ...info,
    message,
    files,
    patch: patchTruncated ? fullPatch.slice(0, maxPatchChars) : fullPatch,
    patchTruncated,
  };
}

async function emptyTree(git: Git): Promise<string> {
  return (await git.run(["hash-object", "-t", "tree", "--stdin"], { input: "" })).trim();
}
