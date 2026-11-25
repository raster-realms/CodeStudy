import type { CodeSelection } from "../explain/prompts.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner, RunResult } from "../runner.js";

/** One tool built on a port spec (the Playground, the Plotter): how to ask for it, read it, describe it and open it. */
export interface SpecTool<Spec> {
  /** Session kind and section heading, e.g. "playground" and "## 🧪 Examples & Playground". */
  kind: string;
  heading: string;
  /** Panel titles: as a section under an explanation, and as its own answer. */
  sectionTitle: string;
  title: (s: CodeSelection) => string;
  prompt: (s: CodeSelection) => string;
  parse: (answer: string) => { spec: Spec } | { error: string };
  describe: (spec: Spec) => string;
  open: (spec: Spec, s: CodeSelection) => void;
}

/**
 * Asks the AI for a spec and opens its panel. The answer panel shows the tool's description instead of the JSON, or
 * why the AI couldn't build one. `ok` is false when there's no usable spec.
 */
export async function runSpec<Spec>(runner: AiRunner, tool: SpecTool<Spec>, s: CodeSelection, panel?: AnswerPanel): Promise<RunResult | undefined> {
  const present = (text: string) => {
    const parsed = tool.parse(text);
    if ("spec" in parsed) return tool.describe(parsed.spec);
    // No spec: the AI explains why (no JSON), or the JSON was unusable.
    const prose = text.replace(/```json[\s\S]*?```/g, "").trim();
    return `${tool.heading}\n${prose || `Couldn't build one: ${parsed.error}.`}`;
  };
  const res = await runner.run(panel ? tool.sectionTitle : tool.title(s), tool.prompt(s), { panel, present, kind: tool.kind, code: s });
  if (!res?.ok) return res;
  const parsed = tool.parse(res.text);
  if (!("spec" in parsed)) return { ...res, ok: false };
  tool.open(parsed.spec, s);
  return res;
}
