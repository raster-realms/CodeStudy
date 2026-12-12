import { describe, expect, it } from "vitest";
import { codeBlock } from "../src/ai/explain/prompts.js";
import { kinExtensions, languageOf } from "../src/ai/port/language.js";
import { simPrompt } from "../src/ai/playground/prompts.js";

const code = (path: string) => ({ path, startLine: 3, endLine: 9, code: "int mid = (lo + hi) / 2;", where: "in the working tree", scope: "method" as const, name: "find" });

describe("the language of the code", () => {
  it("comes from the file's extension, also in review diffs", () => {
    expect(languageOf("racing/drift.cpp")?.name).toBe("C++");
    expect(languageOf("Assets/Car.CS")?.name).toBe("C#");
    expect(languageOf("tools/fit.py")?.family).toBe("python");
    expect(languageOf("Makefile")).toBeUndefined();
  });

  it("is named and fenced in every prompt about code", () => {
    const block = codeBlock(code("racing/drift.cpp"));
    expect(block).toContain("(in the working tree, written in C++):");
    expect(block).toContain("```cpp\nint mid");
  });

  it("decides how the code is simulated: as it is, or translated with its own rules", () => {
    const uses = { classes: ["Car { float v }"], names: ["GRAVITY"] };
    const cpp = simPrompt({ kind: "playground", code: code("racing/drift.cpp"), uses, loose: false });
    expect(cpp).toContain("the real code runs as it is");
    expect(cpp).toContain("Car { float v }\nGRAVITY and other repository definitions load by name.");
    expect(cpp).not.toContain("// plot:");
    expect(cpp.length).toBeLessThan(1500); // it's sent with every Playground
    const py = simPrompt({ kind: "plot", code: code("sim/fit.py"), uses: { classes: [], names: [] }, loose: false });
    expect(py).toContain("Translate the code into C++-like syntax");
    expect(py).toContain("// plot:");
  });

  it("limits which files can define a name", () => {
    expect(kinExtensions("a.h")).toEqual(expect.arrayContaining(["cpp", "h", "c"]));
    expect(kinExtensions("a.h")).not.toContain("cs");
    expect(kinExtensions("a.cs")).toEqual(["cs"]);
  });
});
