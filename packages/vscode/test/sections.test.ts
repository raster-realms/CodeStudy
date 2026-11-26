import { describe, expect, it } from "vitest";
import { demoteHeadings, insertIntoSection, sectionText, sectionsOf, toolKindOfHeading } from "../src/ai/panel/sections.js";
import { renderBlocks } from "../src/ai/panel/markdown.js";
import { toolMarker } from "../src/ai/panel/blocks.js";

const answer = `It doubles the speed.

## Math
$$v = 2t$$

### A detail
Still part of Math.

## 🧪 Examples & Playground: Speed
Pick an example.

${toolMarker(0)}

## UML
\`\`\`mermaid
classDiagram
  Car *-- Tire
\`\`\``;

describe("answer sections", () => {
  it("are the top-level # and ## headings, each up to the next one", () => {
    const sections = sectionsOf(answer);
    expect(sections.map((s) => s.heading)).toEqual(["Math", "🧪 Examples & Playground: Speed", "UML"]);
    expect(sectionText(answer, sections[0])).toBe("$$v = 2t$$\n\n### A detail\nStill part of Math.");
    expect(sectionText(answer, sections[1])).toContain(toolMarker(0));
  });

  it("take a follow-up at their end, without touching other sections", () => {
    const after = insertIntoSection(answer, 0, "### Why 2?\nBecause.");
    expect(after).toContain("Still part of Math.\n\n### Why 2?\nBecause.\n\n## 🧪 Examples & Playground");
    expect(sectionsOf(after).map((s) => s.heading)).toEqual(["Math", "🧪 Examples & Playground: Speed", "UML"]);
    const last = insertIntoSection(answer, 2, "More UML.");
    expect(last.trimEnd().endsWith("```\n\nMore UML.")).toBe(true);
  });

  it("know a Playground or Plot section by its heading, even one saved as text only", () => {
    expect(toolKindOfHeading("🧪 Examples & Playground")).toBe("playground");
    expect(toolKindOfHeading("🧪 Examples & Playground: Speed")).toBe("playground");
    expect(toolKindOfHeading("📈 Plot: Speed curves")).toBe("plot");
    expect(toolKindOfHeading("Math")).toBeUndefined();
  });

  it("keep a follow-up's own big headings inside the section", () => {
    expect(demoteHeadings("## Title\ntext\n# Top\n```\n## not a heading\n```")).toBe("### Title\ntext\n### Top\n```\n## not a heading\n```");
    const after = insertIntoSection(answer, 0, "## Sneaky\nText");
    expect(sectionsOf(after)).toHaveLength(3);
  });

  it("leave every other block's key alone when a follow-up goes into an earlier section", () => {
    const before = renderBlocks(answer).map((b) => b.key);
    const after = renderBlocks(insertIntoSection(answer, 0, "### Why 2?\nBecause.")).map((b) => b.key);
    expect(after.length).toBe(before.length + 1);
    expect(after.filter((k) => before.includes(k))).toEqual(before);
  });
});
