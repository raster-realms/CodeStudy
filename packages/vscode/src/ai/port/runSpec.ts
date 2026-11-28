import type { CodeSelection } from "../explain/prompts.js";
import type { AnswerPanel } from "../panel/answerPanel.js";
import type { AiRunner, RunResult } from "../runner.js";

/**
 * One tool built on a port spec (the Playground, the Plotter): how to ask for it, read it and describe it. The tool
 * itself is drawn live in a notebook cell, by its page module (webview/tools/<kind>.js).
 */
export interface SpecTool<Spec> {
  /** The cell type and session kind, e.g. "playground". */
  kind: string;
  /** The default question of its cell, e.g. "Examples & Playground". */
  question: string;
  title: (s: CodeSelection) => string;
  prompt: (s: CodeSelection) => string;
  parse: (answer: string) => { spec: Spec } | { error: string };
  /** A heading line and a line on what it does; the cell shows the line above the live tool. */
  describe: (spec: Spec) => string;
  /** The tool in writing (its examples, its suggested plots): what exports show in its place. */
  summarize: (spec: Spec) => string;
  /** Its title, e.g. "Speed". */
  label: (spec: Spec) => string;
}

/** The tool's cell: a question of the user's, if they asked one. */
export interface SpecCell {
  question?: string;
}

/**
 * Asks the AI for a spec and puts the live tool in a notebook cell (a new notebook when `panel` is undefined). The
 * cell shows a line on what the tool does above it, or why the AI couldn't build one. `ok` is false without a spec.
 */
export async function runSpec<Spec>(
  runner: AiRunner,
  tool: SpecTool<Spec>,
  s: CodeSelection,
  panel?: AnswerPanel,
  cell: SpecCell = {},
): Promise<RunResult | undefined> {
  const question = cell.question?.trim() || tool.question;
  const request = question !== tool.question ? question : "";
  const intro = (spec: Spec) => tool.describe(spec).split("\n").slice(1).join("\n").trim();
  const present = (text: string) => {
    const parsed = tool.parse(text);
    if ("spec" in parsed) return intro(parsed.spec);
    // No spec: the AI explains why (no JSON), or the JSON was unusable.
    const prose = text.replace(/```json[\s\S]*?```/g, "").trim();
    return prose || `Couldn't build one: ${parsed.error}.`;
  };
  const prompt = request
    ? `${tool.prompt(s)}\n\nThe user asks for this: ${request}\nBuild the port, inputs and examples (or plots) around that request.`
    : tool.prompt(s);
  const res = await runner.run(tool.title(s), prompt, {
    panel,
    present,
    kind: tool.kind,
    code: s,
    cellType: tool.kind,
    question,
  });
  if (!res?.ok) return res;
  const parsed = tool.parse(res.text);
  if (!("spec" in parsed)) return { ...res, ok: false };
  const link = { kind: tool.kind, label: tool.label(parsed.spec), spec: parsed.spec, code: s, summary: tool.summarize(parsed.spec) };
  res.panel.setCellTool(res.cellId, link, [{ type: "text", text: intro(parsed.spec) }]);
  await runner.saveSession(res.panel);
  return res;
}
