import type { AnswerPanel } from "../panel/answerPanel.js";
import { runPlayground } from "../playground/commands.js";
import { runPlot } from "../plot/commands.js";
import type { AiRunner } from "../runner.js";
import { sectionPrompt } from "./prompts.js";

/**
 * Gives every section of `panel` its prompt box: a question typed into a section is answered in that section's kind
 * of study and added at the end of that section. In a Playground or Plot section it builds a new live tool there,
 * around what was asked.
 */
export function wireSectionPrompts(runner: AiRunner, panel: AnswerPanel) {
  panel.onAsk = async (index, question, makeLive) => {
    const section = panel.section(index);
    if (!section) return;
    // "Make it live" in a section saved as text only: build its tool there, with no request of its own.
    const follow = { section: index, question: makeLive ? "" : question };
    if (section.toolKind === "playground" && panel.code) return void (await runPlayground(runner, panel.code, panel, follow));
    if (section.toolKind === "plot" && panel.code) return void (await runPlot(runner, panel.code, panel, follow));
    const prompt = sectionPrompt({ heading: section.heading, text: section.text, question, code: panel.code, reviewId: panel.reviewId });
    await runner.run(`${section.heading}: ${question}`, prompt, {
      panel,
      place: (markdown) => panel.insertInSection(index, markdown),
    });
  };
}
