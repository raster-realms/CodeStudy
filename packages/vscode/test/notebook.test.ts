import { describe, expect, it } from "vitest";
import { blockMarkdown, parseReply, type TypedBlock } from "../src/ai/notebook/blocks.js";
import { fromLegacy, history, newCell, notebookMarkdown, type Cell } from "../src/ai/notebook/cells.js";
import { cellPrompt, defaultProposals, followUpPrompt } from "../src/ai/notebook/prompts.js";
import { resolveRefs } from "../src/ai/notebook/refs.js";
import { chip, renderCell } from "../src/ai/notebook/render.js";

const code = { path: "racing/drift.h", startLine: 87, endLine: 120, code: "void arcadeDrift() {}", where: "in the working tree", scope: "method" as const, name: "arcadeDrift" };
const json = (o: unknown) => "Here it is.\n\n```json\n" + JSON.stringify(o) + "\n```";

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
        proposals: { math: ["How is yaw limited?", "", "b", "c", "d", "e"], plot: "not a list" },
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
  it("has the pinned code, the notebook so far, the cell type's guidance, the length and the format", () => {
    const p = cellPrompt({ type: "math", question: "How is the angle held?", pinned: code, history: "- In [1] Chat: …", length: "brief" });
    expect(p).toContain("This cell is: Math.");
    expect(p).toContain("`racing/drift.h:87-120`");
    expect(p).toContain("Earlier cells (for context; don't repeat them):\n- In [1] Chat: …");
    expect(p).toContain("The user asks: How is the angle held?");
    expect(p).toContain('one "formula" block per formula');
    expect(p).toContain("at most 3 items in any list");
    expect(p).toContain('"proposals"');
    expect(p).not.toContain('"focus": the one function'); // code is pinned
  });

  it("asks for the code it's about when nothing is pinned, and works on a review", () => {
    const p = cellPrompt({ type: "chat", question: "What changed?", reviewId: "cr-1", length: "normal" });
    expect(p).toContain("CodeStudy review cr-1");
    expect(p).toContain('"focus": the one function');
  });

  it("continuing the conversation: the question first and word for word, the format only if it's new", () => {
    const p = followUpPrompt({ type: "math", question: "and why two?", length: "brief", pinned: code, knowsFormat: true });
    expect(p.startsWith("Next cell of the notebook: Math.\nThe user asks: and why two?\n(Still about `racing/drift.h:87-120`, `arcadeDrift`.)")).toBe(true);
    expect(p).toContain('one "formula" block per formula');
    expect(p).toContain("Reply in the same JSON format as before");
    expect(p).not.toContain("void arcadeDrift"); // the code isn't sent again
    expect(followUpPrompt({ type: "chat", question: "q", length: "brief", knowsFormat: false })).toContain('"blocks": [ ... ]');
  });

  it("has proposals before any answer", () => {
    expect(Object.keys(defaultProposals(true))).toEqual(["chat", "math", "pseudo", "uml", "used", "playground", "plot"]);
  });
});
