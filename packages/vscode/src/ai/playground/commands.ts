import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { codeTitle, selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runSpec, type SpecTool } from "../port/runSpec.js";
import type { AiRunner, RunResult } from "../runner.js";
import { PlaygroundPanel } from "./playgroundPanel.js";
import { playgroundPrompt } from "./prompts.js";
import { describeSpec, parseSpec, type PlaygroundSpec } from "./spec.js";

const playground = (runner: AiRunner): SpecTool<PlaygroundSpec> => ({
  kind: "playground",
  heading: "## 🧪 Examples & Playground",
  sectionTitle: "🧪 Examples & Playground",
  title: (s) => `Examples & Playground: ${codeTitle(s)}`,
  prompt: playgroundPrompt,
  parse: parseSpec,
  describe: describeSpec,
  open: (spec, s) => new PlaygroundPanel(runner.extensionUri, spec, s, runner.openCitation),
});

/** Asks for worked examples and a steppable port of the code, and opens them in the Examples & Playground panel. */
export function runPlayground(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel): Promise<RunResult | undefined> {
  return runSpec(runner, playground(runner), s, panel);
}

/** Playground with Claude (right-click), and the 🧪 Examples & Playground button under an explanation. */
export function playgroundCommands(runner: AiRunner): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("codestudy.claude.playground", async () => {
      const s = await selectCode("auto");
      if (!s) return;
      if (s.scope === "line") {
        vscode.window.showInformationMessage("CodeStudy: put the cursor inside a method, or select the code to play with.");
        return;
      }
      await runPlayground(runner, s);
    }),
    // Hidden hooks for the integration tests: read the latest Playground, move one of its controls, go to a step.
    vscode.commands.registerCommand("codestudy._playground", () => PlaygroundPanel.last?.snapshot()),
    vscode.commands.registerCommand("codestudy._playgroundSet", (name: string, value: number | boolean | string) => PlaygroundPanel.last?.set(name, value)),
    vscode.commands.registerCommand("codestudy._playgroundStep", (step: number) => PlaygroundPanel.last?.goTo(step)),
  ];
}
