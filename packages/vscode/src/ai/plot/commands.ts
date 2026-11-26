import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { codeTitle, selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runSpec, type FollowUp, type SpecTool } from "../port/runSpec.js";
import type { AiRunner, RunResult } from "../runner.js";
import { plotPrompt } from "./prompts.js";
import { describePlotSpec, parsePlotSpec, summarizePlotSpec, type PlotSpec } from "./spec.js";

const plotter: SpecTool<PlotSpec> = {
  kind: "plot",
  heading: "## 📈 Plot",
  sectionTitle: "📈 Plot",
  title: (s) => `Plot: ${codeTitle(s)}`,
  prompt: plotPrompt,
  parse: parsePlotSpec,
  describe: describePlotSpec,
  summarize: summarizePlotSpec,
  label: (spec) => spec.title,
};

/**
 * Asks what's worth plotting about the code, and adds the Plotter with those suggestions to the answer (or, for a
 * follow-up, inside the section it was asked in).
 */
export function runPlot(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel, follow?: FollowUp): Promise<RunResult | undefined> {
  return runSpec(runner, plotter, s, panel, follow);
}

/** Plot with Claude (right-click), and the 📈 Plot button under an explanation. */
export function plotCommands(runner: AiRunner): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("codestudy.claude.plot", async () => {
      const s = await selectCode("auto");
      if (!s) return;
      if (s.scope === "line") {
        vscode.window.showInformationMessage("CodeStudy: put the cursor inside a method, or select the code to plot.");
        return;
      }
      await runPlot(runner, s);
    }),
    // Hidden hooks for the integration tests: read the latest answer's Plotter, and pick one of its suggestions.
    vscode.commands.registerCommand("codestudy._plot", () => runner.lastPanel?.toolState("plot")),
    vscode.commands.registerCommand("codestudy._plotChoose", (index: number) => runner.lastPanel?.callTool("plot", "choose", [index])),
  ];
}
