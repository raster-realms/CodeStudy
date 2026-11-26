/**
 * A Playground ("Examples & Playground"): the AI's port of some code, with worked examples you can load and step
 * through like a debugger. No VS Code imports.
 */
import { knownValues, list, parsePort, readJson, str, type PortSpec, type PortValue } from "../port/portSpec.js";

export type { PortInput as PlaygroundInput } from "../port/portSpec.js";

/** A worked example: a named set of inputs, what it shows, and the result the AI expects. */
export interface Example {
  name: string;
  /** e.g. "typical", "edge", "failure" */
  kind?: string;
  description?: string;
  values: Record<string, PortValue>;
  expected?: string;
}

/**
 * The port's `run(input)` returns its outputs plus `trace`: the steps it took, each with the line of the original code
 * (as numbered in the file), a note on what the line does, and the variables after it.
 */
export interface PlaygroundSpec extends PortSpec {
  examples: Example[];
}

/** Validates the AI's spec. Returns the spec, or the reason it can't be used. */
export function parseSpec(answer: string): { spec: PlaygroundSpec } | { error: string } {
  const json = readJson(answer);
  if ("error" in json) return json;
  const port = parsePort(json.raw, "Playground");
  if ("error" in port) return port;
  // Older answers called the examples "presets".
  const examples = list(json.raw.examples ?? json.raw.presets)
    .filter((e) => str(e.name) && e.values && typeof e.values === "object")
    .slice(0, 8)
    .map((e) => ({
      name: str(e.name),
      kind: str(e.kind) || undefined,
      description: str(e.description) || undefined,
      values: knownValues(e.values, port.port.inputs),
      expected: str(e.expected) || undefined,
    }));
  return { spec: { ...port.port, examples } };
}

/** What the answer shows above the live Playground instead of the raw spec: its heading and what it does. */
export function describeSpec(spec: PlaygroundSpec): string {
  return `## 🧪 Examples & Playground: ${spec.title}
${spec.inputs.map((i) => i.label).join(", ")} → ${spec.outputs.map((o) => o.label).join(", ")}. Pick an example (or set your own values) and step through the code.`;
}

/** The Playground in writing, for exports (which can't run it): the examples and what the port simplifies. */
export function summarizeSpec(spec: PlaygroundSpec): string {
  const examples = spec.examples
    .map((e) => `- **${e.name}**${e.kind ? ` (${e.kind})` : ""}${e.description ? `: ${e.description}` : ""}${e.expected ? ` → ${e.expected}` : ""}`)
    .join("\n");
  const notes = spec.notes.map((n) => `- ${n}`).join("\n");
  return [examples && `Examples:\n\n${examples}`, notes && `What the port simplifies:\n\n${notes}`].filter(Boolean).join("\n\n");
}
