import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runSim, type SimCell } from "../playground/runSim.js";
import type { AiRunner, RunResult } from "../runner.js";

/**
 * Asks what's worth plotting about the code, and adds the Plotter with those suggestions to the answer (or, for a
 * follow-up, inside the section it was asked in).
 */
export function runPlot(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel, cell?: SimCell): Promise<RunResult | undefined> {
  return runSim(runner, "plot", s, panel, cell);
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
