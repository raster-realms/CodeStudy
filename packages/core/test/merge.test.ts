import { describe, expect, it } from "vitest";
import {
  addConversation,
  addReply,
  findReviewConversation,
  makeComment,
  mergeReviews,
  reviewConversations,
  reviewTopic,
  setArchived,
  shelfOf,
  type Review,
} from "../src/index.js";

const base = (): Review =>
  ({ schema: 1, id: "cr-1", title: "T", author: "a", createdAt: "2026-01-01", updatedAt: "2026-01-01", state: "draft", target: { kind: "commit", commit: "x" }, base: null, revisions: [], files: [], threads: [], readBy: {} }) as Review;

describe("archive", () => {
  it("is per person, below the trash", () => {
    const r = base();
    setArchived(r, "ann", true);
    expect(shelfOf(r, "ann")).toBe("archive");
    expect(shelfOf(r, "bob")).toBe("active");
    r.trashed = true;
    expect(shelfOf(r, "ann")).toBe("trash");
    setArchived(r, "ann", false);
    expect(r.archivedBy).toBeUndefined();
  });
});

describe("review conversations", () => {
  it("are threads without a file, with question, answers and replies", () => {
    const r = base();
    const t = addConversation(r, makeComment("ann", "human", "Is this safe?"));
    addReply(r, t.id, { ...makeComment("Claude", "ai", "Mostly."), status: "active" });
    expect(reviewConversations(r)).toHaveLength(1);
    expect(t.topic).toBeUndefined();
  });

  it("find the latest AI review of a file or of the whole review again", () => {
    const r = base();
    expect(findReviewConversation(r, "a.ts")).toBeUndefined();
    const asked = (body: string, topic?: string) => addConversation(r, makeComment("ann", "human", body), topic);
    const old = asked("Review a.ts"); // saved before threads had a topic
    const all = asked('Review "T"');
    asked("Review b.ts", reviewTopic("b.ts"));
    asked("Review the naming, please");
    expect(findReviewConversation(r, "a.ts")).toBe(old);
    expect(findReviewConversation(r)).toBe(all);
    const again = asked("Review a.ts", reviewTopic("a.ts"));
    expect(findReviewConversation(r, "a.ts")).toBe(again);
    again.comments[0].status = "dismissed";
    expect(findReviewConversation(r, "a.ts")).toBe(old);
  });
});

describe("mergeReviews", () => {
  it("joins both sides' conversations and replies, archive marks and value changes", () => {
    const b = base();
    const t = addConversation(b, makeComment("ann", "human", "Q"));
    const ours = structuredClone(b);
    const theirs = structuredClone(b);
    addReply(ours, t.id, makeComment("ann", "human", "ours"));
    addReply(theirs, t.id, makeComment("bob", "human", "theirs"));
    addConversation(theirs, makeComment("bob", "human", "Another"));
    setArchived(ours, "ann", true);
    theirs.state = "open";
    theirs.updatedAt = "2026-02-01";
    const m = mergeReviews(b, ours, theirs);
    expect(m.state).toBe("open");
    expect(m.archivedBy).toEqual(["ann"]);
    expect(reviewConversations(m)).toHaveLength(2);
    expect(m.threads[0].comments.map((c) => c.body).sort()).toEqual(["Q", "ours", "theirs"]);
  });

  it("keeps a removal made on one side", () => {
    const b = base();
    b.trackedBy = ["ann", "bob"];
    const ours = { ...structuredClone(b), trackedBy: ["bob"] };
    const theirs = { ...structuredClone(b), trackedBy: ["ann", "bob", "cat"] };
    expect(mergeReviews(b, ours, theirs).trackedBy).toEqual(["bob", "cat"]);
  });
});
