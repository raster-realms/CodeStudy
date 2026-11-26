import type { CodeSelection } from "../explain/prompts.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner, RunResult } from "../runner.js";

/**
 * One tool built on a port spec (the Playground, the Plotter): how to ask for it, read it and describe it. The tool
 * itself is drawn live inside the answer, by its page module (webview/tools/<kind>.js).
 */
export interface SpecTool<Spec> {
  /** Session kind and section heading, e.g. "playground" and "## 🧪 Examples & Playground". */
  kind: string;
  heading: string;
  /** Panel titles: as a section under an explanation, and as its own answer. */
  sectionTitle: string;
  title: (s: CodeSelection) => string;
  prompt: (s: CodeSelection) => string;
  parse: (answer: string) => { spec: Spec } | { error: string };
  /** The section's heading and a line on what it does, shown above the live tool. */
  describe: (spec: Spec) => string;
  /** The tool in writing (its examples, its suggested plots): what exports show in its place. */
  summarize: (spec: Spec) => string;
  /** Its title, e.g. "Speed". */
  label: (spec: Spec) => string;
}

/**
 * A new tool asked for in an existing tool's section: what the user asked (empty when it only makes a section saved
 * as text live), and that section's number.
 */
export interface FollowUp {
  section: number;
  question: string;
}

/**
 * Asks the AI for a spec and adds the live tool to the answer: as a section of its own, or, for a follow-up, at the
 * end of the section it was asked in. The answer shows the tool's heading instead of the JSON, or why the AI couldn't
 * build one. `ok` is false when there's no usable spec.
 */
export async function runSpec<Spec>(
  runner: AiRunner,
  tool: SpecTool<Spec>,
  s: CodeSelection,
  panel?: AnswerPanel,
  follow?: FollowUp,
): Promise<RunResult | undefined> {
  // A follow-up stays inside its section: a ### heading naming the request instead of the tool's ## heading (none
  // when it only makes a text-only section live).
  const request = follow?.question.trim();
  const heading = follow ? (request ? `### ${request}\n` : "") : `${tool.heading}\n`;
  const present = (text: string) => {
    const parsed = tool.parse(text);
    if ("spec" in parsed) {
      const described = tool.describe(parsed.spec);
      return follow ? `${heading}${described.split("\n").slice(1).join("\n")}` : described;
    }
    // No spec: the AI explains why (no JSON), or the JSON was unusable.
    const prose = text.replace(/```json[\s\S]*?```/g, "").trim();
    return `${heading}${prose || `Couldn't build one: ${parsed.error}.`}`;
  };
  const prompt = request
    ? `${tool.prompt(s)}\n\nThe user already has one and asks for this: ${request}\nBuild the port, inputs and examples (or plots) around that request.`
    : tool.prompt(s);
  const title = follow ? `${tool.sectionTitle}: ${request || "make it live"}` : panel ? tool.sectionTitle : tool.title(s);
  const place = follow && panel ? (markdown: string) => panel.insertInSection(follow.section, markdown) : undefined;
  const res = await runner.run(title, prompt, { panel, present, place, kind: tool.kind, code: s });
  if (!res?.ok) return res;
  const parsed = tool.parse(res.text);
  if (!("spec" in parsed)) return { ...res, ok: false };
  res.panel.addTool({ kind: tool.kind, label: tool.label(parsed.spec), spec: parsed.spec, code: s, summary: tool.summarize(parsed.spec) }, follow?.section);
  await runner.saveSession(res.panel);
  return res;
}
