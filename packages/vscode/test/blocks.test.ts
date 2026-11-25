import MarkdownIt from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import { describe, expect, it } from "vitest";
import { toBlocks } from "../src/ai/panel/blocks.js";

const md = new MarkdownIt({ html: false }).use(markdownItKatex);

const answer = `It doubles the speed.

## Math
$$v = 2t$$

## UML
\`\`\`mermaid
classDiagram
  Car *-- Tire
\`\`\`

## Pseudocode
\`\`\`text
RETURN speed * 2
\`\`\``;

describe("answer blocks", () => {
  it("splits an answer into text, formula, diagram and code blocks, a new text block per section", () => {
    const blocks = toBlocks(md, answer);
    expect(blocks.map((b) => b.kind)).toEqual(["text", "text", "formula", "text", "diagram", "text", "code"]);
    const [, , formula, , diagram, , code] = blocks;
    expect(formula.source).toBe("v = 2t");
    expect(formula.html).toContain("katex");
    expect(diagram.source).toBe("classDiagram\n  Car *-- Tire");
    expect(code).toMatchObject({ source: "RETURN speed * 2", lang: "text" });
  });

  it("keeps keys stable when a section is added below, so the page doesn't redraw earlier blocks", () => {
    const before = toBlocks(md, answer);
    const after = toBlocks(md, answer + "\n\n## Examples\nOne case.");
    expect(after.slice(0, before.length).map((b) => b.key)).toEqual(before.map((b) => b.key));
    expect(after.length).toBe(before.length + 1);
  });

  it("renders without raw HTML", () => {
    const [block] = toBlocks(new MarkdownIt({ html: false }), "<script>alert(1)</script>");
    expect(block.html).not.toContain("<script>");
  });
});
