/** The inputs of a live tool (a Playground, a Plot), and reading the AI's JSON. No VS Code imports. */

export type PortInput =
  | { name: string; label: string; kind: "number"; min: number; max: number; step: number; default: number; unit?: string }
  | { name: string; label: string; kind: "boolean"; default: boolean }
  | { name: string; label: string; kind: "choice"; options: string[]; default: string }
  | { name: string; label: string; kind: "text"; default: string }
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

export type Json = Record<string, unknown>;
export const IDENT = /^[A-Za-z_$][\w$]*$/;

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
