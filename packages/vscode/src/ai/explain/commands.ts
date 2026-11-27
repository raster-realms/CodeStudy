import * as vscode from "vscode";
import { chatSection } from "../chat.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import { runPlayground } from "../playground/commands.js";
import { runPlot } from "../plot/commands.js";
import type { AiRunner } from "../runner.js";
import { currentLength } from "../settings.js";
import { explainPrompt, type CodeSelection } from "./prompts.js";
import { EXPLAIN_SECTIONS, explainSectionPrompt } from "./sections.js";
import { codeTitle, selectCode, type Want } from "./target.js";

/**
 * Explain with Claude: a selection explains that code (one line → a line explanation). No selection → the method
 * around the cursor, else the class, else the line. The variants force one of those.
 */
export function explainCommands(runner: AiRunner): vscode.Disposable[] {
  const explain = (want: Want) => () => explainCode(runner, want);
  return [
    vscode.commands.registerCommand("codestudy.claude.explain", explain("auto")),
    vscode.commands.registerCommand("codestudy.claude.explainLine", explain("line")),
    vscode.commands.registerCommand("codestudy.claude.explainMethod", explain("method")),
    vscode.commands.registerCommand("codestudy.claude.explainClass", explain("class")),
  ];
}

/** Asks for one paragraph about the code; the panel then offers the sections as buttons. */
async function explainCode(runner: AiRunner, want: Want) {
  const s = await selectCode(want);
  if (!s) return;
  // The paragraph is the 💬 Chat section: it folds like the others, and its prompt carries the conversation on.
  const first = await runner.run(`Explain: ${codeTitle(s)}`, explainPrompt(s, currentLength()), { kind: "explain", code: s, present: chatSection });
  if (first?.ok && s.scope !== "line") offerSections(runner, first.panel, s);
}

/**
 * Section buttons under the paragraph. A used button goes away; a failed or stopped one comes back in its place.
 * `ids` limits them to the ones not used yet (a reopened study session). The buttons are saved with the session.
 */
export function offerSections(runner: AiRunner, panel: AnswerPanel, s: CodeSelection, ids?: string[]) {
  let remaining = EXPLAIN_SECTIONS.filter((x) => !ids || ids.includes(x.id));
  panel.setActions(remaining);
  void runner.saveSession(panel);
  panel.onAction = async (id) => {
    const section = remaining.find((x) => x.id === id);
    if (!section) return;
    remaining = remaining.filter((x) => x !== section);
    panel.setActions(remaining);
    // Sections with a panel of their own run their tool; the others add a markdown section.
    const res =
      id === "playground"
        ? await runPlayground(runner, s, panel)
        : id === "plot"
          ? await runPlot(runner, s, panel)
          : await runner.run(section.label, explainSectionPrompt(s, id), { panel });
    if (!res?.ok) {
      remaining = EXPLAIN_SECTIONS.filter((x) => x === section || remaining.includes(x));
      panel.setActions(remaining);
    }
  };
}
