import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { ACCENT_SETTING, currentAccent } from "../settings.js";
import type { PlotSpec } from "./spec.js";

type PageMessage =
  | { type: "ready" }
  | { type: "open"; target: string }
  | { type: "plotted"; plot: string; series?: string[]; points?: number; error?: string };

/**
 * The Plotter: the AI's suggested plots, drawn by running its port across the x range in the page's sealed-off
 * worker (webview/shared/port.js), with sliders for the other inputs.
 */
export class PlotPanel {
  /** The most recent Plotter (read by the integration tests). */
  static last: PlotPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private state: { plot?: string; series?: string[]; points?: number; error?: string } = {};

  constructor(
    extensionUri: vscode.Uri,
    private readonly spec: PlotSpec,
    /** `path:line` of the original code, shown as a link. */
    source: string,
    onOpen: (target: string) => void,
  ) {
    this.panel = vscode.window.createWebviewPanel("codestudy.plot", `📈 ${spec.title}`, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, "webview")],
      retainContextWhenHidden: true,
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "ai.svg");
    this.panel.webview.html = this.page(extensionUri);
    const post = (message: object) => void this.panel.webview.postMessage(message);
    this.panel.webview.onDidReceiveMessage((m: PageMessage) => {
      if (m.type === "ready") post({ type: "spec", spec, source, accent: currentAccent() });
      if (m.type === "open") onOpen(m.target);
      if (m.type === "plotted") this.state = { plot: m.plot, series: m.series, points: m.points, error: m.error };
    });
    const configWatch = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(ACCENT_SETTING)) post({ type: "accent", accent: currentAccent() });
    });
    this.panel.onDidDispose(() => configWatch.dispose());
    PlotPanel.last = this;
  }

  /** What the Plotter shows (used by the integration tests). */
  snapshot() {
    return { title: this.spec.title, suggestions: this.spec.plots.map((p) => p.title), ...this.state };
  }

  /** Picks a suggested plot, as if clicked (used by the integration tests). */
  choose(index: number) {
    void this.panel.webview.postMessage({ type: "choose", index });
  }

  private page(extensionUri: vscode.Uri): string {
    const web = this.panel.webview;
    const asset = (file: string) => web.asWebviewUri(vscode.Uri.joinPath(extensionUri, "webview", file));
    const nonce = randomBytes(16).toString("base64");
    // worker-src blob: is what lets the page run the port; nothing else (no eval, no network) is allowed.
    const csp = `default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; worker-src blob:;`;
    const scripts = ["shared/ui.js", "shared/port.js", "shared/chart.js", "plot.js"];
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${asset("plot.css")}">
</head>
<body>
<header><div class="brand">📈</div><h1 id="title"></h1><a href="#" id="source" class="cite"></a></header>
<p class="warn">A simulation: these curves come from a JavaScript port the AI wrote, not your code.</p>
<div class="layout">
  <aside><h2>Suggested plots</h2><div id="suggestions"></div></aside>
  <main>
    <h3 id="plotTitle"></h3><p id="plotWhy"></p>
    <canvas id="chart" width="760" height="320"></canvas>
    <div class="toolbar"><div id="legend"></div><span style="flex:1"></span>
      <button id="keep" title="Keep the current curves, dashed, to compare after moving a slider">📌 Keep curve</button>
      <button id="clearKept">Clear kept</button></div>
    <p id="error" class="error"></p>
    <section id="sliders"><h2>Other inputs</h2><div id="sliderList"></div></section>
  </main>
</div>
<details><summary>What the port simplifies</summary><ul id="notes"></ul></details>
<details><summary>The port (JavaScript, written by the AI)</summary><pre id="port"></pre></details>
${scripts.map((s) => `<script nonce="${nonce}" src="${asset(s)}"></script>`).join("\n")}
</body>
</html>`;
  }
}
