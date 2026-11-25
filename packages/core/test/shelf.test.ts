import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Git, ReviewStore, isFileReviewed, isTracked, reviewedCount, setFilesReviewed, setTracked, setTrashed, shelfOf } from "../src/index.js";

let dir: string;
let store: ReviewStore;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "codestudy-shelf-"));
  const git = new Git(dir);
  await git.run(["init", "-q", "-b", "main"]);
  await git.run(["config", "user.name", "Tester"]);
  await git.run(["config", "user.email", "t@example.com"]);
  writeFileSync(join(dir, "a.txt"), "a\n");
  await git.run(["add", "."]);
  await git.run(["commit", "-q", "-m", "a"]);
  store = new ReviewStore(git);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Each save is several git processes; on Windows a handful of them can exceed vitest's 5 s default.
describe("tracking and trash", { timeout: 30000 }, () => {
  it("tracks per person, and trash wins over tracking", async () => {
    const r = await store.create({ title: "R", author: "Tester", target: { kind: "commit", commit: "HEAD" } });
    expect(shelfOf(r, "Ann")).toBe("active");

    await store.update(r.id, (x) => setTracked(x, "Ann", true));
    await store.update(r.id, (x) => setTracked(x, "Ann", true)); // twice is still once
    let saved = (await store.load(r.id))!;
    expect(saved.trackedBy).toEqual(["Ann"]);
    expect(shelfOf(saved, "Ann")).toBe("tracked");
    expect(shelfOf(saved, "Ben")).toBe("active");

    await store.update(r.id, (x) => setTrashed(x, true, new Date("2026-01-02T00:00:00Z")));
    saved = (await store.load(r.id))!;
    expect(shelfOf(saved, "Ann")).toBe("trash");
    expect(saved.trashedAt).toBe("2026-01-02T00:00:00.000Z");

    await store.update(r.id, (x) => {
      setTrashed(x, false);
      setTracked(x, "Ann", false);
    });
    saved = (await store.load(r.id))!;
    expect(saved.trashed).toBeUndefined();
    expect(saved.trackedBy).toBeUndefined();
    expect(isTracked(saved, "Ann")).toBe(false);
    expect(shelfOf(saved, "Ann")).toBe("active");
  });

  it("deletes a review for good", async () => {
    const r = await store.create({ title: "Gone", author: "Tester", target: { kind: "commit", commit: "HEAD" } });
    expect(await store.list()).toContain(r.id);
    await store.delete(r.id);
    expect(await store.list()).not.toContain(r.id);
    expect(await store.load(r.id)).toBeNull();
    await expect(store.delete(r.id)).rejects.toThrow(/not found/);
  });

  it("marks files as reviewed per person", async () => {
    const r = await store.create({ title: "Files", author: "Tester", target: { kind: "commit", commit: "HEAD" } });
    await store.update(r.id, (x) => setFilesReviewed(x, "Ann", ["a.txt", "a.txt"], true));
    let saved = (await store.load(r.id))!;
    expect(isFileReviewed(saved, "Ann", "a.txt")).toBe(true);
    expect(isFileReviewed(saved, "Ben", "a.txt")).toBe(false);
    expect(saved.readBy).toEqual({ Ann: ["a.txt"] });
    expect(reviewedCount(saved, "Ann")).toBe(1);
    await store.update(r.id, (x) => setFilesReviewed(x, "Ann", ["a.txt"], false));
    saved = (await store.load(r.id))!;
    expect(saved.readBy).toEqual({});
    expect(reviewedCount(saved, "Ann")).toBe(0);
  });
});
