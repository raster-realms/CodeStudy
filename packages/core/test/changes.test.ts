import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Git, LineMap, applyChanges, fileChanges, resetChangesReviewed, reviewedChangeIds, setChangesReviewed, type Review } from "../src/index.js";

let dir: string;
let git: Git;
const revs: string[] = [];

const OLD = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n") + "\n";
// b changed, d+e removed, X Y inserted after g, a new first line.
const NEW = ["top", "a", "B", "c", "f", "g", "X", "Y", "h"].join("\n") + "\n";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "codestudy-changes-"));
  git = new Git(dir);
  await git.run(["init", "-q"]);
  for (const [i, text] of [OLD, NEW, OLD.replace(/\n/g, "\r\n"), NEW.replace(/\n/g, "\r\n")].entries()) {
    writeFileSync(join(dir, "f.txt"), text);
    await git.run(["-c", "core.autocrlf=false", "add", "-A"]);
    await git.run(["-c", "user.name=T", "-c", "user.email=t@t", "-c", "core.autocrlf=false", "commit", "-qm", `v${i}`]);
    revs.push((await git.run(["rev-parse", "HEAD"])).trim());
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("changes", { timeout: 30000 }, () => {
  it("splits a file's diff into changes; applying all of them gives the new text, any subset stays consistent", async () => {
    const changes = await fileChanges(git, revs[0], "f.txt", revs[1], "f.txt");
    expect(changes.map((c) => [c.oldLines, c.newLines])).toEqual([
      [[], ["top"]],
      [["b"], ["B"]],
      [["d", "e"], []],
      [[], ["X", "Y"]],
    ]);
    expect(applyChanges(OLD, changes)).toBe(NEW);
    expect(applyChanges(OLD, [])).toBe(OLD);
    // Each change alone, and every pair, leaves exactly the other changes as differences.
    for (let mask = 0; mask < 16; mask++) {
      const picked = changes.filter((_, i) => mask & (1 << i));
      const partial = applyChanges(OLD, picked);
      writeFileSync(join(dir, "p.txt"), partial);
      const blob = (await git.run(["hash-object", "-w", "p.txt"])).trim();
      const rest = await git.run(["diff", "-U0", blob, `${revs[1]}:f.txt`]);
      const left = (rest.match(/^@@/gm) ?? []).length;
      expect(left, `mask ${mask}`).toBe(changes.length - picked.length);
    }
    expect(new Set(changes.map((c) => c.id)).size).toBe(4);
  });

  it("keeps CRLF line endings byte for byte", async () => {
    const changes = await fileChanges(git, revs[2], "f.txt", revs[3], "f.txt");
    expect(applyChanges(OLD.replace(/\n/g, "\r\n"), changes)).toBe(NEW.replace(/\n/g, "\r\n"));
  });

  it("maps line numbers between the old text and the text with changes applied", async () => {
    const changes = await fileChanges(git, revs[0], "f.txt", revs[1], "f.txt");
    const map = new LineMap([changes[0], changes[2]]); // "top" inserted at the top; d,e removed
    const applied = applyChanges(OLD, [changes[0], changes[2]]).split("\n");
    const old = OLD.split("\n");
    for (const line of [1, 2, 3, 6, 7, 8]) {
      expect(applied[map.toApplied(line) - 1], `old ${line}`).toBe(old[line - 1]);
      expect(map.toOld(map.toApplied(line))).toBe(line);
    }
    expect(map.toApplied(4)).toBe(5); // removed "d" → where "f" now is
    expect(map.toOld(1)).toBe(1); // inserted "top"
  });

  it("stores marks per person and per file, and resets them", () => {
    const review = { readBy: {} } as Review;
    setChangesReviewed(review, "ann", "a.ts", ["x", "y"], true);
    setChangesReviewed(review, "bob", "a.ts", ["x"], true);
    setChangesReviewed(review, "ann", "a.ts", ["y"], false);
    expect([...reviewedChangeIds(review, "ann", "a.ts")]).toEqual(["x"]);
    resetChangesReviewed(review, "ann", ["a.ts"]);
    expect(reviewedChangeIds(review, "ann", "a.ts").size).toBe(0);
    expect(review.reviewedChanges).toEqual({ bob: { "a.ts": ["x"] } });
    resetChangesReviewed(review, "bob", ["a.ts"]);
    expect(review.reviewedChanges).toBeUndefined();
  });
});
