import * as vscode from "vscode";
import type { ReviewThreadTarget } from "../../reviews/conversations.js";
import { randomBytes } from "node:crypto";
import { RESPONSE_LENGTHS, lengthLabel } from "../length.js";
import { ACCENT_SETTING, LENGTH_SETTING, currentAccent, currentLength, setLength } from "../settings.js";
import type { AiUsage } from "../providers/provider.js";
import type { Session, ToolLink } from "../../sessions/sessionFile.js";
import type { CodeSelection } from "../explain/prompts.js";
import type { TypedBlock } from "../notebook/blocks.js";
import { CELL_TYPES, cellType, fromLegacy, history, newCell, notebookMarkdown, type Cell, type CellStatus } from "../notebook/cells.js";
import { defaultProposals } from "../notebook/prompts.js";
import { renderCell } from "../notebook/render.js";
import type { Block } from "./blocks.js";
import type { SessionExport } from "./exportFormats.js";
import { exportSession, saveDiagram, writeExport, type ExportFormat, type RenderedAnswer } from "./exportSession.js";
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
  "dist/sim.js",
  "webview/shared/port.js",
  "webview/shared/chart.js",
  "webview/tools/playground.js",
  "webview/tools/plot.js",
  "webview/blocks/tool.js",
  "webview/zoom.js",
  "webview/answer.js",
];

/** A request to run a new cell at the end of the notebook. */
export interface RunRequest {
  type: string;
  question: string;
}

/** Messages the page script (webview/answer.js) sends. */
type PageMessage =
  | { type: "ready" | "stop" | "export" }
  | ({ type: "collected"; theme?: string; bodyClass?: string } & RenderedAnswer)
  | { type: "copy"; text: string }
  | { type: "saveSvg"; svg: string }
  | { type: "open"; target: string }
  | { type: "run"; cellType: string; question: string }
  | { type: "deleteCell"; id: string }
  | ToolMessage
  | { type: "length"; length: number }
  | { type: "rendered"; diagrams: number };

/**
 * A study session's page: a notebook of cells (docs/adr/0001-notebook-answers.md). Each cell is a question of a
 * given type and its output, drawn from typed blocks. Below the cells is the input box: pick a type, see its
 * proposals, ask. Cells can be run again, moved and deleted. The page itself is webview/answer.{css,js}; this class
 * holds the state and sends it as one "update" message.
 */
export class AnswerPanel {
  private readonly panel: vscode.WebviewPanel;
  private cells: Cell[] = [];
  /** What each cell's AI did ("Reading sorting.h"): the page shows them while the cell runs. */
  private steps = new Map<string, string[]>();
  /** Page blocks per cell, rendered once per change of the cell. */
  private rendered = new Map<string, { output: TypedBlock[]; blocks: Block[] }>();
  private proposals: Record<string, string[]> = {};
  /** The Playgrounds and Plotters in this notebook's cells. They keep working while other cells run. */
  private readonly tools: ToolHost;
  /** Tokens per run: one row per cell run. */
  private usage: UsageEntry[] = [];
  private status: PanelStatus = "running";
  private statusText = "Starting…";
  /** How many Mermaid diagrams the page drew last time (for the tests). */
  private diagrams = 0;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  /** Waiting for the page to report the notebook as drawn (for Export). */
  private collecting: ((r: RenderedAnswer) => void)[] = [];

  /** Every answer panel that's open, oldest first. */
  static readonly open = new Set<AnswerPanel>();

  /** Set by whoever runs the AI into this panel: the Stop button. */
  onStop: () => void = () => {};
  /** A cell to run, from the input box or a cell's Run again (set for every panel, notebook/commands.ts). */
  onRun: (req: RunRequest) => void | Promise<void> = () => {};

  /** The AI that wrote the answers, e.g. "Claude Code" (shown in exports). */
  aiName = "AI";
  /**
   * The AI conversation this notebook continues (AiRunRequest.conversation), once a run started one. Not saved: a
   * reopened notebook starts a new conversation, with the earlier cells summarised.
   */
  conversation: string | undefined;
  /** The cell types the conversation has answered, so follow-ups needn't spell their format out. */
  conversationKnows = new Set<string>();

  /** This panel's saved study session (sessions/): its id, what made it, and the code it's about. */
  readonly sessionId: string;
  kind = "answer";
  created = new Date().toISOString();
  /** The code the notebook is about: every cell works on it. */
  code: CodeSelection | undefined;
  reviewId: string | undefined;
  /** For a notebook about a review: the review thread its questions and answers are kept in (not a study session). */
  reviewThread: ReviewThreadTarget | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly title: string,
    private readonly onOpen: (target: string) => void,
    /** Reopening a saved session keeps its id, so further cells update the same file. */
    sessionId = `s-${randomBytes(6).toString("hex")}`,
  ) {
    this.sessionId = sessionId;
    AnswerPanel.open.add(this);
    this.tools = new ToolHost(extensionUri, (index, call, args) => void this.panel.webview.postMessage({ type: "toolCall", index, call, args }), () => this.panel.viewColumn);
    const roots = ["webview", "dist"].map((p) => vscode.Uri.joinPath(extensionUri, ...p.split("/")));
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
      AnswerPanel.open.delete(this);
      configWatch.dispose();
      this.tools.dispose();
      if (this.status === "running") this.onStop();
    });
  }

  // ---- Cells ----

  /** Adds a running cell at the end; returns it. */
  addCell(type: string, question: string): Cell {
    const cell = newCell(type, question);
    this.cells = [...this.cells, cell];
    this.schedule();
    return cell;
  }

  /** Adds finished cells at the end: a saved conversation's, or a teammate's new replies. */
  addCells(cells: Cell[]) {
    this.cells = [...this.cells, ...cells];
    this.schedule();
  }

  cell(id: string): Cell | undefined {
    return this.cells.find((c) => c.id === id);
  }

  cellStep(id: string, text: string) {
    this.steps.set(id, [...(this.steps.get(id) ?? []), text]);
    this.schedule();
  }

  /** Records the tokens one run used; the header and the Usage table show them. */
  cellUsage(id: string, usage: AiUsage) {
    const cell = this.cell(id);
    // A corrected answer took two runs.
    const before = cell?.usage;
    if (cell) {
      cell.usage = before
        ? {
            ...usage,
            inputTokens: before.inputTokens + usage.inputTokens,
            cacheReadTokens: before.cacheReadTokens + usage.cacheReadTokens,
            cacheWriteTokens: before.cacheWriteTokens + usage.cacheWriteTokens,
            outputTokens: before.outputTokens + usage.outputTokens,
            costUsd: usage.costUsd === undefined ? before.costUsd : (before.costUsd ?? 0) + usage.costUsd,
          }
        : usage;
    }
    const n = this.cells.findIndex((c) => c.id === id) + 1;
    this.usage.push({ title: `In [${n}] ${cell ? cellType(cell.type).label : ""}: ${cell?.question.slice(0, 50) ?? ""}`, usage });
    this.schedule();
  }

  /** What was sent to the AI for a cell (shown folded under it as "Sent to Claude"). */
  setCellSent(id: string, sent: { prompt: string; continued: boolean }) {
    const cell = this.cell(id);
    if (cell) cell.sent = sent;
    this.schedule();
  }

  /** A cell's answer (or the reason there isn't one, as text). */
  setCellOutput(id: string, output: TypedBlock[], status: CellStatus = "done") {
    const cell = this.cell(id);
    if (!cell) return;
    cell.output = output;
    cell.status = status;
    this.schedule();
  }

  /** A cell's live Playground or Plotter, after its `intro` (a line on what it does). */
  setCellTool(id: string, tool: ToolLink, intro: TypedBlock[]) {
    const marker = this.tools.add(tool);
    const index = Number(/(\d+)/.exec(marker)?.[1] ?? 0);
    this.setCellOutput(id, [...intro, { type: "tool", index }]);
  }

  deleteCell(id: string) {
    this.cells = this.cells.filter((c) => c.id !== id);
    this.rendered.delete(id);
    this.schedule();
  }

  /** The cells so far summarised, for the next cell's prompt. */
  history(): string {
    return history(this.cells);
  }

  /** Pins the code the notebook is about (the code an answer named, when nothing was pinned). */
  pin(code: CodeSelection) {
    this.code = code;
    this.schedule();
  }

  /** Each answer refreshes the proposed next questions per cell type. */
  setProposals(proposals: Record<string, string[]>) {
    this.proposals = { ...this.proposals, ...proposals };
    this.schedule();
  }

  /** Runs a cell as if typed into the input box (used by the integration tests too). */
  run(req: RunRequest) {
    return this.onRun(req);
  }

  /** The cell numbered `n` (1-based), for the integration tests. */
  cellAt(n: number): Cell | undefined {
    return this.cells[n - 1];
  }

  // ---- Tools ----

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

  // ---- Panel ----

  setStatus(status: PanelStatus, text: string) {
    this.status = status;
    this.statusText = text;
    this.schedule();
  }

  get running(): boolean {
    return this.status === "running";
  }

  /** Brings the panel forward, unless it's already showing (then nothing moves). */
  reveal() {
    if (!this.panel.visible) this.panel.reveal(undefined, true);
  }

  /** The cell types the input box offers: Change only in a notebook about a review. */
  private types() {
    return CELL_TYPES.filter((t) => t.pick && (this.reviewId || !t.reviewOnly));
  }

  /** What the panel shows (used by the integration tests). */
  snapshot() {
    const cells = this.cells.map((c, i) => ({
      n: i + 1,
      id: c.id,
      type: c.type,
      question: c.question,
      status: c.status,
      blocks: c.output.map((b) => b.type),
      output: c.output,
      steps: this.steps.get(c.id) ?? [],
      sent: c.sent,
    }));
    return {
      status: this.status,
      statusText: this.statusText,
      cells,
      proposals: this.proposals,
      pinned: this.code ? `${this.code.path}:${this.code.startLine}-${this.code.endLine}` : undefined,
      markdown: this.markdown(),
      diagrams: this.diagrams,
      usage: usageView(this.usage),
      tools: (this.tools.saved ?? []).map((t) => t.label),
      types: this.types().map((t) => t.id),
    };
  }

  /** Export… without the dialogs: writes `format` into `folder` (used by the integration tests). */
  async exportTo(format: ExportFormat, folder: vscode.Uri): Promise<string[]> {
    const files = await writeExport(format, folder, this.exported(), await this.collect());
    return files.map((f) => f.fsPath);
  }

  // ---- Sessions ----

  /** The notebook written out (the session file's body and the Markdown export). */
  private markdown(): string {
    return notebookMarkdown(this.cells, (i) => this.tools.summary(i));
  }

  /** The panel as a saved study session: its cells in the metadata, and written out as its body. */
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
        notebook: { version: 2, cells: this.cells.filter((c) => c.status !== "running"), proposals: this.proposals },
        tools: this.tools.saved,
        usage: this.usage,
      },
      markdown: this.markdown(),
    };
  }

  /** Shows a saved session again; one saved before notebooks opens with a cell per section. */
  restore({ meta, markdown }: Session) {
    Object.assign(this, { kind: meta.kind, created: meta.created, code: meta.code, reviewId: meta.reviewId, aiName: meta.ai });
    this.usage = [...meta.usage];
    this.tools.restore(meta.tools);
    if (meta.notebook?.version === 2) {
      this.cells = meta.notebook.cells;
      this.proposals = meta.notebook.proposals ?? {};
    } else {
      this.cells = fromLegacy(markdown, meta.title.replace(/^[^:]+:\s*/, ""), meta.kind);
    }
    this.setStatus("done", `Saved study session · ${meta.updated.slice(0, 10)}`);
  }

  private exported(): SessionExport {
    const { rows, total } = usageView(this.usage);
    return { title: this.title, ai: this.aiName, date: new Date(), markdown: this.markdown(), usage: { rows, total } };
  }

  /** The page's own stylesheets, for the exported web page. */
  private async pageCss(): Promise<string> {
    const files = ["webview/answer.css", "webview/notebook.css", "webview/tools/tools.css"];
    const texts = await Promise.all(
      files.map((f) => vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.extensionUri, f)).then((b) => Buffer.from(b).toString("utf8"), () => "")),
    );
    return texts.join("\n");
  }

  /** Asks the page for the notebook as drawn (diagrams are SVG only there). */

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
        if (this.cells.length) void exportSession(this.exported(), () => this.collect());
        return;
      case "collected": {
        const waiting = this.collecting.splice(0);
        void this.pageCss().then((css) => {
          const look = { theme: m.theme ?? "", bodyClass: m.bodyClass ?? "", css };
          waiting.forEach((resolve) => resolve({ html: m.html, svgs: m.svgs, dark: m.dark, look }));
        });
        return;
      }
      case "copy":
        void vscode.env.clipboard.writeText(m.text).then(() => vscode.window.setStatusBarMessage("CodeStudy: copied", 2000));
        return;
      case "saveSvg":
        void saveDiagram(this.title, m.svg);
        return;
      case "open":
        return this.onOpen(m.target);
      case "run":
        if (!this.running && m.question.trim()) void this.onRun({ type: m.cellType, question: m.question.trim() });
        return;
      case "deleteCell":
        if (this.cell(m.id)?.status !== "running") this.deleteCell(m.id);
        return;
      case "toolState":
      case "toolStep":
      case "toolStepOff":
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

  /** A cell's page blocks, rendered again only when its output changed. */
  private blocksOf(cell: Cell): Block[] {
    const cached = this.rendered.get(cell.id);
    if (cached?.output === cell.output) return cached.blocks;
    const blocks = renderCell(cell.id, cell.output);
    this.rendered.set(cell.id, { output: cell.output, blocks });
    return blocks;
  }

  private flush() {
    clearTimeout(this.pending);
    this.pending = undefined;
    if (this.disposed) return;
    const code = this.code;
    void this.panel.webview.postMessage({
      type: "update",
      status: this.status,
      statusText: this.statusText,
      accent: currentAccent(),
      length: RESPONSE_LENGTHS.indexOf(currentLength()),
      lengthLabels: RESPONSE_LENGTHS.map(lengthLabel),
      usage: usageView(this.usage),
      pinned: code ? { name: code.name ?? code.path.split("/").pop(), ref: `${code.path}:${code.startLine}-${code.endLine}`, open: `${code.path}:${code.startLine}` } : undefined,
      cells: this.cells.map((c, i) => {
        const t = cellType(c.type);
        return { id: c.id, n: i + 1, type: c.type, label: t.label, icon: t.icon, question: c.question, status: c.status, steps: this.steps.get(c.id) ?? [], blocks: this.blocksOf(c), sent: c.sent, ai: this.aiName };
      }),
      types: this.types(),
      proposals: { ...defaultProposals(!!code, !!this.reviewId), ...this.proposals },
      tools: this.tools.view(),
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
<link rel="stylesheet" href="${asset("webview/notebook.css")}">
<link rel="stylesheet" href="${asset("webview/tools/tools.css")}">
</head>
<body>
<header>
  <div class="brand">✦</div><div id="spin" class="spinner"></div><span id="status">Starting…</span>
  <a href="#usageBox" id="usageBadge" title="Tokens used by this notebook (input + output); click for the details"></a>
  <label class="length" title="How long the next answers are (also in Settings: CodeStudy › AI › Response Length)">
    Length <input id="length" type="range" min="0" step="1"><span id="lengthLabel"></span>
  </label>
  <button id="export" title="Save this notebook as Markdown, a web page or SVG diagrams" hidden>Export…</button>
  <button id="stop">Stop</button>
</header>
<details id="usageBox" hidden>
  <summary>Usage</summary>
  <table id="usage"><thead><tr><th>Run</th><th>Input tokens</th><th>From cache</th><th>Output tokens</th><th>≈ API cost</th></tr></thead><tbody></tbody></table>
  <p class="note">Input includes the AI tool's own instructions and tool list, which is most of it; cached input is
  much cheaper. The cost is what the run would cost at API prices. On a Claude subscription it counts toward your
  plan's limits instead of being billed.</p>
</details>
<div id="pinned" hidden></div>
<main id="cells"></main>
<form id="composer">
  <div id="types"></div>
  <div id="proposals"></div>
  <div class="row"><textarea id="question" rows="2" placeholder="Ask about this code…"></textarea><button id="send" type="submit" title="Run (Enter; Shift+Enter for a new line)">Run</button></div>
</form>
<script nonce="${nonce}" src="${asset("dist/mermaid/mermaid.min.js")}"></script>
${BLOCK_SCRIPTS.map((s) => `<script nonce="${nonce}" src="${asset(s)}"></script>`).join("\n")}
</body>
</html>`;
  }
}
