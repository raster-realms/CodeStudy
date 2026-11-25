import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Git, ReviewStore, blame, diffFile, fileAtRevision, reviewsByCommit } from "../src/index.js";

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
describe("ReviewStore", { timeout: 30000 }, () => {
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

describe("blame", () => {
  it("attributes each line and links commits to reviews", async () => {
    const lines = await blame(git, shas[1], "car.ts");
    expect(lines).toHaveLength(3);
    expect(lines[0].author).toBe("Alice");
    expect(lines[1].author).toBe("Bob");
    expect(lines[1].summary).toBe("faster car");
    expect(lines[1].content).toBe("  return 2;");

    const store = new ReviewStore(git);
    const map = reviewsByCommit(await store.loadAll());
    expect(map.get(shas[1])?.length).toBeGreaterThanOrEqual(2);
  });
});
