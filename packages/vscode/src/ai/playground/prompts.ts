import { WHAT, codeBlock, location, type CodeSelection } from "../explain/prompts.js";
import { languageOf } from "../port/language.js";
import { runsAsIs } from "./sim/build.js";
import { SEMANTICS } from "./sim/values.js";

export interface SimPromptRequest {
  kind: "playground" | "plot";
  code: CodeSelection;
  /** The code is statements rather than whole functions: the setup runs them with `SELECTED;`. */
  loose: boolean;
  /** What it uses from the repository, found and loaded by CodeStudy: classes in outline, other names. */
  uses: { classes: string[]; names: string[] };
  /** What the user asked for, if not just the default. */
  request?: string;
  /** The conversation has the code already. */
  hasCode?: boolean;
}

/**
 * Asks for the setup of a simulation (sim/simulate.ts reads it). The simulator runs the repository's own code with its
 * language's rules, so the AI writes only what calls it and stands in for what's missing: no port, no JSON, no steps.
 */
export function simPrompt(r: SimPromptRequest): string {
  const { code: s } = r;
  const asIs = runsAsIs(s.path);
  const family = languageOf(s.path)?.family ?? "other";
  const js = family === "js";
  const lang = SEMANTICS[family].name;
  const code = !asIs ? numbered(s) : r.hasCode ? `The code is ${location(s)}${s.name ? ` (\`${s.name}\`)` : ""}, as above.` : codeBlock(s);
  const { classes, names } = r.uses;
  const uses = `${classes.length ? `\nIt uses (every member is accessible from run):\n${classes.join("\n")}` : ""}\n${names.length ? `${names.join(", ")} and other` : "Other"} repository definitions load by name.`;
  const shader = family === "shader";
  const call = shader && !r.loose
    ? "Set the inputs and uniforms as globals (`uv = vec2(0.5);`), call the code (`main();`) and return its outputs. A sampler is a vec4, or a function you write: `tex = checker;` with `vec4 checker(vec2 uv) {…}`."
    : r.loose && asIs ? "Declare the variables the code uses, run it with `SELECTED;`, then return the result." : "Call the code and return what it gives, without checking it.";
  const body = asIs
    ? `${lang} semantics are built in and the real code runs as it is: don't copy, port or explain it.`
    : `Translate the code into C++-like syntax, statement by statement, ending each line with //@N (its line number above).
${lang} semantics (numbers, division, indexing, references) are built in: don't emulate them.`;
  const run = js ? "function run(speed, items) { … }" : "float run(float speed, vector<int> items) { … }";
  const list = js ? "[5, 2, 4]" : "{5, 2, 4}";
  const plot = r.kind === "plot";
  return `Write the setup that runs this code in CodeStudy's simulator. ${body}

${code}${asIs ? uses : ""}
${r.request ? `\nThe user wants: ${r.request}\n` : ""}
Reply with one code block, nothing else:
// title: short name
<stand-ins, only for engine, I/O or global state it can't run without>
${run}
// range: speed 0..300 step 5 km/h
// example: Name | what it shows, under 10 words | 120, ${list}
${plot ? "// plot: Title | what it reveals | speed -> grip, slip | wet\n" : ""}${plot ? "" : "// returns: height_at | 12.5\n"}// note: what a stand-in leaves out

- run: 1 to 4 inputs worth changing (number, bool, enum, string, list of numbers). ${call} Several results: return ${js ? "an object" : "a struct"}.
${
  plot
    ? `- 1 example (the defaults). 2 to 4 plots, most revealing first: number input -> number results (\`result\`, or the returned
  fields), then optionally a bool or enum input to compare. Show a peak, threshold or clamp, not a straight line.`
    : "- 3 examples: typical, edge, failing. Lists of 4 to 6 items."
}
${plot ? "" : `- Only the code above is stepped through. A repository function it calls doesn't run: give what it really would return (\`returns\`: an expression, may use its parameters and run's inputs; \`1; 2\` call by call; \`void\` skips it). Operators, constructors, getters and libraries do run.\n`}- Don't look around the repository: you'll be told what's missing. If it can't run with inputs, say why in one sentence instead.`;
}

/** Sent when the setup didn't run: the AI corrects it once, in the same conversation. */
export const fixPrompt = (error: string) => `The simulator stopped: ${error}\nReply with the whole corrected block only.`;

/** The code with its line numbers, for languages the AI translates line by line. */
function numbered(s: CodeSelection): string {
  const lines = s.code.split("\n").map((l, i) => `${s.startLine + i} ${l}`);
  return `${WHAT[s.scope]} from ${location(s)}:\n\n\`\`\`\n${lines.join("\n")}\n\`\`\``.replace(/^./, (c) => c.toUpperCase());
}
