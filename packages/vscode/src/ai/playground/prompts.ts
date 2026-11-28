import { codeBlock, type CodeSelection } from "../explain/prompts.js";
import { portLanguageRules } from "../port/language.js";
import { NO_PORT, PORT_FIELDS, PORT_RULES } from "../port/prompts.js";

/** Asks for a Playground spec (see spec.ts): a port that records each step, plus worked examples to step through. */
export function playgroundPrompt(s: CodeSelection): string {
  return `Build "Examples & Playground" for this code: worked examples the user can load, change with sliders, and step
through line by line like a debugger, using a JavaScript port of the code.

${codeBlock(s)}

Read the surrounding code first (the types, constants and helpers it uses). Then reply with ONE \`\`\`json block of
this shape, and nothing after it:
{
${PORT_FIELDS},
  "code": "function run(input) { const trace = []; ...; trace.push({ line: 14, note: 'clamp the slip angle', vars: { slip } }); ...; return { grip, trace }; }",
  "examples": [
    {"name": "Standing start", "kind": "edge", "description": "what this case shows", "values": {"speed": 0}, "expected": "grip = 1"}
  ]
}

Rules:
${PORT_RULES}
${portLanguageRules(s.path)}
- trace: run(input) also returns \`trace\`, one entry per executed step, in order:
  {"line": <the line's number in \`${s.path}\`>, "note": "what this line does, with the actual values",
  "vars": {"name": value, …}}. vars holds the variables that line sets or changes (numbers, booleans, short strings
  or lists of numbers, e.g. the array after a swap). Record loops step by step (cap them at 50 steps).
- Calls: trace only the lines of this code. A call to another function or method is ONE step on the call's line,
  with its result in vars; don't trace inside it (you may still port it, to compute the result).
- examples: 3 worked cases (kind "typical", "edge" or "failure") that each show one clear idea, with small inputs
  (a list of 4 to 6 items) so stepping through stays short. Each has a short description (under 12 words), the input
  values, and the expected result, short too ("[1, 2, 4, 5]", not every counter). Only claim results you can derive
  from the code.

${NO_PORT}`;
}
