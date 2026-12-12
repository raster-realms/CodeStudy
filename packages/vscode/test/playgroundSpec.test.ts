import { describe, expect, it } from "vitest";
import { Definitions, buildSimulation, studiedSource } from "../src/ai/playground/sim/build.js";
import { readSetup } from "../src/ai/playground/sim/simulate.js";
import { describePlayground, describePlot, simSpec, summarizePlayground, summarizePlot } from "../src/ai/playground/spec.js";

const file = "float grip(float speed, bool wet) {\n  float g = 1 - speed / 300;\n  return wet ? g * 0.5f : g;\n}\n";
const finder = { grep: async () => [], read: async () => undefined };

/** What an answer of the AI's becomes: the spec, or what's wrong with it. */
async function spec(answer: string) {
  const read = readSetup(`\`\`\`cpp\n${answer}\n\`\`\``);
  if ("error" in read) return read.error;
  const studied = studiedSource({ path: "grip.cpp", startLine: 1, endLine: 4, code: file.trimEnd(), file }, 32);
  const built = await buildSimulation(studied, read.setup, new Definitions(finder, "grip.cpp"), finder);
  return "error" in built ? built.error : simSpec(read.setup, built.sim, "grip");
}
const good = async (answer: string) => {
  const s = await spec(answer);
  if (typeof s === "string") throw new Error(s);
  return s;
};
const RUN = "struct R { float grip; bool sliding; };\nR run(float speed, bool wet) { float g = grip(speed, wet); return { g, g < 0.2f }; }\n// range: speed 0..300 step 5 km/h\n";

describe("Playground and Plot specs", () => {
  it("have inputs from run's parameters, outputs from its result, and worked examples that really ran", async () => {
    const s = await good(`// title: Grip\n${RUN}// example: Dry | a normal corner | 150, false\n// example: Wet | slides | 225, true\n// note: No tyres`);
    expect(s.inputs).toMatchObject([
      { name: "speed", kind: "number", min: 0, max: 300, step: 5, unit: "km/h", default: 150 },
      { name: "wet", kind: "boolean", default: false },
    ]);
    expect(s.outputs.map((o) => o.name)).toEqual(["grip", "sliding"]);
    expect(s.examples.map((e) => [e.name, e.values, e.expected])).toEqual([
      ["Dry", { speed: 150, wet: false }, "grip = 0.5, sliding = false"],
      ["Wet", { speed: 225, wet: true }, "grip = 0.125, sliding = true"],
    ]);
    expect(describePlayground(s)).toMatch(/^speed, wet → grip, sliding\. /);
    expect(summarizePlayground(s)).toBe("Examples:\n\n- **Dry**: a normal corner → grip = 0.5, sliding = false\n- **Wet**: slides → grip = 0.125, sliding = true\n\nWhat the simulation simplifies:\n\n- No tyres");
  });

  it("keep plots of number results against number inputs, with an optional comparison input", async () => {
    const s = await good(`${RUN}// example: Dry | | 150, false\n// plot: Grip vs speed | drops off | speed -> grip | wet\n// plot: Against a switch | | wet -> grip\n// plot: Unknown | | speed -> nope`);
    expect(s.plots).toEqual([{ title: "Grip vs speed", why: "drops off", x: "speed", ys: ["grip"], compare: "wet" }]);
    expect(describePlot(s)).toMatch(/^1 suggested plot/);
    expect(summarizePlot(s)).toContain("**Grip vs speed**: grip against speed, per wet. drops off");
  });

  it("say what's wrong with a setup that can't run", async () => {
    expect(await spec("float other() { return 1; }\n// example: A | |")).toMatch(/run/);
    expect(await spec("float run(float x) { return 1; }\n// example: A | | 1")).toBe("run(…) never reaches grip.cpp:1-4");
    expect(await spec("float run(float x) { return grip(x, missing); }\n// example: A | | 1")).toMatch(/unknown name missing/);
  });
});
