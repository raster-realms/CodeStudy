import * as vscode from "vscode";
import type { ToolLink } from "../../sessions/sessionFile.js";
import { EditorStepper } from "../playground/editorStepper.js";
import { toolMarker } from "./blocks.js";
import { renderMarkdown } from "./markdown.js";

/** Messages a live tool on the answer page sends (webview/tools/*.js, through blocks/tool.js). */
export type ToolMessage =
  | { type: "toolState"; index: number; state: Record<string, unknown> }
  | { type: "toolStep"; index: number; line?: number; values: Record<string, string> }
  /** Stop stepping: clear the editor. */
  | { type: "toolStepOff"; index: number }
;

/**
 * The live tools in one answer panel: the Playgrounds and Plotters drawn as sections of the answer. Holds their specs
 * (sent to the page, saved with the session), what each last reported, and the stepping in the real editor.
 */
export class ToolHost implements vscode.Disposable {
  private tools: ToolLink[] = [];
  private states = new Map<number, Record<string, unknown>>();
  private steppers = new Map<number, EditorStepper>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    /** Calls a tool on the page: { index, call, args } (blocks/tool.js routes it). */
    private readonly call: (index: number, call: string, args: unknown[]) => void,
    private readonly column: () => vscode.ViewColumn | undefined,
  ) {}

  /** Adds a tool; returns the marker to put in the answer where it's drawn. */
  add(tool: ToolLink): string {
    this.tools.push(tool);
    return toolMarker(this.tools.length - 1);
  }

  /** The tools a saved session had. */
  restore(tools: ToolLink[] | undefined) {
    this.tools = [...(tools ?? [])];
  }

  get saved(): ToolLink[] | undefined {
    return this.tools.length ? this.tools : undefined;
  }

  /** What the page needs to draw them; the summary is what an exported web page shows instead. */
  view() {
    return this.tools.map((t) => ({
      kind: t.kind,
      title: t.label,
      spec: t.spec,
      link: `${t.code.path}:${t.code.startLine}`,
      code: { text: t.code.code, startLine: t.code.startLine },
      summaryHtml: renderMarkdown(t.summary ?? ""),
    }));
  }

  /** Tool `index` in writing: what exports and the session file show in its place. */
  summary(index: number): string {
    return this.tools[index]?.summary ?? "";
  }

  /** The answer with each tool's marker replaced by its written summary (for Markdown exports). */
  expand(markdown: string): string {
    return markdown.replace(/^<!-- codestudy-tool (\d+) -->$/gm, (marker, n: string) => this.tools[Number(n)]?.summary ?? "");
  }

  receive(m: ToolMessage) {
    if (m.type === "toolState") return void this.states.set(m.index, m.state);
    const tool = this.tools[m.index];
    if (!tool) return;
    if (m.type === "toolStepOff") {
      if (this.stepping === m.index) this.stepping = undefined;
      void this.clear(m.index).then(() => (this.lastStep = undefined));
      return;
    }
    // One Playground drives the editor at a time: the one stepped last.
    if (this.stepping !== undefined && this.stepping !== m.index) void this.clear(this.stepping);
    this.stepping = m.index;
    void this.stepper(m.index)
      .show(m.line, m.values)
      .then((editor) => {
        if (this.stepping === m.index) this.lastStep = { index: m.index, line: m.line, editor };
      });
  }

  /** What shows tool `index`'s steps in the editor. */
  private stepper(index: number): EditorStepper {
    let stepper = this.steppers.get(index);
    if (!stepper) this.steppers.set(index, (stepper = new EditorStepper(this.extensionUri, this.tools[index].code, this.column)));
    return stepper;
  }

  private async clear(index: number) {
    await this.steppers.get(index)?.clear();
  }

  /** The Playground driving the editor now. */
  private stepping: number | undefined;
  /** The last step shown in the editor, and the file it was shown in (read by the integration tests). */
  lastStep: { index: number; line?: number; editor?: string } | undefined;

  /** The kind of tool `index` ("playground", "plot"). */
  kindOf(index: number): string | undefined {
    return this.tools[index]?.kind;
  }

  /** The number of the latest tool of `kind`, and what it last reported (for the integration tests). */
  latest(kind: string): { index: number; state: Record<string, unknown> | undefined } | undefined {
    const index = this.tools.map((t) => t.kind).lastIndexOf(kind);
    return index < 0 ? undefined : { index, state: this.states.get(index) };
  }

  dispose() {
    for (const s of this.steppers.values()) s.dispose();
    this.steppers.clear();
  }
}
