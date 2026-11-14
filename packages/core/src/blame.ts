import { Git } from "./git.js";
import type { Review } from "./types.js";

export interface BlameLine {
  /** 1-based line number in the blamed revision. */
  line: number;
  commit: string;
  author: string;
  /** ISO 8601 author time. */
  authorTime: string;
  summary: string;
  /** Path and line where the line originally came from (follows moves and copies). */
  origPath: string;
  origLine: number;
  content: string;
}

interface CommitInfo {
  author: string;
  authorTime: string;
  summary: string;
  filename: string;
}

/** Parse `git blame --porcelain` output. */
export function parseBlamePorcelain(out: string): BlameLine[] {
  const lines = out.split("\n");
  const commits = new Map<string, CommitInfo>();
  const result: BlameLine[] = [];
  let i = 0;
  while (i < lines.length) {
    const header = lines[i];
    if (!header) {
      i++;
      continue;
    }
    const [commit, origLineStr, finalLineStr] = header.split(" ");
    i++;
    const info: CommitInfo = commits.get(commit) ?? { author: "", authorTime: "", summary: "", filename: "" };
    while (i < lines.length && !lines[i].startsWith("\t")) {
      const l = lines[i];
      const sp = l.indexOf(" ");
      const key = sp < 0 ? l : l.slice(0, sp);
      const val = sp < 0 ? "" : l.slice(sp + 1);
      if (key === "author") info.author = val;
      else if (key === "author-time") info.authorTime = new Date(Number(val) * 1000).toISOString();
      else if (key === "summary") info.summary = val;
      else if (key === "filename") info.filename = val;
      i++;
    }
    commits.set(commit, info);
    const content = (lines[i] ?? "").slice(1);
    i++;
    result.push({
      line: Number(finalLineStr),
      commit,
      author: info.author,
      authorTime: info.authorTime,
      summary: info.summary,
      origPath: info.filename,
      origLine: Number(origLineStr),
      content,
    });
  }
  return result;
}

/**
 * Blame a file at a revision. -M and -C follow code that moved within or between files,
 * so a refactor doesn't hide who actually wrote the line.
 */
export async function blame(
  git: Git,
  revision: string,
  path: string,
  range?: { start: number; end: number },
): Promise<BlameLine[]> {
  const args = ["blame", "--porcelain", "-M", "-C"];
  if (range) args.push("-L", `${range.start},${range.end}`);
  args.push(revision, "--", path);
  return parseBlamePorcelain(await git.run(args));
}

/** Review-aware blame: for each commit, which reviews covered it. */
export function reviewsByCommit(reviews: Review[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const r of reviews) {
    for (const rev of r.revisions) {
      const ids = map.get(rev.sha) ?? [];
      ids.push(r.id);
      map.set(rev.sha, ids);
    }
  }
  return map;
}
