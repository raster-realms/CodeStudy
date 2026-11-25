// The Examples & Playground page (src/ai/playground/playgroundPanel.ts). Load a worked example or set inputs; the
// AI's port runs in a sealed-off worker (shared/port.js) and records each step; step through them like a debugger:
// the current line is marked in the code, each executed line shows its values inline, and the variables are listed.
// @ts-check
/* global acquireVsCodeApi */

const vscode = acquireVsCodeApi();
const { $, el, round, applyAccent, buildControls, syncControls } = window.CodeStudyUi;

/** @type {any} */ let spec;
/** @type {{text: string, startLine: number}} */ let source = { text: "", startLine: 1 };
/** @type {Record<string, any>} */ const values = {};
/** @type {ReturnType<typeof window.CodeStudyPort.create>} */ let port;

/** @typedef {{ line?: number, note: string, vars: Record<string, any> }} Step */
/** @type {Step[]} */ let steps = [];
let current = 0;
let mirror = false;

// ---- Running the port ----

let runSeq = 0;
async function run() {
  const seq = ++runSeq;
  try {
    const [res] = await port.compute([{ ...values }]);
    if (seq !== runSeq) return; // a newer slider position is already being computed
    if (!res.ok) throw new Error(res.error);
    $("error").textContent = "";
    $("outputs").replaceChildren(
      ...spec.outputs.map((/** @type {any} */ o) => {
        const v = res.out[o.name];
        const tr = el("tr");
        tr.append(el("td", { textContent: o.label }), el("td", { className: "value", textContent: `${v === undefined ? "—" : round(v)}${o.unit ? " " + o.unit : ""}` }));
        return tr;
      }),
    );
    steps = (Array.isArray(res.out.trace) ? res.out.trace : []).map(toStep);
    vscode.postMessage({ type: "computed", outputs: res.out, steps: steps.length });
    goTo(Math.min(current, Math.max(0, steps.length - 1)));
  } catch (e) {
    if (seq !== runSeq) return;
    const message = String(/** @type {Error} */ (e).message);
    $("error").textContent = message;
    steps = [];
    goTo(0);
    vscode.postMessage({ type: "computed", error: message });
  }
}

/** A trace entry as a step: older ports trace plain strings. */
const toStep = (/** @type {any} */ t) =>
  typeof t === "string" ? { note: t, vars: {} } : { line: Number.isInteger(t?.line) ? t.line : undefined, note: String(t?.note ?? ""), vars: t?.vars ?? {} };

// ---- Stepping ----

/** The latest value of each variable after `upTo` steps, and which ones the current step changed. */
function variablesAt(/** @type {number} */ upTo) {
  /** @type {Record<string, any>} */ const vars = {};
  for (let i = 0; i <= upTo && i < steps.length; i++) Object.assign(vars, steps[i].vars);
  return vars;
}

/** For each executed line up to the current step, its values as "a = 1, b = 2" (what the code view and editor show). */
function inlineValues() {
  /** @type {Record<number, Record<string, any>>} */ const byLine = {};
  for (let i = 0; i <= current && i < steps.length; i++) {
    const s = steps[i];
    if (s.line !== undefined && Object.keys(s.vars).length) byLine[s.line] = { ...byLine[s.line], ...s.vars };
  }
  return Object.fromEntries(Object.entries(byLine).map(([line, vars]) => [line, Object.entries(vars).map(([k, v]) => `${k} = ${fmt(v)}`).join(", ")]));
}

const fmt = (/** @type {any} */ v) => (typeof v === "string" ? JSON.stringify(v) : String(round(v)));

function goTo(/** @type {number} */ index) {
  current = Math.max(0, Math.min(index, steps.length - 1));
  const step = steps[current];
  const has = steps.length > 0;
  $("stepBox").classList.toggle("empty", !has);
  $("stepSlider").max = String(Math.max(0, steps.length - 1));
  $("stepSlider").value = String(current);
  $("stepLabel").textContent = has ? `Step ${current + 1} of ${steps.length}` : "No steps recorded";
  $("stepNote").textContent = step?.note ?? "";
  drawCode(step?.line, inlineValues());
  drawVariables(step);
  vscode.postMessage({ type: "stepped", index: current, line: step?.line });
  if (mirror) vscode.postMessage({ type: "step", line: step?.line, note: step?.note ?? "", values: inlineValues() });
}

/** The original code with line numbers, an arrow on the current line, and inline values after executed lines. */
function drawCode(/** @type {number | undefined} */ line, /** @type {Record<string, string>} */ inline) {
  const lines = source.text.split(/\r?\n/);
  $("code").replaceChildren(
    ...lines.map((text, i) => {
      const n = source.startLine + i;
      const row = el("div", { className: `code-line${n === line ? " current" : ""}` });
      row.append(el("span", { className: "gutter", textContent: n === line ? "▶" : "" }), el("span", { className: "num", textContent: String(n) }), el("span", { className: "text", textContent: text || " " }));
      if (inline[n]) row.append(el("span", { className: "inline-value", textContent: `  ${inline[n]}` }));
      return row;
    }),
  );
  document.querySelector(".code-line.current")?.scrollIntoView({ block: "nearest" });
}

function drawVariables(/** @type {Step | undefined} */ step) {
  const vars = variablesAt(current);
  $("vars").replaceChildren(
    ...Object.entries(vars).map(([k, v]) => {
      const tr = el("tr", { className: step && k in step.vars ? "changed" : "" });
      tr.append(el("td", { textContent: k }), el("td", { className: "value", textContent: fmt(v) }));
      return tr;
    }),
  );
}

// ---- Examples, inputs, setup ----

function loadExample(/** @type {any} */ example) {
  Object.assign(values, example.values);
  syncControls($("inputs"), spec.inputs, values);
  document.querySelectorAll(".example").forEach((b) => b.classList.toggle("active", /** @type {HTMLElement} */ (b).dataset.name === example.name));
  current = 0;
  void run();
}

function load(/** @type {any} */ s, /** @type {string} */ link, /** @type {{text: string, startLine: number}} */ code) {
  spec = s;
  source = code;
  $("title").textContent = spec.title;
  $("source").textContent = `original: ${link}`;
  $("source").onclick = (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: "open", target: link }));
  $("port").textContent = spec.code;
  $("notes").replaceChildren(...spec.notes.map((/** @type {string} */ n) => el("li", { textContent: n })));
  $("examples").replaceChildren(
    ...spec.examples.map((/** @type {any} */ ex) => {
      const card = el("button", { className: "example" });
      card.dataset.name = ex.name;
      card.append(el("strong", { textContent: ex.name }), ex.kind ? el("span", { className: `kind ${ex.kind}`, textContent: ex.kind }) : "");
      if (ex.description) card.append(el("span", { className: "desc", textContent: ex.description }));
      if (ex.expected) card.append(el("span", { className: "expected", textContent: `→ ${ex.expected}` }));
      card.onclick = () => loadExample(ex);
      return card;
    }),
  );
  port = window.CodeStudyPort.create(spec.code);
  buildControls($("inputs"), spec.inputs, values, (/** @type {string} */ name, /** @type {any} */ v) => {
    values[name] = v;
    syncControls($("inputs"), spec.inputs, values);
    document.querySelectorAll(".example.active").forEach((b) => b.classList.remove("active"));
    void run();
  });
  if (spec.examples[0]) loadExample(spec.examples[0]);
  else void run();
}

$("first").onclick = () => goTo(0);
$("prev").onclick = () => goTo(current - 1);
$("next").onclick = () => goTo(current + 1);
$("last").onclick = () => goTo(steps.length - 1);
$("stepSlider").oninput = () => goTo(Number($("stepSlider").value));
$("mirror").onchange = () => {
  mirror = $("mirror").checked;
  if (mirror) goTo(current);
  else vscode.postMessage({ type: "stepOff" });
};
document.addEventListener("keydown", (e) => {
  if (/** @type {HTMLElement} */ (e.target).closest("input, select")) return;
  if (e.key === "ArrowRight") goTo(current + 1);
  if (e.key === "ArrowLeft") goTo(current - 1);
});

window.addEventListener("message", ({ data }) => {
  if (data.type === "spec") (applyAccent(data.accent), load(data.spec, data.source, data.code));
  if (data.type === "accent") applyAccent(data.accent);
  if (data.type === "set") {
    values[data.name] = data.value;
    syncControls($("inputs"), spec.inputs, values);
    void run();
  }
  if (data.type === "goto") goTo(data.step);
});
vscode.postMessage({ type: "ready" });
