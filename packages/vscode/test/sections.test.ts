import { describe, expect, it } from "vitest";
import { sectionText, sectionsOf } from "../src/ai/panel/sections.js";

const answer = `It doubles the speed.

## Math
$$v = 2t$$

### A detail
Still part of Math.

## UML
\`\`\`mermaid
classDiagram
  Car *-- Tire
\`\`\``;

describe("sections of answers saved before notebooks", () => {
  it("are the top-level # and ## headings, each up to the next one", () => {
    const sections = sectionsOf(answer);
    expect(sections.map((s) => s.heading)).toEqual(["Math", "UML"]);
    expect(sectionText(answer, sections[0])).toBe("$$v = 2t$$\n\n### A detail\nStill part of Math.");
  });
});
