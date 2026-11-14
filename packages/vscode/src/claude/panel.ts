import * as vscode from "vscode";
import MarkdownIt from "markdown-it";
import markdownItKatex from "@vscode/markdown-it-katex";
import { randomBytes } from "node:crypto";

export type PanelStatus = "running" | "done" | "error" | "stopped";

/** `path/to/file.ts:12` or `file.cpp:12-20` inside inline code becomes a link that opens the file. */
const CITATION = /^([\w.@\-]+(?:[\\/][\w.@\-]+)*\.\w+):(\d+)(?:-(\d+))?$/;

function createMarkdown() {
  // html: false, so nothing in Claude's answer can inject markup or scripts into the webview.
  const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
  md.use(markdownItKatex, { throwOnError: false });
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
  private status: PanelStatus = "running";
  private statusText = "Claude is working…";
  private pending: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    extensionUri: vscode.Uri,
    title: string,
    private readonly onStop: () => void,
    private readonly onOpen: (target: string) => void,
  ) {
    const katexRoot = vscode.Uri.joinPath(extensionUri, "dist", "katex");
    this.panel = vscode.window.createWebviewPanel("codestudy.answer", title, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [katexRoot],
      retainContextWhenHidden: true,
    });
    this.panel.webview.html = this.shell(this.panel.webview.asWebviewUri(vscode.Uri.joinPath(katexRoot, "katex.min.css")));
    this.panel.webview.onDidReceiveMessage((m: { type: string; target?: string }) => {
      if (m.type === "stop") this.onStop();
      if (m.type === "open" && m.target) this.onOpen(m.target);
      if (m.type === "ready") this.flush();
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.status === "running") this.onStop();
    });
  }

  /** What the panel shows (used by the integration tests). */
  snapshot() {
    return { status: this.status, statusText: this.statusText, steps: [...this.steps], markdown: this.markdown };
  }

  addStep(text: string) {
    this.steps.push(text);
    this.schedule();
  }

  setMarkdown(markdown: string) {
    this.markdown = markdown;
    this.schedule();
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
    });
  }

  private shell(katexCss: vscode.Uri): string {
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
</style>
</head>
<body>
<header><div id="spin" class="spinner"></div><span id="status">Starting…</span><button id="stop">Stop</button></header>
<details id="stepsBox" open><summary id="stepsTitle">Steps</summary><ol id="steps"></ol></details>
<main id="answer"></main>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  $("stop").addEventListener("click", () => vscode.postMessage({ type: "stop" }));
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a.cite");
    if (a) { e.preventDefault(); vscode.postMessage({ type: "open", target: a.dataset.open }); }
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
    $("answer").innerHTML = data.html;
  });
  vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
  }
}
