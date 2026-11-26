/** The Plotter: the AI's port of some code, plus its suggestions of what's worth plotting. No VS Code imports. */
import { list, parsePort, readJson, str, type PortSpec } from "../port/portSpec.js";

/** One suggested plot: outputs against a number input, optionally one curve per option of another input. */
export interface PlotSuggestion {
  title: string;
  /** Why it's worth looking at. */
  why: string;
  /** A number input, on the x axis. */
  x: string;
  /** Number outputs, on the y axis. */
  ys: string[];
  /** A boolean or choice input to draw one curve per value of. */
  compare?: string;
}

export interface PlotSpec extends PortSpec {
  plots: PlotSuggestion[];
}

/** Validates the AI's spec. Suggestions that name unknown or unsuitable inputs/outputs are dropped. */
export function parsePlotSpec(answer: string): { spec: PlotSpec } | { error: string } {
  const json = readJson(answer);
  if ("error" in json) return json;
  const port = parsePort(json.raw, "Plot");
  if ("error" in port) return port;
  const { inputs, outputs } = port.port;
  const numberInputs = new Set(inputs.filter((i) => i.kind === "number").map((i) => i.name));
  const comparable = new Set(inputs.filter((i) => i.kind !== "number").map((i) => i.name));
  const outputNames = new Set(outputs.map((o) => o.name));
  const plots = list(json.raw.plots)
    .map((p) => ({
      title: str(p.title),
      why: str(p.why),
      x: str(p.x),
      ys: (Array.isArray(p.ys) ? p.ys : [p.y]).filter((y): y is string => typeof y === "string" && outputNames.has(y)).slice(0, 4),
      compare: comparable.has(str(p.compare)) ? str(p.compare) : undefined,
    }))
    .filter((p) => p.title && numberInputs.has(p.x) && p.ys.length)
    .slice(0, 6);
  if (!plots.length) return { error: "none of the suggested plots uses a number input against a number output" };
  return { spec: { ...port.port, plots } };
}

/** What the answer shows above the live Plotter instead of the raw spec: its heading and what it does. */
export function describePlotSpec(spec: PlotSpec): string {
  return `## 📈 Plot: ${spec.title}
${spec.plots.length} suggested plot(s). Pick one, and move the sliders to see the curves change.`;
}

/** The Plotter in writing, for exports (which can't run it): the suggested plots. */
export function summarizePlotSpec(spec: PlotSpec): string {
  const label = (name: string) => spec.inputs.find((i) => i.name === name)?.label ?? spec.outputs.find((o) => o.name === name)?.label ?? name;
  const plots = spec.plots
    .map((p) => `- **${p.title}**: ${p.ys.map(label).join(", ")} against ${label(p.x)}${p.compare ? `, per ${label(p.compare)}` : ""}${p.why ? `. ${p.why}` : ""}`)
    .join("\n");
  return `Suggested plots:\n\n${plots}`;
}
