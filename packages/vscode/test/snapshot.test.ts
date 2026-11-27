import { describe, expect, it } from "vitest";
import { holdsCode, snapshotText } from "../src/ai/playground/snapshot.js";

describe("stepping when the code moved", () => {
  const file = "// header\nfunction speed() {\n  return 2;\n}\n";
  it("knows whether the file still holds the explained code at its lines", () => {
    expect(holdsCode(file, 2, "function speed() {\n  return 2;\n}")).toBe(true);
    expect(holdsCode(file.replace(/\n/g, "\r\n"), 2, "function speed() {   \n  return 2;\n}")).toBe(true);
    expect(holdsCode(file, 1, "function speed() {\n  return 2;\n}")).toBe(false); // moved by a line
    expect(holdsCode(file, 2, "function speed() {\n  return 3;\n}")).toBe(false); // changed
    expect(holdsCode("", 2, "x")).toBe(false);
  });

  it("makes a copy with the code at its original line numbers", () => {
    const copy = snapshotText(3, "a\r\nb");
    expect(copy.split("\n")).toEqual(["", "", "a", "b"]);
  });
});
