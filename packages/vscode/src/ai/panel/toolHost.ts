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
  /** "To cursor": the tool wants the line the editor's cursor is on. */
  | { type: "toolCursor"; index: number };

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
    let stepper = this.steppers.get(m.index);
    if (!stepper) this.steppers.set(m.index, (stepper = new EditorStepper(this.extensionUri, tool.code)));
    if (m.type === "toolStepOff") {
      if (this.stepping === m.index) this.stepping = undefined;
      void stepper.clear().then(() => (this.lastStep = undefined));
      return;
    }
    if (m.type === "toolCursor") {
      const line = stepper.cursorLine();
      if (line) this.call(m.index, "runTo", [line]);
      else void vscode.window.showInformationMessage(`CodeStudy: put the cursor on a line of ${tool.code.path} first.`);
      return;
    }
    // One Playground drives the editor at a time: the one stepped last.
    if (this.stepping !== undefined && this.stepping !== m.index) this.steppers.get(this.stepping)?.clear();
    this.stepping = m.index;
    void stepper.show(m.line, m.values).then((editor) => {
      if (this.stepping === m.index) this.lastStep = { index: m.index, line: m.line, editor };
    });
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
