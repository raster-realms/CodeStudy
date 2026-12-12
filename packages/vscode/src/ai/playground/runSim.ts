import { getRepo } from "../../repo.js";
import type { CodeSelection } from "../explain/prompts.js";
import { codeTitle } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner, RunResult } from "../runner.js";
import { codeFinder } from "./finder.js";
import { fixPrompt, simPrompt } from "./prompts.js";
import { buildSimulation, Definitions, runsAsIs, studiedSource, usedDefinitions } from "./sim/build.js";
import { readSetup } from "./sim/simulate.js";
import { holdsCode } from "./snapshot.js";
import { describePlayground, describePlot, simSpec, summarizePlayground, summarizePlot, type SimSpec } from "./spec.js";

/** The tool's cell: a question of the user's, if they asked one. */
export interface SimCell {
  question?: string;
}

const TOOLS = {
  playground: { question: "Examples & Playground", describe: describePlayground, summarize: summarizePlayground },
  plot: { question: "Plot", describe: describePlot, summarize: summarizePlot },
};

/**
 * Makes a live Playground or Plot in a notebook cell (a new notebook when `panel` is undefined): asks the AI for a
 * setup, runs it with the repository's own code, and gives the AI one chance to fix what doesn't run. The cell shows
 * the tool, or why there isn't one; `ok` is then false.
 */
export async function runSim(runner: AiRunner, kind: "playground" | "plot", code: CodeSelection, panel?: AnswerPanel, cell: SimCell = {}): Promise<RunResult | undefined> {
  const tool = TOOLS[kind];
  const question = cell.question?.trim() || tool.question;
  const repo = await getRepo();
  if (!repo) return undefined;
  const finder = codeFinder(repo, code.revision);
  const file = await finder.read(code.path);
  // `long` is 32 bits for Windows compilers, 64 elsewhere.
  const studied = studiedSource({ ...code, file: file !== undefined && holdsCode(file, code.startLine, code.code) ? file : undefined }, process.platform === "win32" ? 32 : 64);
  const defs = new Definitions(finder, code.path);
  const none = { classes: [], names: [] };
  const uses = runsAsIs(code.path) ? await usedDefinitions(studied, defs).catch(() => none) : none;
  const ask = { kind, code, uses, loose: !!studied.loose, request: question === tool.question ? undefined : question };

  let spec: SimSpec | undefined;
  let problem = "";
  const check = async (text: string): Promise<string | undefined> => {
    const read = readSetup(text);
    if ("error" in read) {
      problem = read.error;
      // No code but a sentence: the AI said why there's nothing to run.
      return !text.includes("```") && /\w+( \S+){4}/.test(text) ? undefined : fixPrompt(problem);
    }
    const built = await buildSimulation(studied, read.setup, defs, finder);
    if ("error" in built) return fixPrompt((problem = built.error));
    const made = simSpec(read.setup, built.sim, codeTitle(code));
    if (kind === "plot" && !made.plots.length) return fixPrompt((problem = "no plot line puts a number result against a number input"));
    spec = made;
    // Kept if the AI finds nothing to correct: the code may really do this.
    if (built.sim.suspect) return fixPrompt(`every example stops with ${built.sim.suspect}. Set what the code needs, or keep the block if that's what it really does.`);
    return undefined;
  };
  const present = (text: string) => {
    if (spec) return tool.describe(spec);
    return text.replace(/```[\s\S]*?```/g, "").trim() || `Couldn't simulate this: ${problem}.`;
  };
  const res = await runner.run(`${tool.question}: ${codeTitle(code)}`, simPrompt({ ...ask, hasCode: panel?.code === code }), {
    freshPrompt: simPrompt(ask),
    panel,
    present,
    check,
    noTools: runsAsIs(code.path),
    kind,
    code,
    cellType: kind,
    question,
  });
  if (!res?.ok) return res;
  if (!spec) return { ...res, ok: false };
  res.panel.setCellTool(res.cellId, { kind, label: spec.title, spec, code, summary: tool.summarize(spec) }, [{ type: "text", text: tool.describe(spec) }]);
  await runner.saveSession(res.panel);
  return res;
}
