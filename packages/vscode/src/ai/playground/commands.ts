import * as vscode from "vscode";
import type { CodeSelection } from "../explain/prompts.js";
import { codeTitle, selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runSpec, type FollowUp, type SpecTool } from "../port/runSpec.js";
import type { AiRunner, RunResult } from "../runner.js";
import { playgroundPrompt } from "./prompts.js";
import { describeSpec, parseSpec, summarizeSpec, type PlaygroundSpec } from "./spec.js";

const playground: SpecTool<PlaygroundSpec> = {
  kind: "playground",
  heading: "## 🧪 Examples & Playground",
  sectionTitle: "🧪 Examples & Playground",
  title: (s) => `Examples & Playground: ${codeTitle(s)}`,
  prompt: playgroundPrompt,
  parse: parseSpec,
  describe: describeSpec,
  summarize: summarizeSpec,
  label: (spec) => spec.title,
};

/**
 * Asks for worked examples and a steppable port of the code, and adds them to the answer as a live section (or, for a
 * follow-up, inside the section it was asked in).
 */
export function runPlayground(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel, follow?: FollowUp): Promise<RunResult | undefined> {
  return runSpec(runner, playground, s, panel, follow);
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
    // Hidden hooks for the integration tests: read the latest answer's Playground, move one of its controls, step.
    vscode.commands.registerCommand("codestudy._playground", () => runner.lastPanel?.toolState("playground")),
    vscode.commands.registerCommand("codestudy._playgroundSet", (name: string, value: number | boolean | string | number[]) =>
      runner.lastPanel?.callTool("playground", "set", [name, value]),
    ),
    vscode.commands.registerCommand("codestudy._playgroundStep", (step: number) => runner.lastPanel?.callTool("playground", "goto", [step])),
    vscode.commands.registerCommand("codestudy._playgroundMove", (go: string) => runner.lastPanel?.callTool("playground", "step", [go])),
    vscode.commands.registerCommand("codestudy._playgroundEditorStep", () => runner.lastPanel?.lastStep),
  ];
}
