// The answer panel's page script (src/ai/panel/answerPanel.ts). It only draws what the extension sends in "update"
// messages and reports clicks back; all state lives in the extension.
// @ts-check
/* global acquireVsCodeApi, mermaid */

const vscode = acquireVsCodeApi();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

const dark = document.body.classList.contains("vscode-dark") || document.body.classList.contains("vscode-high-contrast");
if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });

/** @type {string[]} */
let lengthLabels = [];

/** What block toolbars can do: talk to the extension, and open the close-up view. */
const blockApi = {
  post: (/** @type {object} */ message) => vscode.postMessage(message),
  zoom: (/** @type {Element} */ el) => window.CodeStudyZoom?.open(el),
};

// ---- Clicks → extension ----

$("stop").addEventListener("click", () => vscode.postMessage({ type: "stop" }));
$("export").addEventListener("click", () => vscode.postMessage({ type: "export" }));
$("length").addEventListener("input", () => ($("lengthLabel").textContent = lengthLabels[$("length").value] ?? ""));
$("length").addEventListener("change", () => vscode.postMessage({ type: "length", length: Number($("length").value) }));
document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const cite = target.closest("a.cite");
  if (cite) {
    e.preventDefault();
    vscode.postMessage({ type: "open", target: /** @type {HTMLElement} */ (cite).dataset.open });
  }
  const button = /** @type {HTMLButtonElement | null} */ (target.closest("button.more"));
  if (button && !button.disabled) vscode.postMessage({ type: "action", id: button.dataset.id });
});

// ---- Extension → page ----

window.addEventListener("message", ({ data }) => {
  if (data.type === "collect") return collectForExport();
  if (data.type !== "update") return;
  const running = data.status === "running";
  for (const [k, v] of Object.entries(data.accent ?? {})) document.documentElement.style.setProperty(`--cs-${k}`, String(v));
  $("export").hidden = running || !data.blocks.length;

  lengthLabels = data.lengthLabels;
  $("length").max = String(lengthLabels.length - 1);
  $("length").value = data.length;
  $("lengthLabel").textContent = lengthLabels[data.length];

  $("status").textContent = data.statusText;
  $("status").className = data.status === "error" ? "error" : "";
  $("spin").style.display = running ? "" : "none";
  $("stop").style.display = running ? "" : "none";

  drawUsage(data.usage);

  $("steps").replaceChildren(...data.steps.map((/** @type {string} */ s) => Object.assign(document.createElement("li"), { textContent: s })));
  $("stepsTitle").textContent = `Steps (${data.steps.length})`;
  if (!running && data.blocks.length) $("stepsBox").open = false;

  drawBlocks(data.blocks);

  $("actions").replaceChildren(
    ...data.actions.map((/** @type {{id: string, label: string}} */ a) => {
      const b = Object.assign(document.createElement("button"), { className: "more", textContent: a.label, disabled: running });
      b.dataset.id = a.id; // dataset can't be assigned as a whole
      return b;
    }),
  );
});

/**
 * Draws the answer's blocks through the block registry. A block whose key is unchanged keeps its element, so a
 * diagram isn't redrawn when a section is added below it.
 */
function drawBlocks(/** @type {any[]} */ blocks) {
  const answer = $("answer");
  const existing = new Map([...answer.children].map((el) => [/** @type {HTMLElement} */ (el).dataset.key, el]));
  const next = blocks.map((b) => existing.get(b.key) ?? window.CodeStudyBlocks.create(b, blockApi));
  if (next.length === answer.children.length && next.every((el, i) => el === answer.children[i])) return;
  answer.replaceChildren(...next);
  drawDiagrams();
}

/** For Export: the answer as drawn (diagrams are SVG only here), without toolbars, each diagram on its own, and the theme. */
function collectForExport() {
  const answer = /** @type {HTMLElement} */ ($("answer").cloneNode(true));
  answer.querySelectorAll(".block-tools, .block-lang").forEach((el) => el.remove());
  const svgs = [...answer.querySelectorAll("pre.mermaid svg")].map((svg) => {
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    return svg.outerHTML;
  });
  vscode.postMessage({ type: "collected", html: answer.innerHTML, svgs, dark });
}

/** The header badge and the Usage table: one row per run, plus a total when there's more than one. */
function drawUsage(/** @type {{badge: string, rows: any[], total?: any}} */ usage) {
  $("usageBadge").textContent = usage.badge;
  $("usageBox").hidden = !usage.rows.length;
  const tr = (/** @type {any} */ r, /** @type {string} */ cls = "") => {
    const row = el("tr", { className: cls });
    row.append(...[r.title, r.input, r.cached, r.output, r.cost].map((t) => el("td", { textContent: t })));
    return row;
  };
  $("usage").tBodies[0].replaceChildren(...usage.rows.map((r) => tr(r)), ...(usage.total ? [tr(usage.total, "total")] : []));
}

const el = (/** @type {string} */ tag, props = {}) => Object.assign(document.createElement(tag), props);

/** Draws diagrams not drawn yet, then reports how many diagrams exist (the integration tests check it). */
function drawDiagrams() {
  const pending = [...document.querySelectorAll("pre.mermaid:not([data-processed])")];
  if (!window.mermaid || !pending.length) return;
  mermaid
    .run({ nodes: pending })
    .catch((/** @type {unknown} */ e) => console.error("mermaid", e))
    .finally(() => vscode.postMessage({ type: "rendered", diagrams: document.querySelectorAll("pre.mermaid svg").length }));
}

vscode.postMessage({ type: "ready" });
