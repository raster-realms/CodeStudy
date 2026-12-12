import { describe, expect, it } from "vitest";
import { holdsCode, movedBy } from "../src/ai/playground/snapshot.js";

describe("stepping when the code moved", () => {
  const file = "// header\nfunction speed() {\n  return 2;\n}\n";
  it("knows whether the file still holds the explained code at its lines", () => {
    expect(holdsCode(file, 2, "function speed() {\n  return 2;\n}")).toBe(true);
    expect(holdsCode(file.replace(/\n/g, "\r\n"), 2, "function speed() {   \n  return 2;\n}")).toBe(true);
    expect(holdsCode(file, 1, "function speed() {\n  return 2;\n}")).toBe(false); // moved by a line
    expect(holdsCode(file, 2, "function speed() {\n  return 3;\n}")).toBe(false); // changed
    expect(holdsCode("", 2, "x")).toBe(false);
  });

  it("knows a method by the range VS Code gives it: without its indentation, or the rest of its last line", () => {
    const inside = "namespace math {\n  float twice(float x)\n  {\n    return 2 * x;\n  }\n}\n";
    const method = "float twice(float x)\n  {\n    return 2 * x;\n  }";
    expect(holdsCode(inside, 2, method)).toBe(true);
    expect(movedBy(`// new\n${inside}`, 2, method)).toBe(1);
    expect(movedBy(inside.replace("2 *", "3 *"), 2, method)).toBeUndefined();
    expect(holdsCode("export const f = () => {\n  return 1;\n};", 1, "f = () => {\n  return 1;\n}")).toBe(true);
    expect(holdsCode("  return 2;", 1, "return 2;")).toBe(true);
  });

  it("finds it where it is now, the nearest place if there are several", () => {
    const code = "function speed() {\n  return 2;\n}";
    expect(movedBy(file, 2, code)).toBe(0);
    expect(movedBy(`one\r\ntwo\r\n${file}`, 2, code)).toBe(2);
    expect(movedBy(file, 4, code)).toBe(-2);
    expect(movedBy("a\nb\na\na", 2, "a")).toBe(-1);
    expect(movedBy(file.replace("2", "3"), 2, code)).toBeUndefined();
  });
});
