/**
 * The AI's runnable JavaScript port of some code: its inputs, outputs and code. Shared by the Playground and the
 * Plotter, which add their own parts (examples, plot suggestions). No VS Code imports.
 */

export type PortInput =
  | { name: string; label: string; kind: "number"; min: number; max: number; step: number; default: number; unit?: string }
  | { name: string; label: string; kind: "boolean"; default: boolean }
  | { name: string; label: string; kind: "choice"; options: string[]; default: string }
  /** A whole array of numbers as one input: a text box such as "6, 5, 4, 3". */
  | { name: string; label: string; kind: "list"; default: number[] };

/** The value an input can take. */
export type PortValue = number | boolean | string | number[];

/** Longest list input, so a typo can't make a run endless. */
export const MAX_LIST = 50;

/** A list of finite numbers (at most MAX_LIST), or undefined if `v` isn't one. */
export function numberList(v: unknown): number[] | undefined {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "number" && Number.isFinite(x))) return undefined;
  return (v as number[]).slice(0, MAX_LIST);
}

export interface PortOutput {
  name: string;
  label: string;
  unit?: string;
}

export interface PortSpec {
  title: string;
  inputs: PortInput[];
  outputs: PortOutput[];
  /** JavaScript defining `function run(input)`, returning every output by name (and, for the Playground, a trace). */
  code: string;
  /** What the port simplifies or fakes. */
  notes: string[];
}

export type Json = Record<string, unknown>;
export const IDENT = /^[A-Za-z_$][\w$]*$/;
const MAX_CODE = 20_000;
export const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v.trim() : fallback);
export const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map((x) => (x ?? {}) as Json) : []);

/** The last ```json block in an answer, parsed; or why there isn't one. */
export function readJson(answer: string): { raw: Json } | { error: string } {
  const json = [...answer.matchAll(/```json\s*\n([\s\S]*?)```/g)].at(-1)?.[1];
  if (!json) return { error: "no ```json block in the answer" };
  try {
    return { raw: JSON.parse(json) as Json };
  } catch (e) {
    return { error: `the JSON doesn't parse: ${(e as Error).message}` };
  }
}

function parseInput(raw: Json): PortInput | string {
  const name = str(raw.name);
  if (!IDENT.test(name)) return `input name "${name}" isn't an identifier`;
  const label = str(raw.label, name) || name;
  if (raw.kind === "boolean") return { name, label, kind: "boolean", default: raw.default === true };
  if (raw.kind === "list") return { name, label, kind: "list", default: numberList(raw.default) ?? [] };
  if (raw.kind === "choice") {
    const options = Array.isArray(raw.options) ? raw.options.filter((o): o is string => typeof o === "string").slice(0, 20) : [];
    if (!options.length) return `choice input "${name}" has no options`;
    const def = str(raw.default);
    return { name, label, kind: "choice", options, default: options.includes(def) ? def : options[0] };
  }
  const min = num(raw.min);
  const max = num(raw.max);
  if (min === undefined || max === undefined || max <= min) return `number input "${name}" needs min < max`;
  const step = (num(raw.step) ?? 0) > 0 ? num(raw.step)! : (max - min) / 100;
  const def = Math.min(max, Math.max(min, num(raw.default) ?? min));
  return { name, label, kind: "number", min, max, step, default: def, unit: str(raw.unit) || undefined };
}

/** Validates the port part of a spec: identifiers, ranges (defaults clamped), sizes. */
export function parsePort(raw: Json, defaultTitle: string): { port: PortSpec } | { error: string } {
  const code = str(raw.code);
  if (!/function\s+run\s*\(/.test(code)) return { error: "the code doesn't define function run(input)" };
  if (code.length > MAX_CODE) return { error: "the code is too long" };

  const inputs: PortInput[] = [];
  for (const i of list(raw.inputs).slice(0, 12)) {
    const parsed = parseInput(i);
    if (typeof parsed === "string") return { error: parsed };
    inputs.push(parsed);
  }
  if (!inputs.length) return { error: "there are no inputs" };

  const outputs = list(raw.outputs)
    .filter((o) => IDENT.test(str(o.name)))
    .slice(0, 10)
    .map((o) => ({ name: str(o.name), label: str(o.label, str(o.name)) || str(o.name), unit: str(o.unit) || undefined }));
  if (!outputs.length) return { error: "there are no outputs" };

  const notes = (Array.isArray(raw.notes) ? raw.notes : []).filter((n): n is string => typeof n === "string").slice(0, 6);
  return { port: { title: str(raw.title, defaultTitle) || defaultTitle, inputs, outputs, code, notes } };
}

/** Keeps only values for known inputs, of a usable type (a list input takes a list of numbers). */
export function knownValues(values: unknown, inputs: PortInput[]): Record<string, PortValue> {
  const kinds = new Map(inputs.map((i) => [i.name, i.kind]));
  const kept: Record<string, PortValue> = {};
  for (const [k, v] of Object.entries((values ?? {}) as Json)) {
    const kind = kinds.get(k);
    if (!kind) continue;
    if (kind === "list") {
      const items = numberList(v);
      if (items) kept[k] = items;
    } else if (["number", "boolean", "string"].includes(typeof v)) kept[k] = v as number | boolean | string;
  }
  return kept;
}
