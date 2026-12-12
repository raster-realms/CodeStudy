import type { CodeSelection } from "../explain/prompts.js";
import { buildSimulation, Definitions, studiedSource, type CodeFinder } from "./sim/build.js";
import { readSetup, simulate } from "./sim/simulate.js";
import { holdsCode } from "./snapshot.js";
import { simSpec, type SimSpec } from "./spec.js";

/** Whether every example of a saved Playground stops before its end. */
export function alwaysStops(spec: Partial<SimSpec>): boolean {
  if (!spec.sim || !spec.examples?.length) return false;
  return spec.examples.every((e) => {
    const r = simulate(spec.sim!, e.values);
    return !r.ok || !!r.stopped;
  });
}

/**
 * A saved Playground keeps the code and setup it was made with, so one that failed in an older version still would. This
 * builds it again from the setup it has (its comment lines hold the examples), without the AI. Undefined if that doesn't help.
 */
export async function rebuildPlayground(spec: SimSpec, code: CodeSelection, finder: CodeFinder): Promise<SimSpec | undefined> {
  const read = readSetup(`\`\`\`\n${spec.sim.setup}\n\`\`\``);
  if ("error" in read) return undefined;
  const file = await finder.read(code.path);
  const held = file !== undefined && holdsCode(file, code.startLine, code.code) ? file : undefined;
  const built = await buildSimulation(studiedSource({ ...code, file: held }, spec.sim.longBits), read.setup, new Definitions(finder, code.path), finder);
  const made = "error" in built ? undefined : simSpec(read.setup, built.sim, spec.title);
  return made && !alwaysStops(made) ? made : undefined;
}
