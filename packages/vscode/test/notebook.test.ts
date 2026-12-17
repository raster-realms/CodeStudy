import { describe, expect, it } from "vitest";
import { blockMarkdown, parseReply, type TypedBlock } from "../src/ai/notebook/blocks.js";
import { fromComments, fromLegacy, history, newCell, notebookMarkdown, type Cell } from "../src/ai/notebook/cells.js";
import { cellPrompt, defaultProposals, followUpPrompt } from "../src/ai/notebook/prompts.js";
import { resolveRefs } from "../src/ai/notebook/refs.js";
import { chip, renderCell } from "../src/ai/notebook/render.js";

const code = { path: "racing/drift.h", startLine: 87, endLine: 120, code: "void arcadeDrift() {}", where: "in the working tree", scope: "method" as const, name: "arcadeDrift" };
const json = (o: unknown) => "Here it is.\n\n```json\n" + JSON.stringify(o) + "\n```";

describe("a saved review conversation", () => {
  const says = (author: string, authorKind: "human" | "ai", body: string) => ({ id: body, author, authorKind, body, createdAt: "2026-12-12", status: "active" as const });

  it("opens as cells: each question with its answers, and teammates' own messages", () => {
    const cells = fromComments([says("ann", "human", "Review a.ts"), says("Claude", "ai", "## Issues\nNone"), says("bob", "human", "Looks fine to me"), says("ann", "human", "Why 3?"), says("Claude", "ai", "Because.")], "review");
    expect(cells.map((c) => [c.type, c.question, c.status, c.output.map((b) => "text" in b && b.text)])).toEqual([
      ["review", "Review a.ts", "done", ["## Issues\nNone"]],
      ["chat", "Looks fine to me", "done", ["*Written by bob*"]],
      ["chat", "Why 3?", "done", ["Because."]],
    ]);
    // Continued in a new AI conversation: the review itself is sent along, not its first line.
    expect(history(cells)).toContain("## Issues\nNone");
  });

  it("opens a thread the AI started", () => {
    expect(fromComments([says("Claude", "ai", "Off by one")])).toMatchObject([{ question: "Claude's comment", output: [{ type: "text", text: "Off by one" }] }]);
  });

  it("names the review, and the part it's about, with or without pinned code", () => {
    const r = { type: "chat", question: "Why?", reviewId: "cr-1", reviewWhere: ", file `a.ts`", length: "brief" as const };
    expect(cellPrompt(r)).toContain("About CodeStudy review cr-1, file `a.ts` (look");
    expect(cellPrompt({ ...r, pinned: code })).toMatch(/review cr-1[\s\S]*void arcadeDrift/);
  });
});

describe("a cell's reply", () => {
  it("is read into typed blocks, proposals and a focus", () => {
    const r = parseReply(
      json({
        blocks: [
          { type: "answer", text: "The angle is held by a P-controller." },
          { type: "points", items: [{ text: "Target 22°", why: "opens to 45°", ref: "racing/drift.h:196" }, { text: "" }] },
          { type: "formula", latex: "\\omega = k(\\theta_t - \\theta)", symbols: [{ symbol: "k", code: "gain", meaning: "how fast" }] },
          { type: "nonsense", text: "dropped" },
          { type: "findings", items: [{ severity: "critical", text: "Yaw is set directly" }] },
          { type: "question", text: "Arcade or sim?", options: ["Arcade", "Sim", "", "a", "b"] },
        ],
        proposals: { math: ["How is yaw limited?", "", "b", "c", "d", "e"], plot: 7 },
        focus: "racing/drift.h:87-120 method arcadeDrift",
      }),
    );
    expect(r.fallback).toBeUndefined();
    expect(r.blocks.map((b) => b.type)).toEqual(["answer", "points", "formula", "findings", "question"]);
    expect(r.blocks[1]).toMatchObject({ items: [{ text: "Target 22°", why: "opens to 45°", ref: "racing/drift.h:196" }] });
    expect(r.blocks[3]).toMatchObject({ items: [{ severity: "medium" }] }); // unknown severity → medium
    expect(r.blocks[4]).toMatchObject({ options: ["Arcade", "Sim", "a", "b"] });
    expect(r.proposals).toEqual({ math: ["How is yaw limited?", "b", "c", "d"] });
    expect(r.focus).toBe("racing/drift.h:87-120 method arcadeDrift");
  });

  it("can be bare JSON, and says no focus with none", () => {
    const r = parseReply(JSON.stringify({ blocks: [{ type: "answer", text: "Yes." }], focus: "none" }));
    expect(r.blocks).toEqual([{ type: "answer", text: "Yes." }]);
    expect(r.focus).toBeUndefined();
  });

  it("keeps an answer that isn't the JSON asked for as text, so nothing is lost", () => {
    expect(parseReply("Just prose, **no** JSON.")).toEqual({ blocks: [{ type: "text", text: "Just prose, **no** JSON." }], proposals: {}, fallback: true });
    expect(parseReply("Prose.\n```json\n{oops\n```")).toMatchObject({ blocks: [{ type: "text", text: "Prose." }], fallback: true });
    expect(parseReply(json({ blocks: [{ type: "bogus" }] }))).toMatchObject({ fallback: true });
  });
});

describe("references", () => {
  const blocks: TypedBlock[] = [
    { type: "points", items: [{ text: "a", ref: "sorting.h:16" }, { text: "b", ref: ":238" }, { text: "c", ref: "gone.h:1" }] },
    { type: "flow", steps: [{ text: "d", ref: "…/routes.h:179-180" }] },
  ];
  const real: Record<string, string> = { "sorting.h": "engine/algo/sorting.h", "…/routes.h": "world/routes.h" };

  it("are resolved to full paths; shorthand takes the file before it; missing files are dropped", async () => {
    const out = await resolveRefs(blocks, async (p) => real[p]);
    expect(out[0]).toMatchObject({ items: [{ ref: "engine/algo/sorting.h:16" }, { ref: "engine/algo/sorting.h:238" }, { ref: undefined }] });
    expect(out[1]).toMatchObject({ steps: [{ ref: "world/routes.h:179-180" }] });
  });

  it("are drawn as chips that open the file at the line", () => {
    expect(chip("engine/algo/sorting.h:16-20")).toContain('data-open="engine/algo/sorting.h:16"');
    expect(chip("engine/algo/sorting.h:16-20")).toContain(">sorting.h:16-20<");
    expect(chip(undefined)).toBe("");
  });
});

describe("drawing blocks", () => {
  it("escapes what the AI wrote and keeps keys stable", () => {
    const blocks: TypedBlock[] = [
      { type: "answer", text: "Uses <script>alert(1)</script> `x`" },
      { type: "question", text: "Which?", options: ['A "quote"'] },
      { type: "tool", index: 2 },
    ];
    const a = renderCell("c-1", blocks);
    expect(a.map((b) => b.kind)).toEqual(["answer", "question", "tool"]);
    expect(a[0].html).not.toContain("<script>");
    expect(a[1].html).toContain('data-reply="A &#34;quote&#34;"');
    expect(a[2].source).toBe("2");
    expect(renderCell("c-1", blocks).map((b) => b.key)).toEqual(a.map((b) => b.key));
  });

  it("splits a text block into its own diagrams, formulas and code", () => {
    const kinds = renderCell("c-2", [{ type: "text", text: "Intro.\n\n```mermaid\ngraph TD\n  A-->B\n```" }]).map((b) => b.kind);
    expect(kinds).toEqual(["text", "diagram"]);
  });
});

describe("the notebook", () => {
  const done = (type: string, question: string, output: TypedBlock[]): Cell => ({ ...newCell(type, question), status: "done", output });
  const a = done("chat", "How does drifting work?", [{ type: "answer", text: "A state machine." }]);
  const b = done("math", "How is the angle held?", [{ type: "formula", latex: "\\omega", symbols: [] }]);

  it("summarises the cells before one", () => {
    expect(history([a, b], b.id)).toBe("- In [1] Chat: How does drifting work?\n  → A state machine.");
  });

  it("writes itself out as Markdown, live tools as their summary", () => {
    const md = notebookMarkdown([a, done("plot", "Plot", [{ type: "tool", index: 0 }])], () => "Suggested plots: …");
    expect(md).toBe("## In [1] · 💬 Chat: How does drifting work?\n\n**A state machine.**\n\n## In [2] · 📈 Plot: Plot\n\nSuggested plots: …");
    expect(blockMarkdown({ type: "findings", items: [{ severity: "high", text: "Yaw is set", ref: "a.h:1" }] })).toBe("- **high**: Yaw is set (`a.h:1`)");
  });

  it("opens an older session with a cell per section, tools included", () => {
    const old = "It doubles.\n\n## Math\n$$v=2$$\n\n## 🧪 Examples & Playground: Speed\nPick one.\n\n<!-- codestudy-tool 0 -->\n\n## UML\nA diagram.";
    const cells = fromLegacy(old, "speed", "explain");
    expect(cells.map((c) => [c.type, c.question])).toEqual([
      ["chat", "speed"],
      ["math", "Math"],
      ["playground", "Examples & Playground: Speed"],
      ["uml", "UML"],
    ]);
    expect(cells[2].output).toEqual([{ type: "text", text: "Pick one." }, { type: "tool", index: 0 }]);
    expect(cells.every((c) => c.status === "done")).toBe(true);
    expect(fromLegacy("Review summary.", "Review", "review")[0].type).toBe("review");
  });
});

describe("a cell's prompt", () => {
  it("has the pinned code, the notebook so far, the question, and only its own cell type's blocks", () => {
    const p = cellPrompt({ type: "math", question: "How is the angle held?", pinned: code, history: "- In [1] Chat: …", length: "brief" });
    expect(p).toContain("`racing/drift.h:87-120`");
    expect(p).toContain("Earlier cells (context, don't repeat):\n- In [1] Chat: …");
    expect(p).toContain("Math question: How is the angle held?");
    expect(p).toContain('{"type":"formula"');
    expect(p).not.toContain('{"type":"diagram"');
    expect(p).toContain("at most 3 items per list");
    expect(p).not.toContain('"focus"'); // code is pinned
  });

  it("asks for the code it's about when nothing is pinned, and works on a review", () => {
    const p = cellPrompt({ type: "chat", question: "What changed?", reviewId: "cr-1", length: "normal" });
    expect(p).toContain("CodeStudy review cr-1");
    expect(p).toContain('"focus": "path:start-end');
  });

  it("stays small: every cell sends it", () => {
    for (const type of ["chat", "math", "pseudo", "uml", "used"]) {
      expect(cellPrompt({ type, question: "q", pinned: code, length: "brief" }).length).toBeLessThan(1400);
      expect(followUpPrompt({ type, question: "q", pinned: code, length: "brief", knows: new Set([type]) }).length).toBeLessThan(250);
    }
  });

  it("continuing the conversation: the question first, the guide and the format only if they're new", () => {
    const first = followUpPrompt({ type: "math", question: "and why two?", length: "brief", pinned: code, knows: new Set(["chat"]) });
    expect(first.startsWith("Math question: and why two? (about `racing/drift.h:87-120`, `arcadeDrift`)")).toBe(true);
    expect(first).toContain('{"type":"formula"');
    expect(first).toContain("Same JSON format");
    expect(first).not.toContain("void arcadeDrift"); // the code isn't sent again
    const again = followUpPrompt({ type: "math", question: "q", length: "brief", knows: new Set(["chat", "math"]) });
    expect(again).toContain("Answer like the earlier Math cell");
    expect(again).not.toContain('{"type":"formula"');
    expect(followUpPrompt({ type: "chat", question: "q", length: "brief", knows: new Set() })).toContain('{"blocks":[');
  });

  it("reads one follow-up per kind, and the lists older replies had", () => {
    expect(parseReply(json({ blocks: [{ type: "answer", text: "a" }], next: { chat: "Why?", plot: "Speed" } })).proposals).toMatchObject({ chat: ["Why?"], plot: ["Speed"] });
    expect(parseReply(json({ blocks: [{ type: "answer", text: "a" }], proposals: { chat: ["Why?", "How?"] } })).proposals).toMatchObject({ chat: ["Why?", "How?"] });
  });

  it("has proposals before any answer", () => {
    expect(Object.keys(defaultProposals(true))).toEqual(["chat", "math", "pseudo", "uml", "used", "playground", "plot"]);
    expect(Object.keys(defaultProposals(true, true))).toContain("change");
  });
});
