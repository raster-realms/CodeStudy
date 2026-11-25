// The Plotter page (src/ai/plot/plotPanel.ts). Lists the AI's suggested plots; draws the chosen one by running the
// AI's port in a sealed-off worker (shared/port.js) across the x range, with sliders for the other inputs, a hover
// crosshair, and "Keep curve" to compare before and after.
// @ts-check
/* global acquireVsCodeApi */

const vscode = acquireVsCodeApi();
const { $, el, applyAccent, accent, buildControls, syncControls } = window.CodeStudyUi;
const POINTS = 120;
const PALETTE = ["--cs-solid", "#38bdf8", "#f59e0b", "#22c55e", "#f43f5e", "#a3e635"];

/** @type {any} */ let spec;
/** @type {any} */ let plot;
/** @type {Record<string, any>} */ const values = {};
/** @type {ReturnType<typeof window.CodeStudyPort.create>} */ let port;
/** @type {{label: string, color: string, points: number[][], dashed?: boolean}[]} */ let series = [];
/** @type {typeof series} */ let kept = [];
/** @type {number | undefined} */ let crosshair;
/** @type {(x: number) => number | undefined} */ let toX = () => undefined;

const input = (/** @type {string} */ name) => spec.inputs.find((/** @type {any} */ i) => i.name === name);
const output = (/** @type {string} */ name) => spec.outputs.find((/** @type {any} */ o) => o.name === name);
const color = (/** @type {number} */ k) => (PALETTE[k % PALETTE.length].startsWith("--") ? accent(PALETTE[k % PALETTE.length]) : PALETTE[k % PALETTE.length]);

function choose(/** @type {any} */ p) {
  plot = p;
  kept = [];
  document.querySelectorAll(".suggestion").forEach((b) => b.classList.toggle("active", /** @type {HTMLElement} */ (b).dataset.title === p.title));
  $("plotTitle").textContent = p.title;
  $("plotWhy").textContent = p.why;
  // The sliders are the inputs the plot doesn't sweep or compare.
  const others = spec.inputs.filter((/** @type {any} */ i) => i.name !== p.x && i.name !== p.compare);
  $("sliders").hidden = !others.length;
  buildControls($("sliderList"), others, values, (/** @type {string} */ name, /** @type {any} */ v) => {
    values[name] = v;
    syncControls($("sliderList"), others, values);
    void compute();
  });
  void compute();
}

let seq = 0;
async function compute() {
  const mine = ++seq;
  const x = input(plot.x);
  const xs = Array.from({ length: POINTS }, (_, k) => x.min + ((x.max - x.min) * k) / (POINTS - 1));
  const cmp = plot.compare ? input(plot.compare) : undefined;
  const variants = cmp ? (cmp.kind === "boolean" ? [false, true] : cmp.options) : [undefined];
  try {
    const runs = await port.compute(variants.flatMap((/** @type {any} */ v) => xs.map((xv) => ({ ...values, [x.name]: xv, ...(cmp ? { [cmp.name]: v } : {}) }))));
    if (mine !== seq) return;
    const failed = runs.find((/** @type {any} */ r) => !r.ok);
    $("error").textContent = failed ? `Some points failed: ${failed.error}` : "";
    series = variants.flatMap((/** @type {any} */ v, /** @type {number} */ vi) =>
      plot.ys.map((/** @type {string} */ y, /** @type {number} */ yi) => ({
        label: `${output(y).label}${cmp ? ` · ${cmp.label} ${v}` : ""}`,
        color: color(vi * plot.ys.length + yi),
        points: xs.map((xv, k) => {
          const r = runs[vi * POINTS + k];
          return [xv, r.ok && typeof r.out[y] === "number" ? r.out[y] : NaN];
        }),
      })),
    );
    draw();
    vscode.postMessage({ type: "plotted", plot: plot.title, series: series.map((s) => s.label), points: series[0]?.points.filter((p) => Number.isFinite(p[1])).length ?? 0 });
  } catch (e) {
    if (mine !== seq) return;
    $("error").textContent = String(/** @type {Error} */ (e).message);
    vscode.postMessage({ type: "plotted", plot: plot.title, error: String(/** @type {Error} */ (e).message) });
  }
}

function draw() {
  const x = input(plot.x);
  toX = window.CodeStudyChart.draw($("chart"), { xLabel: `${x.label}${x.unit ? ` (${x.unit})` : ""}`, xMin: x.min, xMax: x.max, series: [...kept, ...series], crosshair });
  $("legend").replaceChildren(
    ...[...series, ...kept].map((s) => {
      const item = el("span", { className: `legend-item${s.dashed ? " kept" : ""}` });
      item.append(Object.assign(el("i"), { style: `background:${s.color}` }), s.label);
      return item;
    }),
  );
}

function load(/** @type {any} */ s, /** @type {string} */ link) {
  spec = s;
  $("title").textContent = spec.title;
  $("source").textContent = `original: ${link}`;
  $("source").onclick = (/** @type {Event} */ e) => (e.preventDefault(), vscode.postMessage({ type: "open", target: link }));
  $("port").textContent = spec.code;
  $("notes").replaceChildren(...spec.notes.map((/** @type {string} */ n) => el("li", { textContent: n })));
  for (const i of spec.inputs) values[i.name] = i.default;
  port = window.CodeStudyPort.create(spec.code, 3000);
  $("suggestions").replaceChildren(
    ...spec.plots.map((/** @type {any} */ p) => {
      const b = el("button", { className: "suggestion" });
      b.dataset.title = p.title;
      b.append(el("strong", { textContent: p.title }), el("span", { textContent: p.why }));
      b.onclick = () => choose(p);
      return b;
    }),
  );
  choose(spec.plots[0]);
}

$("keep").onclick = () => {
  kept = [...kept, ...series.map((s) => ({ ...s, label: `${s.label} (kept)`, dashed: true }))].slice(-6);
  draw();
};
$("clearKept").onclick = () => ((kept = []), draw());
$("chart").addEventListener("mousemove", (/** @type {MouseEvent} */ e) => {
  const canvas = $("chart");
  crosshair = toX(((e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth) * canvas.width);
  draw();
});
$("chart").addEventListener("mouseleave", () => ((crosshair = undefined), draw()));

window.addEventListener("message", ({ data }) => {
  if (data.type === "spec") (applyAccent(data.accent), load(data.spec, data.source));
  if (data.type === "accent") (applyAccent(data.accent), plot && compute());
  if (data.type === "choose") choose(spec.plots[data.index]);
});
vscode.postMessage({ type: "ready" });
