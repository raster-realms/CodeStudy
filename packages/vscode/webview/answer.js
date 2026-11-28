// The notebook page (src/ai/panel/answerPanel.ts): cells of questions and answers, like Mathematica's, and the input
// box below them. It only draws what the extension sends in "update" messages and reports clicks back; all state
// lives in the extension, except what's local to the page: which cells are folded, and the input.
// @ts-check
/* global acquireVsCodeApi, mermaid */

const vscode = acquireVsCodeApi();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
const el = (/** @type {string} */ tag, props = {}) => Object.assign(document.createElement(tag), props);

const dark = document.body.classList.contains("vscode-dark") || document.body.classList.contains("vscode-high-contrast");
if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });

/** @type {string[]} */ let lengthLabels = [];
/** The live tools (Playgrounds, Plotters) in the cells, as the extension sent them. */
/** @type {any[]} */ let tools = [];
/** @type {{id: string, label: string, icon: string}[]} */ let types = [];
/** @type {Record<string, string[]>} */ let proposals = {};
let lastAccent = "";
let running = false;
/** The cell type picked in the input box. */
let picked = "chat";
let drawnOnce = false;

/** What block toolbars can do: talk to the extension, and open the close-up view. */
const blockApi = {
  post: (/** @type {object} */ message) => vscode.postMessage(message),
  zoom: (/** @type {Element} */ e) => window.CodeStudyZoom?.open(e),
};

// ---- Header ----

$("stop").addEventListener("click", () => vscode.postMessage({ type: "stop" }));
$("export").addEventListener("click", () => vscode.postMessage({ type: "export" }));
$("length").addEventListener("input", () => ($("lengthLabel").textContent = lengthLabels[$("length").value] ?? ""));
$("length").addEventListener("change", () => vscode.postMessage({ type: "length", length: Number($("length").value) }));

// ---- Clicks anywhere: references, quick replies ----

document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const cite = /** @type {HTMLElement | null} */ (target.closest("a.cite"));
  if (cite) {
    e.preventDefault();
    vscode.postMessage({ type: "open", target: cite.dataset.open });
    return;
  }
  // The AI asked back: a quick reply runs as the next Chat cell.
  const reply = /** @type {HTMLElement | null} */ (target.closest("button.reply"));
  if (reply && !running) run("chat", reply.dataset.reply ?? "");
});

/** Asks the extension to run a new cell at the end of the notebook. */
function run(/** @type {string} */ type, /** @type {string} */ question) {
  if (!question.trim() || running) return;
  vscode.postMessage({ type: "run", cellType: type, question: question.trim() });
}

// ---- The input box ----

const question = /** @type {HTMLTextAreaElement} */ ($("question"));

$("composer").addEventListener("submit", (/** @type {Event} */ e) => {
  e.preventDefault();
  // "/math How is the angle held?" picks the type in the text.
  const m = /^\/(\w+)\s+([\s\S]*)$/.exec(question.value.trim());
  const typed = m && types.find((t) => t.id === m[1] || t.label.toLowerCase().startsWith(m[1].toLowerCase()));
  run(typed ? typed.id : picked, typed ? m[2] : question.value);
  question.value = "";
});
question.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
  if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), $("composer").requestSubmit());
});

function drawComposer() {
  $("types").replaceChildren(
    ...types.map((t) => {
      const b = el("button", { type: "button", className: `type${t.id === picked ? " on" : ""}`, textContent: `${t.icon} ${t.label}` });
      b.addEventListener("click", () => ((picked = t.id), drawComposer(), question.focus()));
      return b;
    }),
  );
  const label = types.find((t) => t.id === picked)?.label ?? "Chat";
  $("proposals").replaceChildren(
    ...(proposals[picked] ?? []).map((p) => {
      const b = el("button", { type: "button", className: "proposal", textContent: p, title: "Run it (Alt+click to edit first)" });
      b.addEventListener("click", (/** @type {MouseEvent} */ e) => {
        if (e.altKey) return void ((question.value = p), question.focus());
        run(picked, p);
      });
      return b;
    }),
  );
  question.placeholder = picked === "chat" ? "Ask about this code…" : `Ask for ${label.toLowerCase()}…`;
  for (const c of [$("send"), question]) c.disabled = running;
  $("composer").classList.toggle("busy", running);
}

// ---- Extension → page ----

window.addEventListener("message", ({ data }) => {
  if (data.type === "collect") return collectForExport();
  if (data.type === "toolCall") return window.CodeStudyToolHost.call(data);
  if (data.type !== "update") return;
  running = data.status === "running";
  const accent = JSON.stringify(data.accent ?? {});
  for (const [k, v] of Object.entries(data.accent ?? {})) document.documentElement.style.setProperty(`--cs-${k}`, String(v));
  if (accent !== lastAccent && lastAccent) window.CodeStudyToolHost.refreshAll();
  lastAccent = accent;

  lengthLabels = data.lengthLabels;
  $("length").max = String(lengthLabels.length - 1);
  $("length").value = data.length;
  $("lengthLabel").textContent = lengthLabels[data.length];
  $("status").textContent = data.statusText;
  $("status").className = data.status === "error" ? "error" : "";
  $("spin").style.display = running ? "" : "none";
  $("stop").style.display = running ? "" : "none";
  $("export").hidden = running || !data.cells.length;
  drawUsage(data.usage);
  drawPinned(data.pinned);

  tools = data.tools ?? [];
  window.CodeStudyToolHost.setTools(tools);
  types = data.types;
  proposals = data.proposals ?? {};
  drawCells(data.cells);
  drawComposer();
});

function drawPinned(/** @type {{name: string, ref: string, open: string} | undefined} */ pinned) {
  $("pinned").hidden = !pinned;
  if (!pinned) return;
  const link = el("a", { href: "#", className: "cite chip", textContent: pinned.ref, title: "Open it" });
  link.dataset.open = pinned.open;
  $("pinned").replaceChildren(el("span", { className: "pin", textContent: "📌 About" }), el("code", { textContent: pinned.name }), link);
}

// ---- Cells ----

/**
 * Draws the cells. A cell, and each block in it, keeps its element while its key is the same, so a cell's diagram
 * isn't redrawn, a Playground keeps running, and folding stays as it was when other cells change.
 */
function drawCells(/** @type {any[]} */ cells) {
  const box = $("cells");
  /** @type {Map<string, HTMLElement>} */
  const existing = new Map([...box.children].map((c) => [/** @type {HTMLElement} */ (c).dataset.cell ?? "", /** @type {HTMLElement} */ (c)]));
  /** @type {HTMLElement | undefined} */ let added;
  const els = cells.map((c) => {
    let cellEl = existing.get(c.id);
    if (!cellEl) (cellEl = newCell(c.id)), (added ??= cellEl);
    fillCell(cellEl, c);
    return cellEl;
  });
  sameChildren(box, els);
  drawDiagrams();
  if (added && drawnOnce) added.scrollIntoView({ behavior: "smooth", block: "start" });
  drawnOnce = true;
}

function newCell(/** @type {string} */ id) {
  const cell = el("section", { className: "cell" });
  cell.dataset.cell = id;
  cell.innerHTML = `
<div class="cell-in">
  <span class="cell-n"></span><span class="cell-tag"></span><span class="cell-q"></span>
  <span class="cell-tools">
    <button type="button" data-act="fold" title="Fold the answer">▾</button>
    <button type="button" data-act="delete" title="Delete this cell">✕</button>
  </span>
</div>
<div class="cell-out"><span class="cell-on"></span><ol class="cell-steps"></ol><div class="cell-blocks"></div>
<details class="cell-sent" hidden><summary></summary><pre></pre></details></div>`;
  cell.querySelector(".cell-tools")?.addEventListener("click", (e) => {
    const act = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.act;
    if (act) cellAction(cell, act);
  });
  return cell;
}

function cellAction(/** @type {HTMLElement} */ cell, /** @type {string} */ act) {
  if (act === "fold") return void cell.classList.toggle("folded");
  if (act === "delete" && !running) vscode.postMessage({ type: "deleteCell", id: cell.dataset.cell ?? "" });
}

/** Puts a cell's data into its element: the input line, and the steps while it runs or its answer's blocks. */
function fillCell(/** @type {HTMLElement} */ cell, /** @type {any} */ c) {
  /** @type {any} */ (cell).data = c;
  const q = (/** @type {string} */ s) => /** @type {HTMLElement} */ (cell.querySelector(s));
  q(".cell-n").textContent = `In [${c.n}]`;
  q(".cell-tag").textContent = `${c.icon} ${c.label}`;
  q(".cell-tag").dataset.type = c.type;
  q(".cell-q").textContent = c.question;
  q(".cell-on").textContent = `Out [${c.n}]`;
  cell.classList.toggle("running", c.status === "running");
  cell.classList.toggle("failed", c.status === "error");
  cell.querySelectorAll(".cell-tools button").forEach((b) => {
    const act = /** @type {HTMLElement} */ (b).dataset.act;
    /** @type {HTMLButtonElement} */ (b).disabled = running && act !== "fold";
  });
  q(".cell-steps").replaceChildren(...(c.status === "running" ? c.steps : []).map((/** @type {string} */ s) => el("li", { textContent: s })));
  drawBlocks(q(".cell-blocks"), c.blocks);
  // Exactly what went to the AI, so a distorted question shows.
  const sent = q(".cell-sent");
  sent.hidden = !c.sent;
  if (c.sent) {
    const who = /claude/i.test(c.ai ?? "") ? "Claude" : "the AI";
    q(".cell-sent summary").textContent = `Sent to ${who}${c.sent.continued ? " · continuing the conversation" : " · new conversation"}`;
    if (q(".cell-sent pre").textContent !== c.sent.prompt) q(".cell-sent pre").textContent = c.sent.prompt;
  }
}

/** Draws a cell's blocks through the block registry, keeping the element of every block whose key is unchanged. */
function drawBlocks(/** @type {HTMLElement} */ box, /** @type {any[]} */ blocks) {
  /** @type {Map<string, Element>} */
  const existing = new Map([...box.children].map((b) => [/** @type {HTMLElement} */ (b).dataset.key ?? "", b]));
  sameChildren(box, blocks.map((b) => /** @type {HTMLElement} */ (existing.get(b.key) ?? window.CodeStudyBlocks.create(b, blockApi))));
}

/** Makes `parent`'s children exactly `children`, moving nothing if they already are. Returns whether it changed them. */
function sameChildren(/** @type {HTMLElement} */ parent, /** @type {HTMLElement[]} */ children) {
  if (children.length === parent.children.length && children.every((c, i) => c === parent.children[i])) return false;
  parent.replaceChildren(...children);
  return true;
}

// ---- Export, usage, diagrams ----

/**
 * For Export: the notebook as drawn (diagrams are SVG only here), every cell unfolded, without buttons, each live tool
 * replaced by its written summary, each diagram on its own, and the theme.
 */
function collectForExport() {
  const cells = /** @type {HTMLElement} */ ($("cells").cloneNode(true));
  cells.querySelectorAll(".block-tools, .block-lang, .cell-tools, .cell-steps, .cell-sent, button.reply").forEach((e) => e.remove());
  cells.querySelectorAll(".folded").forEach((e) => e.classList.remove("folded"));
  cells.querySelectorAll("details").forEach((d) => d.setAttribute("open", ""));
  // Live tools become their written summary; a Plotter keeps its chart as drawn, as an image (a copy's canvas is blank).
  const liveTools = [...$("cells").querySelectorAll(".block-tool")];
  cells.querySelectorAll(".block-tool").forEach((e, i) => {
    const index = Number(/** @type {HTMLElement} */ (e).querySelector(".block-body")?.dataset.index ?? -1);
    e.innerHTML = tools[index]?.summaryHtml ?? "";
    const chart = /** @type {HTMLCanvasElement | null} */ (liveTools[i]?.querySelector("canvas.chart"));
    if (chart && !chart.closest("[hidden]") && chart.offsetWidth) {
      e.append(el("img", { className: "chart-image", src: chart.toDataURL("image/png"), alt: "The plot as drawn" }));
    }
  });
  const svgs = [...cells.querySelectorAll("pre.mermaid svg")].map((svg) => {
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    return svg.outerHTML;
  });
  // The theme's colours and fonts (VS Code sets them as variables on <html>), so the page's own styles work outside it.
  const theme = document.documentElement.getAttribute("style") ?? "";
  vscode.postMessage({ type: "collected", html: cells.innerHTML, svgs, dark, theme, bodyClass: document.body.className });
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

/** Draws diagrams not drawn yet, then reports how many diagrams exist, whenever that changes (the tests check it). */
let reportedDiagrams = -1;
function drawDiagrams() {
  const report = () => {
    const n = document.querySelectorAll("pre.mermaid svg").length;
    if (n !== reportedDiagrams) vscode.postMessage({ type: "rendered", diagrams: (reportedDiagrams = n) });
  };
  const pending = [...document.querySelectorAll("pre.mermaid:not([data-processed])")];
  if (!window.mermaid || !pending.length) return report();
  mermaid
    .run({ nodes: pending })
    .catch((/** @type {unknown} */ e) => console.error("mermaid", e))
    .finally(report);
}

vscode.postMessage({ type: "ready" });
