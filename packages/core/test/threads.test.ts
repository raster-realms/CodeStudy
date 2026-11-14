import { describe, expect, it } from "vitest";
import {
  addReply,
  addThread,
  makeComment,
  pendingSuggestions,
  setCommentStatus,
  setResolved,
  visibleThreads,
  type Review,
} from "../src/index.js";

function emptyReview(): Review {
  return {
    schema: 1,
    id: "cr-test",
    title: "t",
    author: "a",
    createdAt: "",
    updatedAt: "",
    state: "open",
    target: { kind: "commit", commit: "abc" },
    base: null,
    revisions: [],
    files: [],
    threads: [],
    readBy: {},
  };
}

const file = "line one\nline two\nline three\n";

describe("threads", () => {
  it("human comments are active, AI comments are suggestions", () => {
    expect(makeComment("Vlad", "human", "hi").status).toBe("active");
    expect(makeComment("Claude", "ai", "hi").status).toBe("suggested");
  });

  it("adds a thread with a hashed anchor and rejects bad ranges", () => {
    const r = emptyReview();
    const t = addThread(r, { path: "a.ts", revision: "abc", fileContent: file, startLine: 2, comment: makeComment("V", "human", "x") });
    expect(t.anchor).toMatchObject({ startLine: 2, endLine: 2 });
    expect(t.anchor.contextHash).toHaveLength(16);
    expect(() =>
      addThread(r, { path: "a.ts", revision: "abc", fileContent: file, startLine: 9, comment: makeComment("V", "human", "x") }),
    ).toThrow(RangeError);
  });

  it("a reply reopens a resolved thread", () => {
    const r = emptyReview();
    const t = addThread(r, { path: "a.ts", revision: "abc", fileContent: file, startLine: 1, comment: makeComment("V", "human", "x") });
    setResolved(r, t.id, true);
    addReply(r, t.id, makeComment("B", "human", "y"));
    expect(t.resolved).toBe(false);
    expect(t.comments).toHaveLength(2);
  });

  it("dismissing the only AI comment hides the thread; accepting keeps it", () => {
    const r = emptyReview();
    const a = addThread(r, { path: "a.ts", revision: "abc", fileContent: file, startLine: 1, comment: makeComment("Claude", "ai", "1") });
    const b = addThread(r, { path: "a.ts", revision: "abc", fileContent: file, startLine: 2, comment: makeComment("Claude", "ai", "2") });
    expect(pendingSuggestions(r)).toBe(2);
    setCommentStatus(r, a.id, a.comments[0].id, "dismissed");
    setCommentStatus(r, b.id, b.comments[0].id, "active");
    expect(visibleThreads(r).map((t) => t.id)).toEqual([b.id]);
    expect(pendingSuggestions(r)).toBe(0);
  });
});
