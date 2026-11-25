import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { codeTitle, selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runSpec, type SpecTool } from "../port/runSpec.js";
import type { AiRunner, RunResult } from "../runner.js";
import { PlotPanel } from "./plotPanel.js";
import { plotPrompt } from "./prompts.js";
import { describePlotSpec, parsePlotSpec, type PlotSpec } from "./spec.js";

const plotter = (runner: AiRunner): SpecTool<PlotSpec> => ({
  kind: "plot",
  heading: "## 📈 Plot",
  sectionTitle: "📈 Plot",
  title: (s) => `Plot: ${codeTitle(s)}`,
  prompt: plotPrompt,
  parse: parsePlotSpec,
  describe: describePlotSpec,
  open: (spec, s) => new PlotPanel(runner.extensionUri, spec, `${s.path}:${s.startLine}`, runner.openCitation),
});

/** Asks what's worth plotting about the code, and opens the Plotter with those suggestions. */
export function runPlot(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel): Promise<RunResult | undefined> {
  return runSpec(runner, plotter(runner), s, panel);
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
    // Hidden hooks for the integration tests: read the latest Plotter, and pick one of its suggestions.
    vscode.commands.registerCommand("codestudy._plot", () => PlotPanel.last?.snapshot()),
    vscode.commands.registerCommand("codestudy._plotChoose", (index: number) => PlotPanel.last?.choose(index)),
  ];
}
