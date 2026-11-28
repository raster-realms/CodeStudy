import { describe, expect, it } from "vitest";
import { codeBlock } from "../src/ai/explain/prompts.js";
import { languageOf, portLanguageRules } from "../src/ai/port/language.js";
import { playgroundPrompt } from "../src/ai/playground/prompts.js";
import { plotPrompt } from "../src/ai/plot/prompts.js";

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

  it("tells a port how to behave like the original, not like JavaScript", () => {
    const cpp = playgroundPrompt(code("racing/drift.cpp"));
    expect(cpp).toContain("The original is C++. The port must behave like it, not like JavaScript");
    expect(cpp).toContain("Math.trunc(a / b)");
    expect(cpp).toContain("Math.fround");
    expect(plotPrompt(code("sim/fit.py"))).toContain("`//` floors: `Math.floor(a / b)`");
    expect(portLanguageRules("Car.cs")).toContain("`struct`s (Vector3, Quaternion…) are values");
    expect(portLanguageRules("blob.xyz")).toContain("the language of `blob.xyz`");
  });
});
