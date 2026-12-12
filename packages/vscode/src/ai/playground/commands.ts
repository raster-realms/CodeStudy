import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import type { ToolLink } from "../../sessions/sessionFile.js";
import { codeFinder, repoHolding } from "./finder.js";
import { alwaysStops, rebuildPlayground } from "./rebuild.js";
import { summarizePlayground, type SimSpec } from "./spec.js";
import type { CodeSelection } from "../explain/prompts.js";
import { selectCode } from "../explain/target.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner, RunResult } from "../runner.js";
import { runSim, type SimCell } from "./runSim.js";

/**
 * Worked examples of the code to load, change and step through: the real code, run by CodeStudy's simulator.
 */
export function runPlayground(runner: AiRunner, s: CodeSelection, panel?: AnswerPanel, cell?: SimCell): Promise<RunResult | undefined> {
  return runSim(runner, "playground", s, panel, cell);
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

/** Builds a saved notebook's Playgrounds again when they can't run any more (see rebuild.ts). Returns whether any changed. */
export async function repairPlaygrounds(tools: ToolLink[]): Promise<boolean> {
  const broken = tools.filter((t) => t.kind === "playground" && alwaysStops(t.spec as Partial<SimSpec>));
  if (!broken.length) return false;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: "CodeStudy: updating a saved Playground" }, async () => {
    let changed = false;
    for (const t of broken) {
      const repo = (await repoHolding(t.code)) ?? (await getRepo());
      if (!repo) continue;
      const spec = await rebuildPlayground(t.spec as SimSpec, t.code, codeFinder(repo, t.code.revision)).catch(() => undefined);
      if (!spec) continue;
      Object.assign(t, { spec, summary: summarizePlayground(spec) });
      changed = true;
    }
    return changed;
  });
}
