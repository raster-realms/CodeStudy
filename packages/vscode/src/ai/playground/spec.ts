/**
 * What a live Playground or Plot holds: the simulation (the repository's code and its setup) with its inputs, worked
 * examples and plots. No VS Code imports.
 */
import type { PortInput, PortOutput, PortValue } from "../port/portSpec.js";
import type { Simulation } from "./sim/build.js";
import type { SimPlot, SimSource, Setup } from "./sim/simulate.js";

/** A worked example: a named set of inputs, what it shows, and the result (from running it). */
export interface Example {
  name: string;
  /** Older Playgrounds: "typical", "edge", "failure". */
  kind?: string;
  description?: string;
  values: Record<string, PortValue>;
  expected?: string;
}

export interface SimSpec {
  title: string;
  /** Runs on the answer page (dist/sim.js). Playgrounds saved before 0.3 have `code`, a JavaScript port, instead. */
  sim: SimSource;
  inputs: PortInput[];
  outputs: PortOutput[];
  examples: Example[];
  plots: SimPlot[];
  notes: string[];
}

/** The spec of a simulation that ran. */
export function simSpec(setup: Setup, s: Simulation, title: string): SimSpec {
  const first = s.runs.find((r) => r.ok && !r.stopped);
  const outputs = first?.ok ? first.results.map((r) => ({ name: r.name, label: r.name })) : [];
  const numbers = new Set(first?.ok ? first.results.filter((r) => r.num !== undefined).map((r) => r.name) : []);
  const kind = (name: string) => s.inputs.find((i) => i.name === name)?.kind;
  const plots = setup.plots
    .map((p) => ({
      ...p,
      // With one result there's only one thing to plot, whatever the AI called it.
      ys: numbers.size === 1 ? [...numbers] : p.ys.filter((y) => numbers.has(y)).slice(0, 4),
      compare: p.compare && ["boolean", "choice"].includes(kind(p.compare) ?? "") ? p.compare : undefined,
    }))
    .filter((p) => p.title && kind(p.x) === "number" && p.ys.length)
    .slice(0, 6);
  const own = s.assumed.filter((a) => !a.includes(" "));
  const skipped = s.assumed.filter((a) => a.includes(" "));
  return {
    title: setup.title || title,
    sim: s.src,
    inputs: s.inputs,
    outputs,
    examples: s.examples.map((e, i) => ({ ...e, description: e.description || undefined, expected: expected(s, i) })),
    plots,
    notes: [...setup.notes, ...(own.length ? [`Simplified or left out: ${own.join(", ")}`] : []), ...skipped].slice(0, 8),
  };
}

function expected(s: Simulation, i: number): string | undefined {
  const r = s.runs[i];
  if (!r?.ok) return undefined;
  if (r.stopped) return `stops: ${r.stopped}`;
  const all = r.results.map((x) => (x.name === "result" ? x.value : `${x.name} = ${x.value}`)).join(", ");
  return all.length > 80 ? `${all.slice(0, 79)}…` : all || undefined;
}

/** The line above a live Playground. */
export const describePlayground = (spec: SimSpec) =>
  `${spec.inputs.map((i) => i.label).join(", ")}${spec.outputs.length ? ` → ${spec.outputs.map((o) => o.label).join(", ")}` : ""}. Pick an example (or set your own values) and step through the code.`;

/** The line above a live Plot. */
export const describePlot = (spec: SimSpec) => `${spec.plots.length} suggested plot(s). Pick one, and move the sliders to see the curves change.`;

/** The Playground in writing, for exports (which can't run it). */
export function summarizePlayground(spec: SimSpec): string {
  const examples = spec.examples.map((e) => `- **${e.name}**${e.description ? `: ${e.description}` : ""}${e.expected ? ` → ${e.expected}` : ""}`).join("\n");
  const notes = spec.notes.map((n) => `- ${n}`).join("\n");
  return [examples && `Examples:\n\n${examples}`, notes && `What the simulation simplifies:\n\n${notes}`].filter(Boolean).join("\n\n");
}

/** The Plot in writing: its suggested plots. */
export function summarizePlot(spec: SimSpec): string {
  const label = (name: string) => spec.inputs.find((i) => i.name === name)?.label ?? name;
  const plots = spec.plots.map((p) => `- **${p.title}**: ${p.ys.join(", ")} against ${label(p.x)}${p.compare ? `, per ${label(p.compare)}` : ""}${p.why ? `. ${p.why}` : ""}`);
  return `Suggested plots:\n\n${plots.join("\n")}`;
}
