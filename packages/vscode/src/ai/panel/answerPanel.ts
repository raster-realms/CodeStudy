import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { RESPONSE_LENGTHS, lengthLabel } from "../length.js";
import { ACCENT_SETTING, LENGTH_SETTING, currentAccent, currentLength, setLength } from "../settings.js";
import type { AiUsage } from "../providers/provider.js";
import type { Session, ToolLink } from "../../sessions/sessionFile.js";
import type { CodeSelection } from "../explain/prompts.js";
import type { SessionExport } from "./exportFormats.js";
import { exportSession, saveDiagram, writeExport, type ExportFormat, type RenderedAnswer } from "./exportSession.js";
import { renderBlocks } from "./markdown.js";
import { insertIntoSection, sectionText, sectionsOf, toolKindOfHeading } from "./sections.js";
import { ToolHost, type ToolMessage } from "./toolHost.js";
import { usageView, type UsageEntry } from "./usage.js";

type PanelStatus = "running" | "done" | "error" | "stopped";

/**
 * The page's scripts, in load order: the block registry, one module per block kind, the live tools (with their
 * helpers) and their block, the close-up view, the page.
 */
const BLOCK_SCRIPTS = [
  "webview/blocks/registry.js",
  "webview/blocks/text.js",
  "webview/blocks/diagram.js",
  "webview/blocks/formula.js",
  "webview/blocks/code.js",
  "webview/shared/ui.js",
  "webview/shared/port.js",
  "webview/shared/chart.js",
  "webview/tools/playground.js",
  "webview/tools/plot.js",
  "webview/blocks/tool.js",
  "webview/zoom.js",
  "webview/answer.js",
];

/** A button under the answer, e.g. "🧮 Math". Clicking it calls `onAction` with its id. */
interface PanelAction {
  id: string;
  label: string;
}

/** Messages the page script (webview/answer.js) sends. */
type PageMessage =
  | { type: "ready" | "stop" | "export" }
  | ({ type: "collected" } & RenderedAnswer)
  | { type: "copy"; text: string }
  | { type: "saveSvg"; svg: string }
  | { type: "open"; target: string }
  | { type: "action"; id: string }
  | { type: "ask"; section: number; question: string; makeLive?: boolean }
  | ToolMessage
  | { type: "length"; length: number }
  | { type: "rendered"; diagrams: number };

/**
 * A webview page that shows an AI run: live steps, then the markdown answer and any section buttons. The page itself
 * is webview/answer.{css,js}; this class holds the state and sends it as one "update" message.
 */
export class AnswerPanel {
  private readonly panel: vscode.WebviewPanel;
  private steps: string[] = [];
  private markdown = "";
  private actions: PanelAction[] = [];
  /** The Playgrounds and Plotters drawn as sections of this answer. They keep working while other sections run. */
  private readonly tools: ToolHost;
  /** Tokens per run in this panel: the first answer, then each section. */
  private usage: UsageEntry[] = [];
  private status: PanelStatus = "running";
  private statusText = "Starting…";
  /** How many Mermaid diagrams the page drew last time (for the tests). */
  private diagrams = 0;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  /** Waiting for the page to report the answer as drawn (for Export). */
  private collecting: ((r: RenderedAnswer) => void)[] = [];

  /** Set by whoever runs the AI into this panel: the Stop button, and the buttons under the answer. */
  onStop: () => void = () => {};
  onAction: (id: string) => void | Promise<void> = () => {};
  /** A question typed into a section's prompt box: `section` is its number among the answer's sections. */
  onAsk: (section: number, question: string, makeLive: boolean) => void | Promise<void> = () => {};

  /** The AI that wrote the answer, e.g. "Claude Code" (shown in exports). */
  aiName = "AI";

  /** This panel's saved study session (sessions/): its id, what made it, and the code an explanation is about. */
  readonly sessionId: string;
  kind = "answer";
  created = new Date().toISOString();
  code: CodeSelection | undefined;
  reviewId: string | undefined;

  constructor(
    extensionUri: vscode.Uri,
    private readonly title: string,
    private readonly onOpen: (target: string) => void,
    /** Reopening a saved session keeps its id, so further sections update the same file. */
    sessionId = `s-${randomBytes(6).toString("hex")}`,
  ) {
    this.sessionId = sessionId;
    this.tools = new ToolHost(extensionUri, (index, call, args) => void this.panel.webview.postMessage({ type: "toolCall", index, call, args }));
    const roots = ["webview", "dist/katex", "dist/mermaid"].map((p) => vscode.Uri.joinPath(extensionUri, ...p.split("/")));
    this.panel = vscode.window.createWebviewPanel("codestudy.answer", title, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: roots,
      retainContextWhenHidden: true,
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "ai.svg");
    this.panel.webview.html = this.page(extensionUri);
    this.panel.webview.onDidReceiveMessage((m: PageMessage) => this.receive(m));

    // Keep every open panel's length slider and colours in step with the settings.
    const configWatch = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(LENGTH_SETTING) || e.affectsConfiguration(ACCENT_SETTING)) this.schedule();
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      configWatch.dispose();
      this.tools.dispose();
      if (this.status === "running") this.onStop();
    });
  }

  /** What the panel shows (used by the integration tests). */
  snapshot() {
    const { status, statusText, markdown, diagrams } = this;
    const usage = usageView(this.usage);
    const blocks = renderBlocks(markdown).map((b) => b.kind);
    return { status, statusText, markdown, diagrams, steps: [...this.steps], actions: this.actions.map((a) => a.id), tools: (this.tools.saved ?? []).map((t) => t.label), usage, blocks };
  }

  addStep(text: string) {
    this.steps.push(text);
    this.schedule();
  }

  setMarkdown(markdown: string) {
    this.markdown = markdown;
    this.schedule();
  }

  /** Adds a section below what's already shown. */
  appendMarkdown(markdown: string) {
    this.markdown = this.markdown ? `${this.markdown.trimEnd()}\n\n${markdown}` : markdown;
    this.schedule();
  }

  /** Records the tokens one run used; the header and the Usage table show them. */
  addUsage(title: string, usage: AiUsage) {
    this.usage.push({ title, usage });
    this.schedule();
  }

  /** Adds `markdown` at the end of section `index` (see sections.ts), e.g. the answer to that section's prompt. */
  insertInSection(index: number, markdown: string) {
    this.markdown = insertIntoSection(this.markdown, index, markdown);
    this.schedule();
  }

  /**
   * Section `index`: its heading, what it says, and the kind of tool it's for: from its live tool, or, for a
   * Playground or Plot section saved as text only (before tools were live), from its heading.
   */
  section(index: number): { heading: string; text: string; toolKind?: string; live: boolean } | undefined {
    const s = sectionsOf(this.markdown)[index];
    if (!s) return undefined;
    const text = sectionText(this.markdown, s);
    const marker = /^<!-- codestudy-tool (\d+) -->$/m.exec(text);
    const live = marker ? this.tools.kindOf(Number(marker[1])) : undefined;
    return { heading: s.heading, text, toolKind: live ?? toolKindOfHeading(s.heading), live: !!live };
  }

  /** Clicks a section's prompt, or its Make it live button, as the user would (used by the integration tests). */
  ask(section: number, question: string, makeLive = false) {
    return this.onAsk(section, question, makeLive);
  }

  /** Adds a live tool, at the end of section `section` if given, else at the end of the answer. */
  addTool(tool: ToolLink, section?: number) {
    const marker = this.tools.add(tool);
    if (section === undefined) this.appendMarkdown(marker);
    else this.insertInSection(section, marker);
  }

  /** What the latest tool of `kind` last reported (used by the integration tests). */
  toolState(kind: string) {
    return this.tools.latest(kind)?.state;
  }

  /** The last Playground step shown in the editor, and the file it was shown in (used by the integration tests). */
  get lastStep() {
    return this.tools.lastStep;
  }

  /** Calls the latest tool of `kind`, e.g. "set" a control or "goto" a step, as if the user did (integration tests). */
  callTool(kind: string, call: string, args: unknown[]) {
    const tool = this.tools.latest(kind);
    if (tool) void this.panel.webview.postMessage({ type: "toolCall", index: tool.index, call, args });
  }

  setActions(actions: PanelAction[]) {
    this.actions = actions;
    this.schedule();
  }

  setStatus(status: PanelStatus, text: string) {
    this.status = status;
    this.statusText = text;
    this.schedule();
  }

  /** Brings the answer forward, unless it's already showing (then nothing moves). */
  reveal() {
    if (!this.panel.visible) this.panel.reveal(undefined, true);
  }

  /** Export… without the dialogs: writes `format` into `folder` (used by the integration tests). */
  async exportTo(format: ExportFormat, folder: vscode.Uri): Promise<string[]> {
    const files = await writeExport(format, folder, this.session(), await this.collect());
    return files.map((f) => f.fsPath);
  }

  /** The panel as a saved study session. The remaining section buttons are whatever buttons it shows now. */
  toSession(): Session {
    return {
      meta: {
        id: this.sessionId,
        title: this.title,
        kind: this.kind,
        created: this.created,
        updated: new Date().toISOString(),
        ai: this.aiName,
        code: this.code,
        reviewId: this.reviewId,
        remaining: this.actions.map((a) => a.id),
        tools: this.tools.saved,
        usage: this.usage,
      },
      markdown: this.markdown,
    };
  }

  /** Shows a saved session again: its answer and token usage (buttons are offered by whoever restores it). */
  restore({ meta, markdown }: Session) {
    Object.assign(this, { kind: meta.kind, created: meta.created, code: meta.code, reviewId: meta.reviewId, aiName: meta.ai });
    this.markdown = markdown;
    this.usage = [...meta.usage];
    this.tools.restore(meta.tools);
    this.setStatus("done", `Saved study session · ${meta.updated.slice(0, 10)}`);
  }

  private session(): SessionExport {
    const { rows, total } = usageView(this.usage);
    return { title: this.title, ai: this.aiName, date: new Date(), markdown: this.tools.expand(this.markdown), usage: { rows, total } };
  }

  /** Asks the page for the answer as drawn (diagrams are SVG only there). */
  private collect(): Promise<RenderedAnswer> {
    return new Promise((resolve) => {
      this.collecting.push(resolve);
      void this.panel.webview.postMessage({ type: "collect" });
    });
  }

  private receive(m: PageMessage) {
    switch (m.type) {
      case "ready":
        return this.flush();
      case "stop":
        return this.onStop();
      case "export":
        if (this.markdown) void exportSession(this.session(), () => this.collect());
        return;
      case "collected":
        this.collecting.splice(0).forEach((resolve) => resolve({ html: m.html, svgs: m.svgs, dark: m.dark }));
        return;
      case "copy":
        void vscode.env.clipboard.writeText(m.text).then(() => vscode.window.setStatusBarMessage("CodeStudy: copied", 2000));
        return;
      case "saveSvg":
        void saveDiagram(this.title, m.svg);
        return;
      case "open":
        return this.onOpen(m.target);
      case "action":
        if (this.status !== "running") void this.onAction(m.id);
        return;
      case "ask":
        if (this.status !== "running" && (m.question.trim() || m.makeLive)) void this.onAsk(m.section, m.question.trim(), !!m.makeLive);
        return;
      case "toolState":
      case "toolStep":
      case "toolStepOff":
      case "toolCursor":
        return this.tools.receive(m);
      case "length":
        if (RESPONSE_LENGTHS[m.length]) void setLength(RESPONSE_LENGTHS[m.length]);
        return;
      case "rendered":
        this.diagrams = m.diagrams;
        return;
    }
  }

  /** Updates are batched: many steps in quick succession become one message. */
  private schedule() {
    if (this.pending || this.disposed) return;
    this.pending = setTimeout(() => this.flush(), 100);
  }

  private flush() {
    clearTimeout(this.pending);
    this.pending = undefined;
    if (this.disposed) return;
    void this.panel.webview.postMessage({
      type: "update",
      status: this.status,
      statusText: this.statusText,
      steps: this.steps,
      blocks: renderBlocks(this.markdown),
      accent: currentAccent(),
      actions: this.actions,
      tools: this.tools.view(),
      length: RESPONSE_LENGTHS.indexOf(currentLength()),
      lengthLabels: RESPONSE_LENGTHS.map(lengthLabel),
      usage: usageView(this.usage),
    });
  }

  /** The page skeleton. Scripts run only with this page's nonce; answers are rendered without raw HTML. */
  private page(extensionUri: vscode.Uri): string {
    const web = this.panel.webview;
    const asset = (path: string) => web.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...path.split("/")));
    const nonce = randomBytes(16).toString("base64");
    const csp = `default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; font-src ${web.cspSource}; img-src ${web.cspSource} https: data:; script-src 'nonce-${nonce}'; worker-src blob:;`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${asset("dist/katex/katex.min.css")}">
<link rel="stylesheet" href="${asset("webview/answer.css")}">
<link rel="stylesheet" href="${asset("webview/tools/tools.css")}">
</head>
<body>
<header>
  <div class="brand">✦</div><div id="spin" class="spinner"></div><span id="status">Starting…</span>
  <a href="#usageBox" id="usageBadge" title="Tokens used by this panel (input + output); click for the details"></a>
  <label class="length" title="How long the next answers are (also in Settings: CodeStudy › AI › Response Length)">
    Length <input id="length" type="range" min="0" step="1"><span id="lengthLabel"></span>
  </label>
  <button id="export" title="Save this study session as Markdown, a web page or SVG diagrams" hidden>Export…</button>
  <button id="stop">Stop</button>
</header>
<details id="stepsBox" open><summary id="stepsTitle">Steps</summary><ol id="steps"></ol></details>
<details id="usageBox" hidden>
  <summary>Usage</summary>
  <table id="usage"><thead><tr><th>Run</th><th>Input tokens</th><th>From cache</th><th>Output tokens</th><th>≈ API cost</th></tr></thead><tbody></tbody></table>
  <p class="note">Input includes the AI tool's own instructions and tool list, which is most of it; cached input is
  much cheaper. The cost is what the run would cost at API prices. On a Claude subscription it counts toward your
  plan's limits instead of being billed.</p>
</details>
<main id="answer"></main>
<div id="actions"></div>
<script nonce="${nonce}" src="${asset("dist/mermaid/mermaid.min.js")}"></script>
${BLOCK_SCRIPTS.map((s) => `<script nonce="${nonce}" src="${asset(s)}"></script>`).join("\n")}
</body>
</html>`;
  }
}
