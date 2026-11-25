import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import type { CodeSelection } from "../explain/prompts.js";
import { ACCENT_SETTING, currentAccent } from "../settings.js";
import { EditorStepper } from "./editorStepper.js";
import type { PlaygroundSpec } from "./spec.js";

/** Messages the page script (webview/playground.js) sends. */
type PageMessage =
  | { type: "ready" | "stepOff" }
  | { type: "open"; target: string }
  | { type: "computed"; outputs?: Record<string, unknown>; error?: string; steps?: number }
  | { type: "stepped"; index: number; line?: number }
  | { type: "step"; line?: number; note: string; values: Record<string, string> };

/**
 * Examples & Playground: worked examples and controls for the spec's inputs, the outputs, and a step-through of the
 * port's trace with the original code. The port runs in a Web Worker made by the page (webview/shared/port.js): no
 * DOM, no VS Code API, no network, and a one-second limit per run. "Step in editor" mirrors steps into the real file.
 */
export class PlaygroundPanel {
  /** The most recent Playground (read by the integration tests). */
  static last: PlaygroundPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly stepper: EditorStepper;
  private state: { outputs?: Record<string, unknown>; error?: string; steps?: number; step?: number; line?: number } = {};

  constructor(
    extensionUri: vscode.Uri,
    private readonly spec: PlaygroundSpec,
    /** The code the port was made from: shown for stepping, and its file is where "Step in editor" draws. */
    private readonly code: CodeSelection,
    onOpen: (target: string) => void,
  ) {
    this.panel = vscode.window.createWebviewPanel("codestudy.playground", `🧪 ${spec.title}`, vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, "webview")],
      retainContextWhenHidden: true,
    });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "ai.svg");
    this.panel.webview.html = this.page(extensionUri);
    this.stepper = new EditorStepper(extensionUri, code.path);
    const post = (message: object) => void this.panel.webview.postMessage(message);
    const link = `${code.path}:${code.startLine}`;
    this.panel.webview.onDidReceiveMessage((m: PageMessage) => {
      switch (m.type) {
        case "ready":
          return post({ type: "spec", spec, source: link, code: { text: code.code, startLine: code.startLine }, accent: currentAccent() });
        case "open":
          return onOpen(m.target);
        case "computed":
          return void (this.state = { ...this.state, outputs: m.outputs, error: m.error, steps: m.steps ?? 0 });
        case "stepped":
          return void (this.state = { ...this.state, step: m.index, line: m.line });
        case "step":
          return void this.stepper.show(m.line, m.values);
        case "stepOff":
          return this.stepper.clear();
      }
    });
    const configWatch = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(ACCENT_SETTING)) post({ type: "accent", accent: currentAccent() });
    });
    this.panel.onDidDispose(() => {
      configWatch.dispose();
      this.stepper.dispose();
    });
    PlaygroundPanel.last = this;
  }

  /** What the Playground shows (used by the integration tests). */
  snapshot() {
    return { title: this.spec.title, inputs: this.spec.inputs.map((i) => i.name), examples: this.spec.examples.map((e) => e.name), ...this.state };
  }

  /** Sets one control, as if the user moved it (used by the integration tests). */
  set(name: string, value: number | boolean | string) {
    void this.panel.webview.postMessage({ type: "set", name, value });
  }

  /** Goes to a step, as if the user stepped (used by the integration tests). */
  goTo(step: number) {
    void this.panel.webview.postMessage({ type: "goto", step });
  }

  private page(extensionUri: vscode.Uri): string {
    const web = this.panel.webview;
    const asset = (file: string) => web.asWebviewUri(vscode.Uri.joinPath(extensionUri, "webview", file));
    const nonce = randomBytes(16).toString("base64");
    // worker-src blob: is what lets the page run the port; nothing else (no eval, no network) is allowed.
    const csp = `default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; worker-src blob:;`;
    const scripts = ["shared/ui.js", "shared/port.js", "playground.js"];
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${asset("playground.css")}">
</head>
<body>
<header><div class="brand">🧪</div><h1 id="title"></h1><a href="#" id="source" class="cite"></a></header>
<p class="warn">A simulation: this runs a JavaScript port the AI wrote, not your code. Compare it with the original below.</p>
<h2>Examples</h2>
<section id="examples"></section>
<section class="grid">
  <div><h2>Inputs</h2><div id="inputs"></div></div>
  <div><h2>Outputs</h2><table id="outputs"></table><p id="error" class="error"></p></div>
</section>
<section id="stepBox">
  <h2>Step through</h2>
  <div class="stepbar">
    <button id="first" title="First step">⏮</button><button id="prev" title="Previous step (←)">◀</button>
    <input id="stepSlider" type="range" min="0" step="1">
    <button id="next" title="Next step (→)">▶</button><button id="last" title="Last step">⏭</button>
    <span id="stepLabel"></span>
    <label class="mirror" title="Show the current step and the values in the source file too"><input id="mirror" type="checkbox"> Step in editor</label>
  </div>
  <p id="stepNote"></p>
  <div class="stepgrid"><pre id="code"></pre><table id="vars"></table></div>
</section>
<details><summary>What the port simplifies</summary><ul id="notes"></ul></details>
<details><summary>The port (JavaScript, written by the AI)</summary><pre id="port"></pre></details>
${scripts.map((s) => `<script nonce="${nonce}" src="${asset(s)}"></script>`).join("\n")}
</body>
</html>`;
  }
}
