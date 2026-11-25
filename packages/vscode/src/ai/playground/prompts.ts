import { codeBlock, type CodeSelection } from "../explain/prompts.js";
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
- trace: run(input) also returns \`trace\`, one entry per executed step, in order:
  {"line": <the line's number in the original file, between ${s.startLine} and ${s.endLine}>, "note": "what this line
  does, with the actual values", "vars": {"name": value, …}}. vars holds the variables that line sets or changes
  (numbers, booleans or short strings). Record loops step by step (cap them at 50 steps).
- examples: 3 to 5 worked cases (kind "typical", "edge" or "failure"), each with a one-line description of what it
  shows, the input values, and the expected result. Only claim results you can derive from the code.

${NO_PORT}`;
}
