import { codeBlock, type CodeSelection } from "../explain/prompts.js";
import { portLanguageRules } from "../port/language.js";
import { NO_PORT, PORT_FIELDS, PORT_RULES } from "../port/prompts.js";

/** Asks for a Plotter spec (see spec.ts): a port of the code and suggestions of what's worth plotting. */
export function plotPrompt(s: CodeSelection): string {
  return `Suggest what's worth plotting about this code, and provide a JavaScript port to compute the plots.

${codeBlock(s)}

Read the surrounding code first (the types, constants and helpers it uses). Then reply with ONE \`\`\`json block of
this shape, and nothing after it:
{
${PORT_FIELDS},
  "code": "function run(input) { ...; return { grip }; }",
  "plots": [
    {"title": "Grip against slip angle", "why": "shows the peak and the slide-off after it", "x": "slipAngle", "ys": ["grip"], "compare": "surface"}
  ]
}

Rules:
${PORT_RULES}
${portLanguageRules(s.path)}
- plots: 2 to 5 suggestions, most revealing first. Each puts 1 to 3 number outputs ("ys") against one number input
  ("x") over its range, the others held at their sliders. "compare" (optional) is a boolean or choice input to draw
  one curve per value of. "why" says in one line what the plot reveals (a peak, a threshold, a clamp, a
  discontinuity, how two settings differ). Prefer plots that show the code's behaviour, not trivial straight lines.

${NO_PORT}`;
}
