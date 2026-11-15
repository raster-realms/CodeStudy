import * as vscode from "vscode";
import MarkdownIt from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import { randomBytes } from "node:crypto";

export type PanelStatus = "running" | "done" | "error" | "stopped";

/** A button under the answer, e.g. "How it works". Clicking it calls the panel's action handler with its id. */
export interface PanelAction {
  id: string;
  label: string;
}

/** `path/to/file.ts:12` or `file.cpp:12-20` inside inline code becomes a link that opens the file. */
const CITATION = /^([\w.@\-]+(?:[\\/][\w.@\-]+)*\.\w+):(\d+)(?:-(\d+))?$/;

function createMarkdown() {
  // html: false, so nothing in Claude's answer can inject markup or scripts into the webview.
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
  md.use(markdownItKatex, { throwOnError: false });
  // ```mermaid blocks become diagrams (rendered in the webview by the bundled Mermaid, securityLevel "strict").
  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    if (tokens[idx].info.trim().split(/\s+/)[0] === "mermaid") {
      return `<pre class="mermaid">${md.utils.escapeHtml(tokens[idx].content)}</pre>`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };
  const defaultCode = md.renderer.rules.code_inline!;
  md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
    const m = CITATION.exec(tokens[idx].content.trim());
    if (!m) return defaultCode(tokens, idx, options, env, self);
    const target = md.utils.escapeHtml(`${m[1]}:${m[2]}`);
    return `<a href="#" class="cite" data-open="${target}"><code>${md.utils.escapeHtml(tokens[idx].content)}</code></a>`;
  };
  return md;
}

const md = createMarkdown();

/** A webview page that shows a Claude run: live steps, then the markdown answer. */
export class AnswerPanel {
  private readonly panel: vscode.WebviewPanel;
  private steps: string[] = [];
  private markdown = "";
  private actions: PanelAction[] = [];
  /** How many Mermaid diagrams the webview drew last time (for the tests). */
  private diagrams = 0;
  /** Set by whoever runs Claude into this panel; the Stop button calls it. */
  onStop: () => void = () => {};
  onAction: (id: string) => void | Promise<void> = () => {};
  private status: PanelStatus = "running";
  private statusText = "Claude is working…";
  private pending: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    extensionUri: vscode.Uri,
    title: string,
    private readonly onOpen: (target: string) => void,
  ) {
    const katexRoot = vscode.Uri.joinPath(extensionUri, "dist", "katex");
    const mermaidRoot = vscode.Uri.joinPath(extensionUri, "dist", "mermaid");
    this.panel = vscode.window.createWebviewPanel("codestudy.answer", title, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [katexRoot, mermaidRoot],
      retainContextWhenHidden: true,
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "ai.svg");
    const web = this.panel.webview;
    this.panel.webview.html = this.shell(
      web.asWebviewUri(vscode.Uri.joinPath(katexRoot, "katex.min.css")),
      web.asWebviewUri(vscode.Uri.joinPath(mermaidRoot, "mermaid.min.js")),
    );
    this.panel.webview.onDidReceiveMessage((m: { type: string; target?: string; id?: string; diagrams?: number }) => {
      if (m.type === "rendered") this.diagrams = m.diagrams ?? 0;
      if (m.type === "stop") this.onStop();
      if (m.type === "open" && m.target) this.onOpen(m.target);
      if (m.type === "ready") this.flush();
      if (m.type === "action" && m.id && this.status !== "running") this.onAction(m.id);
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.status === "running") this.onStop();
    });
  }

  /** What the panel shows (used by the integration tests). */
  snapshot() {
    return { status: this.status, statusText: this.statusText, steps: [...this.steps], markdown: this.markdown, actions: this.actions.map((a) => a.id), diagrams: this.diagrams };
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

  setActions(actions: PanelAction[]) {
    this.actions = actions;
    this.schedule();
  }

  get isOpen() {
    return !this.disposed;
  }

  reveal() {
    this.panel.reveal(undefined, true);
  }

  setStatus(status: PanelStatus, text: string) {
    this.status = status;
    this.statusText = text;
    this.schedule();
  }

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
      html: md.render(this.markdown),
      actions: this.actions,
    });
  }

  private shell(katexCss: vscode.Uri, mermaidJs: vscode.Uri): string {
    const nonce = randomBytes(16).toString("base64");
    const csp = this.panel.webview.cspSource;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp} 'unsafe-inline'; font-src ${csp}; img-src ${csp} https: data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${katexCss}">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground);
         background: var(--vscode-editor-background); padding: 0 24px 32px; line-height: 1.55; max-width: 900px; }
  header { position: sticky; top: 0; background: var(--vscode-editor-background); padding: 12px 0 8px;
           border-bottom: 1px solid var(--vscode-panel-border); display: flex; align-items: center; gap: 10px; z-index: 1; }
  #status { flex: 1; color: var(--vscode-descriptionForeground); }
  #status.error { color: var(--vscode-errorForeground); }
  .spinner { width: 12px; height: 12px; border: 2px solid var(--vscode-progressBar-background); border-right-color: transparent;
             border-radius: 50%; animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
           border: none; padding: 4px 12px; border-radius: 2px; cursor: pointer; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  #actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0 8px; }
  #actions:empty { display: none; }
  #actions button.more { padding: 7px 14px; border-radius: 16px; font-size: 0.95em; color: #fff; font-weight: 600;
    background: linear-gradient(135deg, #7c3aed, #db2777); box-shadow: 0 1px 6px rgba(124, 58, 237, 0.35);
    transition: transform 0.12s, box-shadow 0.12s, filter 0.12s; }
  #actions button.more:hover { transform: translateY(-1px); box-shadow: 0 3px 12px rgba(219, 39, 119, 0.45); filter: brightness(1.08); }
  #actions button.more:disabled { opacity: 0.45; cursor: default; transform: none; box-shadow: none; }
  .brand { width: 18px; height: 18px; border-radius: 50%; background: linear-gradient(135deg, #8b5cf6, #ec4899);
    display: grid; place-items: center; color: #fff; font-size: 11px; }
  details { margin: 12px 0; color: var(--vscode-descriptionForeground); }
  details ol { margin: 6px 0; padding-left: 22px; font-family: var(--vscode-editor-font-family); font-size: 0.92em; }
  #answer h1, #answer h2, #answer h3 { border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
  #answer code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background);
                 padding: 1px 4px; border-radius: 3px; }
  #answer pre { background: var(--vscode-textCodeBlock-background); padding: 10px 12px; overflow-x: auto; border-radius: 4px; }
  #answer pre code { background: none; padding: 0; }
  #answer table { border-collapse: collapse; } #answer td, #answer th { border: 1px solid var(--vscode-panel-border); padding: 4px 8px; }
  a { color: var(--vscode-textLink-foreground); } a.cite { text-decoration: none; }
  a.cite code { color: var(--vscode-textLink-foreground); }
  .katex-display { overflow-x: auto; overflow-y: hidden; }
  pre.mermaid { background: none; text-align: center; overflow-x: auto; }
</style>
</head>
<body>
<header><div class="brand">✦</div><div id="spin" class="spinner"></div><span id="status">Starting…</span><button id="stop">Stop</button></header>
<details id="stepsBox" open><summary id="stepsTitle">Steps</summary><ol id="steps"></ol></details>
<main id="answer"></main>
<div id="actions"></div>
<script nonce="${nonce}" src="${mermaidJs}"></script>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const dark = document.body.classList.contains("vscode-dark") || document.body.classList.contains("vscode-high-contrast");
  if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });
  let lastHtml = "";
  $("stop").addEventListener("click", () => vscode.postMessage({ type: "stop" }));
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a.cite");
    if (a) { e.preventDefault(); vscode.postMessage({ type: "open", target: a.dataset.open }); }
    const b = e.target.closest("button.more");
    if (b && !b.disabled) vscode.postMessage({ type: "action", id: b.dataset.id });
  });
  window.addEventListener("message", ({ data }) => {
    if (data.type !== "update") return;
    const running = data.status === "running";
    $("status").textContent = data.statusText;
    $("status").className = data.status === "error" ? "error" : "";
    $("spin").style.display = running ? "" : "none";
    $("stop").style.display = running ? "" : "none";
    const ol = $("steps");
    ol.replaceChildren(...data.steps.map((s) => { const li = document.createElement("li"); li.textContent = s; return li; }));
    $("stepsTitle").textContent = "Steps (" + data.steps.length + ")";
    if (!running && data.html) $("stepsBox").open = false;
    // Only re-render when the answer changed, so diagrams aren't redrawn on every step update.
    if (data.html !== lastHtml) {
      lastHtml = data.html;
      $("answer").innerHTML = data.html;
      if (window.mermaid && document.querySelector("pre.mermaid")) {
        mermaid.run({ querySelector: "pre.mermaid" })
          .catch((e) => console.error("mermaid", e))
          .finally(() => vscode.postMessage({ type: "rendered", diagrams: document.querySelectorAll("pre.mermaid svg").length }));
      }
    }
    $("actions").replaceChildren(...data.actions.map((a) => {
      const b = document.createElement("button");
      b.className = "more"; b.dataset.id = a.id; b.textContent = a.label; b.disabled = running;
      return b;
    }));
  });
  vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
  }
}
