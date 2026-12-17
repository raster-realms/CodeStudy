import { describe, expect, it } from "vitest";
import { combineChanges, editAnchor, editDiff, locateEdit, makeEditSuggestion, replaceTexts, pendingEdits, pendingSuggestions, type Review } from "../src/index.js";

describe("edit suggestions", () => {
  const lines = ["a", "b", "c", "d"];

  it("finds the edit's lines where they were, or once elsewhere, else gives up", () => {
    expect(locateEdit(lines, { startLine: 2, oldLines: ["b", "c"], newLines: ["X"] })).toBe(1);
    expect(locateEdit(["new", ...lines], { startLine: 2, oldLines: ["b", "c"], newLines: ["X"] })).toBe(2);
    expect(locateEdit(["b", "c", "b", "c"], { startLine: 9, oldLines: ["b", "c"], newLines: [] })).toBeNull();
    expect(locateEdit(lines, { startLine: 2, oldLines: ["gone"], newLines: [] })).toBeNull();
    expect(locateEdit(["a\r", "b\r"], { startLine: 1, oldLines: ["a"], newLines: ["A"] })).toBe(0);
    expect(locateEdit(lines, { startLine: 4, oldLines: [], newLines: ["e"] })).toBe(4); // insert after the last line
  });

  it("is a suggested comment with a diff, counted apart from AI suggestions", () => {
    const c = makeEditSuggestion("ann", { id: "x", oldStart: 2, oldLines: ["b"], newStart: 2, newLines: ["B"] });
    expect(c.status).toBe("suggested");
    expect(c.body).toContain("- b\n+ B");
    expect(editAnchor(c.edit!, 4)).toEqual([2, 2]);
    expect(editAnchor({ startLine: 0, oldLines: [], newLines: ["top"] }, 4)).toEqual([1, 1]);
    const review = { threads: [{ comments: [c] }] } as unknown as Review;
    expect(pendingEdits(review)).toBe(1);
    expect(pendingSuggestions(review)).toBe(0);
  });

  it("makes several changes to a file one edit, with the lines between them kept", () => {
    const file = "a\nb\nc\nd\ne\nf\ng\nh";
    const one = combineChanges(file, [
      { id: "1", oldStart: 2, oldLines: ["b"], newStart: 2, newLines: ["B"] },
      { id: "2", oldStart: 4, oldLines: [], newStart: 5, newLines: ["new"] },
      { id: "3", oldStart: 7, oldLines: ["g"], newStart: 8, newLines: [] },
    ]);
    expect(one).toMatchObject({ oldStart: 2, oldLines: ["b", "c", "d", "e", "f", "g"], newLines: ["B", "c", "d", "new", "e", "f"] });
    const lines = file.split("\n");
    const at = locateEdit(lines, { startLine: one.oldStart, oldLines: one.oldLines, newLines: one.newLines })!;
    lines.splice(at, one.oldLines.length, ...one.newLines);
    expect(lines.join("\n")).toBe("a\nB\nc\nd\nnew\ne\nf\nh");
    // Its diff shows each part, and leaves out what's far from any.
    expect(editDiff({ startLine: 1, oldLines: ["x", "1", "2", "3", "4", "y"], newLines: ["X", "1", "2", "3", "4", "Y"] }).split("\n")).toEqual(["- x", "+ X", "  1", "  …", "  4", "- y", "+ Y"]);
  });

  it("finds each text to replace once, or says why not", () => {
    expect(replaceTexts("a\r\nb\r\nc", [{ oldText: "b\nc", newText: "B" }])).toBe("a\r\nB");
    expect(() => replaceTexts("x x", [{ oldText: "x", newText: "y" }])).toThrow(/2 times/);
    expect(() => replaceTexts("x", [{ oldText: "z", newText: "y" }])).toThrow(/not in the file/);
  });
});

import { changeReviewers, fileReviewers, reviewProgress, setApproved, setChangesReviewed, setFilesReviewed } from "../src/index.js";

describe("several reviewers", () => {
  it("keeps everyone's marks and approvals apart, and lists who did what", () => {
    const c = makeEditSuggestion("ann", { id: "x", oldStart: 1, oldLines: ["a"], newStart: 1, newLines: ["A"] });
    const review = { readBy: {}, files: [{ path: "a.ts", status: "M" }, { path: "b.ts", status: "M" }], threads: [{ id: "t1", comments: [c] }] } as unknown as Review;
    setChangesReviewed(review, "bob", "a.ts", ["h1", "h2"], true);
    setChangesReviewed(review, "ann", "a.ts", ["h1"], true);
    setFilesReviewed(review, "bob", ["a.ts", "b.ts"], true);
    setFilesReviewed(review, "ann", ["a.ts"], true);
    expect(changeReviewers(review, "a.ts", "h1")).toEqual(["ann", "bob"]);
    expect(changeReviewers(review, "a.ts", "h2")).toEqual(["bob"]);
    expect(fileReviewers(review, "b.ts")).toEqual(["bob"]);
    expect(reviewProgress(review)).toEqual([{ user: "ann", files: 1 }, { user: "bob", files: 2 }]);

    setApproved(review, "t1", c.id, "bob", true);
    setApproved(review, "t1", c.id, "cat", true);
    setApproved(review, "t1", c.id, "bob", true); // twice counts once
    expect(c.approvedBy).toEqual(["cat", "bob"]);
    setApproved(review, "t1", c.id, "cat", false);
    expect(c.approvedBy).toEqual(["bob"]);
    expect(pendingEdits(review)).toBe(1); // approved, not yet applied
  });
});
