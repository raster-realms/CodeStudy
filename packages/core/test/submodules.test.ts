import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Git, ReviewStore, coversSubmodules, fileAtRevision, revisionFiles } from "../src/index.js";

let root: string;
const id = ["-c", "user.name=T", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", "-c", "core.autocrlf=false"];

async function repo(dir: string, files: Record<string, string>) {
  const git = new Git(dir);
  await git.run(["init", "-q"]);
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  await git.run([...id, "add", "-A"]);
  await git.run([...id, "commit", "-qm", "init"]);
  return git;
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "codestudy-subs-"));
  for (const d of ["inner", "lib", "main"]) (await import("node:fs")).mkdirSync(join(root, d));
  await repo(join(root, "inner"), { "deep.ts": "deep 1\n" });
  const lib = await repo(join(root, "lib"), { "lib.ts": "lib 1\n", "old.ts": "gone soon\n" });
  await lib.run([...id, "submodule", "add", "-q", "../inner", "inner"]);
  await lib.run([...id, "commit", "-qm", "add inner"]);
  const main = await repo(join(root, "main"), { "main.ts": "main 1\n" });
  await main.run([...id, "submodule", "add", "-q", "../lib", "libs/my lib"]);
  await main.run([...id, "submodule", "update", "--init", "--recursive", "-q"]);
  await main.run([...id, "commit", "-qm", "add lib"]);
}, 120000); // three repositories and two submodule clones: slow on Windows
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("uncommitted changes with submodules", { timeout: 120000 }, () => {
  it("puts the repository's and every submodule's changes in one review, under their folders", async () => {
    const m = join(root, "main");
    const libDir = join(m, "libs/my lib");
    const innerDir = join(libDir, "inner");
    writeFileSync(join(m, "main.ts"), "main 2\n");
    writeFileSync(join(libDir, "lib.ts"), "lib 2\n");
    unlinkSync(join(libDir, "old.ts"));
    writeFileSync(join(libDir, "new.bin"), Buffer.from([0, 255, 1, 254, 13, 10, 0]));
    writeFileSync(join(innerDir, "deep.ts"), "deep 2\n");

    const main = new Git(m);
    const lib = new Git(libDir);
    const inner = new Git(innerDir);
    const before = await Promise.all([main, lib, inner].map(async (g) => [await g.run(["rev-parse", "HEAD"]), await g.run(["status", "--porcelain"])].join()));

    const store = new ReviewStore(main);
    const review = await store.createFromWorkingTree({
      title: "all",
      author: "T",
      submodules: [
        { path: "libs/my lib", git: lib },
        { path: "libs/my lib/inner", git: inner },
      ],
    });
    expect(review.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual([
      "A libs/my lib/new.bin",
      "D libs/my lib/old.ts",
      "M libs/my lib/inner/deep.ts",
      "M libs/my lib/lib.ts",
      "M main.ts",
    ]);
    const snap = review.revisions[0].sha;
    expect(await fileAtRevision(main, snap, "libs/my lib/inner/deep.ts")).toBe("deep 2\n");
    expect(await fileAtRevision(main, review.base!, "libs/my lib/lib.ts")).toBe("lib 1\n");
    // Binary content copied byte for byte.
    const blob = (await main.run(["rev-parse", `${snap}:libs/my lib/new.bin`])).trim();
    expect(blob).toBe((await lib.run(["hash-object", "new.bin"])).trim());
    // Nothing moved in any of the three repositories.
    const after = await Promise.all([main, lib, inner].map(async (g) => [await g.run(["rev-parse", "HEAD"]), await g.run(["status", "--porcelain"])].join()));
    expect(after).toEqual(before);
    expect(readFileSync(join(libDir, "lib.ts"), "utf8")).toBe("lib 2\n");
  });

  it("adds a revision, with submodule files that hadn't changed before", async () => {
    const m = join(root, "main");
    const libDir = join(m, "libs/my lib");
    const [main, lib, inner] = [new Git(m), new Git(libDir), new Git(join(libDir, "inner"))];
    const submodules = [
      { path: "libs/my lib", git: lib },
      { path: "libs/my lib/inner", git: inner },
    ];
    // Only the top repository's file and lib.ts differ in the first revision.
    for (const g of [lib, inner]) await g.run(["reset", "-q", "--hard"]), await g.run(["clean", "-qfd"]);
    writeFileSync(join(libDir, "lib.ts"), "lib 2\n");
    const store = new ReviewStore(main);
    const first = await store.createFromWorkingTree({ title: "all", author: "T", submodules });
    expect(await coversSubmodules(main, first)).toBe(true);
    expect(await store.addRevision(first.id, submodules)).toBeNull();

    writeFileSync(join(libDir, "inner", "deep.ts"), "deep 2\n");
    writeFileSync(join(libDir, "lib.ts"), "lib 1\n"); // taken back
    const second = (await store.addRevision(first.id, submodules))!;
    expect(second.files.map((f) => `${f.status} ${f.path}`)).toEqual(["M libs/my lib/inner/deep.ts", "M main.ts"]);
    expect((await revisionFiles(main, second.revisions[1])).map((f) => `${f.status} ${f.path}`)).toEqual(["M libs/my lib/inner/deep.ts", "M libs/my lib/lib.ts"]);
    expect((await revisionFiles(main, second.revisions[0])).map((f) => `${f.status} ${f.path}`)).toEqual(["M libs/my lib/lib.ts", "M main.ts"]);
    expect(await fileAtRevision(main, second.base!, "libs/my lib/inner/deep.ts")).toBe("deep 1\n");
    expect(await coversSubmodules(main, second)).toBe(true);
    const ref = `refs/codestudy/reviews/${first.id}`;
    for (const sha of [second.base!, second.revisions[1].sha]) expect(await main.run(["merge-base", "--is-ancestor", sha, ref], { allowFailure: true })).not.toBeNull();
  });
});
