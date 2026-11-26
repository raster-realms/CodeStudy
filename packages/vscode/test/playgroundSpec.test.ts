import { describe, expect, it } from "vitest";
import { describePlotSpec, parsePlotSpec, summarizePlotSpec } from "../src/ai/plot/spec.js";
import { describeSpec, parseSpec, summarizeSpec } from "../src/ai/playground/spec.js";

const answer = (spec: unknown) => "Here you go.\n\n```json\n" + JSON.stringify(spec) + "\n```\n";
const port = {
  title: "Grip",
  inputs: [
    { name: "speed", label: "Speed", kind: "number", min: 0, max: 300, step: 1, default: 120, unit: "km/h" },
    { name: "wet", kind: "boolean", default: true },
    { name: "surface", kind: "choice", options: ["asphalt", "dirt"], default: "mud" },
  ],
  outputs: [{ name: "grip", label: "Grip" }, { name: "bad name" }],
  code: "function run(input) { return { grip: 1 - input.speed / 300, trace: [{ line: 3, note: 'x', vars: { a: 1 } }] }; }",
  notes: ["Tyre temperature is ignored"],
};

describe("Examples & Playground spec", () => {
  it("accepts a good spec and cleans it up", () => {
    const examples = [{ name: "Stopped", kind: "edge", description: "no speed", values: { speed: 0, unknown: 1 }, expected: "grip = 1" }];
    const r = parseSpec(answer({ ...port, examples }));
    if (!("spec" in r)) throw new Error(r.error);
    const { spec } = r;
    expect(spec.inputs.map((i) => i.name)).toEqual(["speed", "wet", "surface"]);
    expect(spec.inputs[1]).toMatchObject({ kind: "boolean", label: "wet", default: true });
    expect(spec.inputs[2]).toMatchObject({ kind: "choice", default: "asphalt" }); // unknown default → first option
    expect(spec.outputs.map((o) => o.name)).toEqual(["grip"]); // non-identifier dropped
    expect(spec.examples).toEqual([{ name: "Stopped", kind: "edge", description: "no speed", values: { speed: 0 }, expected: "grip = 1" }]);
    expect(describeSpec(spec)).toMatch(/^## 🧪 Examples & Playground: Grip\n/);
    expect(summarizeSpec(spec)).toMatch(/^Examples:\n\n- \*\*Stopped\*\* \(edge\): no speed → grip = 1/);
  });

  it("still reads older answers that called the examples presets", () => {
    const r = parseSpec(answer({ ...port, presets: [{ name: "Fast", values: { speed: 250 } }] }));
    expect("spec" in r && r.spec.examples).toEqual([{ name: "Fast", values: { speed: 250 }, kind: undefined, description: undefined, expected: undefined }]);
  });

  it("takes a whole array as one list input, and only numbers in it", () => {
    const inputs = [{ name: "items", label: "Items", kind: "list", default: [5, 2, 4, 1] }];
    const examples = [
      { name: "Reversed", values: { items: [4, 3, 2, 1] } },
      { name: "Not numbers", values: { items: ["a", 1] } },
    ];
    const r = parseSpec(answer({ ...port, inputs, examples }));
    if (!("spec" in r)) throw new Error(r.error);
    expect(r.spec.inputs[0]).toEqual({ name: "items", label: "Items", kind: "list", default: [5, 2, 4, 1] });
    expect(r.spec.examples.map((e) => e.values)).toEqual([{ items: [4, 3, 2, 1] }, {}]);
    const bad = parseSpec(answer({ ...port, inputs: [{ name: "items", kind: "list", default: "nope" }] }));
    expect("spec" in bad && bad.spec.inputs[0]).toMatchObject({ kind: "list", default: [] });
  });

  it("clamps a number default into its range and invents a step", () => {
    const r = parseSpec(answer({ ...port, inputs: [{ name: "x", kind: "number", min: 0, max: 10, default: 99 }] }));
    if (!("spec" in r)) throw new Error(r.error);
    expect(r.spec.inputs[0]).toMatchObject({ default: 10, step: 0.1 });
  });

  it("explains what's wrong with an unusable answer", () => {
    expect(parseSpec("It has no inputs that change anything.")).toEqual({ error: "no ```json block in the answer" });
    expect(parseSpec("```json\n{oops\n```")).toMatchObject({ error: expect.stringMatching(/doesn't parse/) });
    expect(parseSpec(answer({ ...port, code: "return 1" }))).toEqual({ error: "the code doesn't define function run(input)" });
    expect(parseSpec(answer({ ...port, inputs: [{ name: "x", kind: "number", min: 5, max: 1 }] }))).toEqual({ error: 'number input "x" needs min < max' });
    expect(parseSpec(answer({ ...port, inputs: [] }))).toEqual({ error: "there are no inputs" });
  });
});

describe("Plotter spec", () => {
  it("keeps plots of number outputs against number inputs, with an optional comparison input", () => {
    const plots = [
      { title: "Grip vs speed", why: "drops off", x: "speed", ys: ["grip"], compare: "surface" },
      { title: "Against a boolean", x: "wet", ys: ["grip"] }, // x must be a number input
      { title: "Unknown output", x: "speed", ys: ["nope"] },
      { title: "Bad compare", x: "speed", ys: ["grip"], compare: "speed" }, // compare must be boolean/choice
    ];
    const r = parsePlotSpec(answer({ ...port, plots }));
    if (!("spec" in r)) throw new Error(r.error);
    expect(r.spec.plots).toEqual([
      { title: "Grip vs speed", why: "drops off", x: "speed", ys: ["grip"], compare: "surface" },
      { title: "Bad compare", why: "", x: "speed", ys: ["grip"], compare: undefined },
    ]);
    expect(describePlotSpec(r.spec)).toMatch(/^## 📈 Plot: Grip\n2 suggested plot/);
    expect(summarizePlotSpec(r.spec)).toMatch(/\*\*Grip vs speed\*\*: Grip against Speed, per surface\. drops off/);
  });

  it("refuses a spec with nothing plottable", () => {
    expect(parsePlotSpec(answer({ ...port, plots: [{ title: "x", x: "wet", ys: ["grip"] }] }))).toMatchObject({ error: expect.stringMatching(/none of the suggested plots/) });
  });
});
