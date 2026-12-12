import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileAtRevision } from "@codestudy/core";
import { getRepo, listRepos, type Repo } from "../../repo.js";
import type { CodeSelection } from "../explain/prompts.js";
import type { CodeFinder } from "./sim/build.js";
import { movedBy } from "./snapshot.js";

/** Looks code up in the repository: the working tree (submodules included), or the commit a review shows. */
export function codeFinder(repo: Repo, revision = "HEAD"): CodeFinder {
  const tree = revision === "HEAD";
  return {
    async grep(pattern, extensions) {
      // Only source files: searching a game's text assets takes half a minute.
      const files = extensions.map((e) => `:(icase)*.${e}`);
      const args = ["grep", "-lIE", ...(tree ? ["--recurse-submodules"] : []), "-e", pattern, ...(tree ? [] : [revision]), "--", ...files];
      const out = await repo.git.run(args, { allowFailure: true });
      const lines = (out ?? "").split("\n").filter(Boolean);
      return tree ? lines : lines.map((l) => l.slice(revision.length + 1));
    },
    async read(path) {
      if (!tree) return (await fileAtRevision(repo.git, revision, path)) ?? undefined;
      return readFile(join(repo.root, path), "utf8").catch(() => undefined);
    },
  };
}

/** The repository whose working tree has `code`: the active one, else another of the workspace, as the side bar may have
 * been switched to a submodule since. */
export async function repoHolding(code: Pick<CodeSelection, "path" | "startLine" | "code">): Promise<Repo | undefined> {
  const active = await getRepo();
  for (const repo of new Set([active, ...(await listRepos())])) {
    if (!repo) continue;
    const text = await codeFinder(repo).read(code.path);
    if (text !== undefined && movedBy(text, code.startLine, code.code) !== undefined) return repo;
  }
  return undefined;
}
