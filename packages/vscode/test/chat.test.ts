import { describe, expect, it } from "vitest";
import { chatSection, readFocus } from "../src/ai/chat.js";

describe("the Chat section", () => {
  it("puts the first answer under the Chat heading", () => {
    expect(chatSection("  It sorts.  ")).toBe("## 💬 Chat\nIt sorts.");
  });

  it("reads the code an answer is about, and leaves the line out of the answer", () => {
    const r = readFocus("It shifts items right.\n\nFOCUS: engine/algo/sorting.h:8-33 method insertion_sort");
    expect(r.body).toBe("It shifts items right.");
    expect(r.focus).toEqual({ path: "engine/algo/sorting.h", startLine: 8, endLine: 33, scope: "method", name: "insertion_sort" });
    expect(readFocus("A.\n`FOCUS: src/Car.cs:10-80 class Car`").focus).toMatchObject({ path: "src/Car.cs", scope: "class", name: "Car" });
    expect(readFocus("A.\nFOCUS: a.ts:5").focus).toMatchObject({ startLine: 5, endLine: 5, scope: "method", name: undefined });
  });

  it("has no focus when the answer names none, or names it badly", () => {
    expect(readFocus("General answer.\nFOCUS: none")).toEqual({ body: "General answer." });
    expect(readFocus("No focus line at all.")).toEqual({ body: "No focus line at all." });
    expect(readFocus("A.\nFOCUS: somewhere").focus).toBeUndefined();
  });
});
