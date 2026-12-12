import type { CodeSelection } from "../explain/prompts.js";
import type { AnswerPanel, RunRequest } from "../panel/answerPanel.js";
import { runPlayground } from "../playground/commands.js";
import { runPlot } from "../plot/commands.js";
import type { AiRunner } from "../runner.js";
import { currentLength } from "../settings.js";
import { focusCode, parseFocus } from "./focus.js";
import { cellPrompt, followUpPrompt } from "./prompts.js";

/** A new notebook: what it's about, and its first cell. */
export interface NewNotebook {
  title: string;
  kind: string;
  type: string;
  question: string;
  code?: CodeSelection;
  reviewId?: string;
}

/** Every panel runs cells from its input box and its cells' Run again through here. */
export function wireNotebook(runner: AiRunner, panel: AnswerPanel) {
  panel.onRun = (req) => runCell(runner, panel, req);
}

/** Opens a notebook and runs its first cell (Explain, Ask…). */
export async function startNotebook(runner: AiRunner, nb: NewNotebook): Promise<AnswerPanel | undefined> {
  if (nb.type === "playground" || nb.type === "plot") {
    if (!nb.code) return undefined;
    const res = await (nb.type === "playground" ? runPlayground : runPlot)(runner, nb.code, undefined, { question: nb.question });
    return res?.panel;
  }
  const prompt = cellPrompt({ type: nb.type, question: nb.question, pinned: nb.code, reviewId: nb.reviewId, length: currentLength() });
  const res = await runner.run(nb.title, prompt, {
    kind: nb.kind,
    code: nb.code,
    reviewId: nb.reviewId,
    cellType: nb.type,
    question: nb.question,
    structured: true,
  });
  if (res) await pinFocus(runner, res.panel, res.reply?.focus);
  return res?.panel;
}

/** Runs a new cell at the end of an open notebook. */
export async function runCell(runner: AiRunner, panel: AnswerPanel, req: RunRequest): Promise<void> {
  if (req.type === "playground" || req.type === "plot") {
    if (!panel.code) {
      const cell = panel.addCell(req.type, req.question);
      const what = req.type === "playground" ? "A Playground" : "A Plot";
      panel.setCellOutput(cell.id, [{ type: "text", text: `${what} needs code to work on. Ask a Chat question about a method first, or select code and use Ask or Explain.` }], "error");
      return;
    }
    await (req.type === "playground" ? runPlayground : runPlot)(runner, panel.code, panel, req);
    return;
  }
  const length = currentLength();
  // Continuing the notebook's conversation: just the question and this cell type's needs. Starting one (a reopened
  // notebook, or a provider that doesn't continue): everything, with the earlier cells summarised.
  const followUp = followUpPrompt({ type: req.type, question: req.question, length, pinned: panel.code, knows: panel.conversationKnows });
  const fresh = cellPrompt({ type: req.type, question: req.question, pinned: panel.code, reviewId: panel.reviewId, reviewWhere: panel.reviewThread?.where, history: panel.history(), length });
  const res = await runner.run(req.question, followUp, { panel, freshPrompt: fresh, cellType: req.type, question: req.question, structured: true, changesReviews: !!panel.reviewId });
  if (res) await pinFocus(runner, panel, res.reply?.focus);
}

/** With no code pinned yet, the code the answer named becomes the notebook's: every next cell works on it. */
async function pinFocus(runner: AiRunner, panel: AnswerPanel, focus: string | undefined) {
  if (panel.code) return;
  const code = await focusCode(parseFocus(focus));
  if (!code) return;
  panel.pin(code);
  await runner.saveSession(panel);
}
