import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Git, ReviewStore, addThread, anchorIn, diffFile, fileAtRevision, makeComment, reviewFileChanges, revisionFiles, setChangesReviewed, setFilesReviewed } from "../src/index.js";

let dir: string;
let git: Git;
const shas: string[] = [];

async function commit(file: string, content: string, msg: string, author = "Alice") {
  writeFileSync(join(dir, file), content);
  await git.run(["add", file]);
  await git.run(["-c", `user.name=${author}`, "-c", "user.email=a@example.com", "commit", "-q", "-m", msg]);
  shas.push((await git.run(["rev-parse", "HEAD"])).trim());
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "codestudy-test-"));
  git = new Git(dir);
  await git.run(["init", "-q", "-b", "main"]);
  await git.run(["config", "user.name", "Tester"]);
  await git.run(["config", "user.email", "t@example.com"]);
  await commit("car.ts", "export function speed() {\n  return 1;\n}\n", "add car");
  await git.run(["checkout", "-q", "-b", "feature"]);
  await commit("car.ts", "export function speed() {\n  return 2;\n}\n", "faster car", "Bob");
  await commit("track.ts", "export const laps = 3;\n", "add track", "Bob");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Several git processes per test (clones, pushes, fetches); on Windows that can pass vitest's 5 s default.
describe("ReviewStore", { timeout: 90000 }, () => {
  it("creates a review from a branch range and reads it back from git refs", async () => {
    const store = new ReviewStore(git);
    const review = await store.create({
      title: "Feature work",
      author: "Tester",
      target: { kind: "range", base: "main", head: "feature" },
    });
    expect(review.base).toBe(shas[0]);
    expect(review.revisions.map((r) => r.subject)).toEqual(["faster car", "add track"]);
    expect(review.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["A track.ts", "M car.ts"]);

    expect(await store.list()).toContain(review.id);
    const loaded = await store.load(review.id);
    expect(loaded?.title).toBe("Feature work");
  });

  it("syncs reviews between clones with push and fetch", async () => {
    const store = new ReviewStore(git);
    const review = await store.create({ title: "Sync me", author: "T", target: { kind: "commit", commit: shas[2] } });

    const remoteDir = mkdtempSync(join(tmpdir(), "codestudy-remote-"));
    const cloneDir = mkdtempSync(join(tmpdir(), "codestudy-clone-"));
    try {
      await new Git(remoteDir).run(["init", "-q", "--bare"]);
      await git.run(["remote", "add", "origin", remoteDir]);
      await git.run(["push", "-q", "origin", "main", "feature"]);
      await store.push("origin");

      await new Git(cloneDir).run(["clone", "-q", remoteDir, "."]);
      const other = new ReviewStore(new Git(cloneDir));
      expect(await other.list()).toEqual([]); // review refs are not fetched by a plain clone
      await other.fetch("origin");
      expect((await other.load(review.id))?.title).toBe("Sync me");
    } finally {
      await git.run(["remote", "remove", "origin"]);
      rmSync(remoteDir, { recursive: true, force: true });
      rmSync(cloneDir, { recursive: true, force: true });
    }
  });

  it("merges a review two people changed at once, keeping everyone's work", async () => {
    const store = new ReviewStore(git);
    const review = await store.create({ title: "Shared", author: "T", target: { kind: "range", base: "main", head: "feature" } });
    await store.update(review.id, (r) => {
      setFilesReviewed(r, "cat", ["car.ts"], true);
      setChangesReviewed(r, "cat", "car.ts", ["h1"], true);
    });
    const remoteDir = mkdtempSync(join(tmpdir(), "codestudy-remote-"));
    const cloneDir = mkdtempSync(join(tmpdir(), "codestudy-clone-"));
    try {
      await new Git(remoteDir).run(["init", "-q", "--bare"]);
      await git.run(["remote", "add", "origin", remoteDir]);
      await git.run(["push", "-q", "origin", "main", "feature"]);
      await store.sync("origin");
      await new Git(cloneDir).run(["clone", "-q", remoteDir, "."]);
      const bobs = new ReviewStore(new Git(cloneDir));
      expect((await bobs.fetch("origin")).added).toContain(review.id);

      // Both change the review without seeing each other's changes.
      const file = "car.ts";
      await store.update(review.id, (r) => {
        setFilesReviewed(r, "ann", [file], true);
        setChangesReviewed(r, "ann", file, ["h1", "h2"], true);
        setChangesReviewed(r, "cat", file, ["h1"], false); // cat's mark removed here
        r.threads.push({ id: "t-ann", anchor: { path: file, revision: "x", startLine: 1, endLine: 1, contextHash: "" }, severity: "note", resolved: false, comments: [] });
      });
      await bobs.update(review.id, (r) => {
        setFilesReviewed(r, "bob", [file, "track.ts"], true);
        setChangesReviewed(r, "bob", file, ["h2"], true);
        r.title = "Shared (renamed by bob)";
        r.threads.push({ id: "t-bob", anchor: { path: file, revision: "x", startLine: 2, endLine: 2, contextHash: "" }, severity: "question", resolved: false, comments: [] });
      });
      await bobs.sync("origin");
      await expect(store.push("origin")).rejects.toThrow(/sync again/); // the remote moved on: no overwrite
      expect((await store.sync("origin")).merged).toEqual([review.id]);
      expect((await bobs.fetch("origin")).updated).toEqual([review.id]);

      for (const s of [store, bobs]) {
        const r = (await s.load(review.id))!;
        expect(r.title).toBe("Shared (renamed by bob)");
        expect(r.readBy).toEqual({ ann: [file], bob: [file, "track.ts"], cat: [file] });
        expect(r.reviewedChanges).toEqual({ ann: { [file]: ["h1", "h2"] }, bob: { [file]: ["h2"] } });
        expect(r.threads.map((t) => t.id).sort()).toEqual(["t-ann", "t-bob"]);
      }
    } finally {
      await git.run(["remote", "remove", "origin"]);
      rmSync(remoteDir, { recursive: true, force: true });
      rmSync(cloneDir, { recursive: true, force: true });
    }
  });

  it("updates keep a commit history per review", async () => {
    const store = new ReviewStore(git);
    const review = await store.create({ title: "One commit", author: "T", target: { kind: "commit", commit: shas[1] } });
    expect(review.base).toBe(shas[0]);

    await store.update(review.id, (r) => {
      r.state = "open";
      r.threads.push({
        id: "t1",
        anchor: { path: "car.ts", revision: shas[1], startLine: 2, endLine: 2, contextHash: "x" },
        severity: "question",
        resolved: false,
        comments: [
          { id: "c1", author: "Claude", authorKind: "ai", body: "Why 2?", createdAt: "now", status: "suggested" },
        ],
      });
    });
    const loaded = await store.load(review.id);
    expect(loaded?.state).toBe("open");
    expect(loaded?.threads[0].comments[0].authorKind).toBe("ai");

    const log = await git.run(["log", "--format=%s", `refs/codestudy/reviews/${review.id}`]);
    expect(log.trim().split("\n")).toHaveLength(2);
  });

  it("creates a file-history review", async () => {
    const store = new ReviewStore(git);
    const review = await store.create({ title: "car history", author: "T", target: { kind: "fileHistory", path: "car.ts" } });
    expect(review.revisions.map((r) => r.subject)).toEqual(["add car", "faster car"]);
    expect(review.base).toBeNull();
  });
});

describe("history", () => {
  it("reads files at revisions and diffs them", async () => {
    expect(await fileAtRevision(git, shas[0], "track.ts")).toBeNull();
    expect(await fileAtRevision(git, shas[2], "track.ts")).toContain("laps");
    const diff = await diffFile(git, shas[0], shas[1], "car.ts");
    expect(diff).toContain("-  return 1;");
    expect(diff).toContain("+  return 2;");
    const fromEmpty = await diffFile(git, null, shas[0], "car.ts");
    expect(fromEmpty).toContain("+export function speed()");
  });
});

describe("uncommitted changes", { timeout: 30000 }, () => {
  it("snapshots staged, unstaged and untracked changes without touching HEAD, the index or the files", async () => {
    const store = new ReviewStore(git);
    const head = (await git.run(["rev-parse", "HEAD"])).trim();
    await expect(store.createFromWorkingTree({ title: "nothing", author: "T" })).rejects.toThrow(/no uncommitted/);

    writeFileSync(join(dir, "car.ts"), "export function speed() {\n  return 3;\n}\n"); // unstaged
    writeFileSync(join(dir, "fuel.ts"), "export const fuel = 1;\n"); // staged new file
    await git.run(["add", "fuel.ts"]);
    writeFileSync(join(dir, "notes.ts"), "// todo\n"); // untracked
    writeFileSync(join(dir, ".gitignore"), "ignored.log\n");
    writeFileSync(join(dir, "ignored.log"), "noise\n");
    const statusBefore = await git.run(["status", "--porcelain"]);

    const review = await store.createFromWorkingTree({ title: "wip", author: "T" });
    expect(review.target.kind).toBe("worktree");
    expect(review.base).toBe(head);
    expect(review.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["A .gitignore", "A fuel.ts", "A notes.ts", "M car.ts"]);
    const snap = review.revisions[0].sha;
    expect(await fileAtRevision(git, snap, "car.ts")).toContain("return 3");

    // Nothing moved: same HEAD, same staged/unstaged/untracked state.
    expect((await git.run(["rev-parse", "HEAD"])).trim()).toBe(head);
    expect(await git.run(["status", "--porcelain"])).toBe(statusBefore);
    // The snapshot is reachable from the review's ref, so gc keeps it and push takes it along.
    expect(await git.run(["merge-base", "--is-ancestor", snap, `refs/codestudy/reviews/${review.id}`], { allowFailure: true })).not.toBeNull();

    await git.run(["reset", "-q", "--hard"]);
    await git.run(["clean", "-qfdx"]);
  });

  it("takes the changes made since as the next revision, keeping marks and comments that still fit", async () => {
    const store = new ReviewStore(git);
    const write = (f: string, text: string) => writeFileSync(join(dir, f), text);
    write("a.ts", "one\ntwo\nthree\nfour\nfive\n");
    write("b.ts", "b\n");
    const { id } = await store.createFromWorkingTree({ title: "wip", author: "T" });
    expect(await store.addRevision(id)).toBeNull();

    const first = await store.update(id, (r) => {
      setFilesReviewed(r, "T", ["a.ts", "b.ts"], true);
      addThread(r, { path: "a.ts", revision: r.revisions[0].sha, fileContent: "one\ntwo\nthree\nfour\nfive\n", startLine: 4, endLine: 4, comment: makeComment("T", "human", "why four?") });
    });
    write("a.ts", "zero\none\ntwo\nthree\nfour\nfive\n");
    write("c.ts", "c\n");
    const second = (await store.addRevision(id))!;
    const [one, two] = second.revisions;
    // Everything so far, and each revision on its own.
    expect(second.files.map((f) => `${f.status} ${f.path}`)).toEqual(["A a.ts", "A b.ts", "A c.ts"]);
    expect(await revisionFiles(git, one)).toEqual(first.files);
    expect((await revisionFiles(git, two)).map((f) => `${f.status} ${f.path}`)).toEqual(["M a.ts", "A c.ts"]);
    expect(two.parents).toEqual([one.sha]);
    // a.ts changed again, so it's to be reviewed again; b.ts didn't.
    expect(second.readBy).toEqual({ T: ["b.ts"] });
    // The comment moved down with its line.
    expect(await anchorIn(git, second, second.threads[0].anchor, two.sha)).toEqual({ startLine: 5, endLine: 5 });
    expect(await anchorIn(git, second, { ...second.threads[0].anchor, revision: two.sha }, one.sha)).toBeNull();
    expect(await git.run(["merge-base", "--is-ancestor", two.sha, `refs/codestudy/reviews/${id}`], { allowFailure: true })).not.toBeNull();

    // Committing everything isn't a new change.
    await git.run(["add", "-A"]);
    await git.run(["commit", "-qm", "wip"]);
    expect(await store.addRevision(id)).toBeNull();
    await git.run(["reset", "-q", "--hard", "HEAD~1"]);
  });

  it("keeps the reviewed changes of a file that are still the same", async () => {
    const store = new ReviewStore(git);
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const write = (edit: Record<number, string>) => writeFileSync(join(dir, "long.ts"), lines.map((l, i) => edit[i + 1] ?? l).join("\n") + "\n");
    write({});
    await git.run(["add", "-A"]);
    await git.run(["commit", "-qm", "long"]);
    write({ 3: "three", 10: "ten" });
    const { id } = await store.createFromWorkingTree({ title: "wip", author: "T" });
    await store.update(id, (r) => setFilesReviewed(r, "T", ["long.ts"], true));
    write({ 3: "three", 10: "TEN", 17: "seventeen" });
    const r = (await store.addRevision(id))!;
    const changes = await reviewFileChanges(git, r, r.files[0]);
    expect(changes).toHaveLength(3);
    expect(r.readBy).toEqual({});
    expect(r.reviewedChanges).toEqual({ T: { "long.ts": [changes[0].id] } });
    await git.run(["reset", "-q", "--hard", "HEAD~1"]);
  });
});
