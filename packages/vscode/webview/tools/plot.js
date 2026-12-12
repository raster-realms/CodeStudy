// The Plotter, drawn inside the answer as one of its sections (blocks/tool.js mounts it). Lists the AI's suggested
// plots and draws nothing until one is picked; then CodeStudy's simulator (dist/sim.js) runs the real code across the x
// range (plots saved before 0.3 have a JavaScript port by the AI instead, shared/port.js), with sliders for the other inputs, a hover crosshair, and "Keep curve" to compare.
// @ts-check

window.CodeStudyTools = window.CodeStudyTools ?? {};

window.CodeStudyTools.plot = (/** @type {HTMLElement} */ root, /** @type {any} */ tool, /** @type {{post: (m: object) => void}} */ api) => {
  const { el, accent, buildControls, syncControls } = window.CodeStudyUi;
  const POINTS = 120;
  const PALETTE = ["--cs-solid", "#f59e0b", "#38bdf8", "#f43f5e", "#a3e635", "#e879f9"];
  const spec = tool.spec;
  root.innerHTML = `
<p class="warn">${tool.spec.sim ? "Computed from your own code by CodeStudy's simulator, with its language's rules (not compiled)." : "A simulation: these curves come from a JavaScript port the AI wrote, not your code."} <a href="#" class="cite"></a></p>
<div class="layout">
  <aside><h4>Suggested plots</h4><div class="suggestions"></div></aside>
  <div>
    <p class="plot-empty">Pick one of the suggested plots to draw it.</p>
    <div class="plot-area" hidden>
      <h4 class="plot-title"></h4><p class="plot-why"></p>
      <canvas class="chart" width="760" height="320"></canvas>
      <div class="toolbar"><div class="legend"></div><span class="spacer"></span>
        <button class="keep" title="Keep the current curves, dashed, to compare after moving a slider">📌 Keep curve</button>
        <button class="clear-kept">Clear kept</button></div>
      <p class="error"></p>
      <div class="sliders"><h4>Other inputs</h4><div class="slider-list"></div></div>
    </div>
  </div>
</div>
<details class="simplified"><summary>What ${tool.spec.sim ? "the simulation" : "the port"} simplifies</summary><ul class="notes"></ul></details>
<details><summary>${tool.spec.sim ? "The setup around your code (written by the AI)" : "The port (JavaScript, written by the AI)"}</summary><pre class="port"></pre></details>`;
  const q = (/** @type {string} */ sel) => /** @type {any} */ (root.querySelector(sel));

  /** @type {any} */ let plot;
  /** @type {Record<string, any>} */ const values = {};
  const port = spec.sim
    ? { compute: async (/** @type {any[]} */ sets) => window.CodeStudySim.simulateMany(spec.sim, sets, 3000) }
    : window.CodeStudyPort.create(spec.code, 3000);
  /** @type {{label: string, color: string, points: number[][], dashed?: boolean}[]} */ let series = [];
  /** @type {typeof series} */ let kept = [];
  /** @type {number | undefined} */ let crosshair;
  /** @type {(x: number) => number | undefined} */ let toX = () => undefined;
  const state = { kind: "plot", title: spec.title, mounted: Math.random().toString(36).slice(2), suggestions: spec.plots.map((/** @type {any} */ p) => p.title) };
  const report = (/** @type {object} */ more) => (Object.assign(state, more), api.post({ type: "toolState", state }));

  const input = (/** @type {string} */ name) => spec.inputs.find((/** @type {any} */ i) => i.name === name);
  const output = (/** @type {string} */ name) => spec.outputs.find((/** @type {any} */ o) => o.name === name);
  const color = (/** @type {number} */ k) => {
    const c = PALETTE[k % PALETTE.length];
    return c.startsWith("--") ? accent(c) : c;
  };

  function choose(/** @type {any} */ p) {
    plot = p;
    kept = [];
    q(".plot-empty").hidden = true;
    q(".plot-area").hidden = false;
    q(".plot-area").scrollIntoView({ behavior: "smooth", block: "nearest" });
    root.querySelectorAll(".suggestion").forEach((b) => b.classList.toggle("active", /** @type {HTMLElement} */ (b).dataset.title === p.title));
    q(".plot-title").textContent = p.title;
    q(".plot-why").textContent = p.why;
    // The sliders are the inputs the plot doesn't sweep or compare.
    const others = spec.inputs.filter((/** @type {any} */ i) => i.name !== p.x && i.name !== p.compare);
    q(".sliders").hidden = !others.length;
    // Which number sliders there are, and a sweep across each range (the demo recordings move them).
    report({
      sliders: others
        .filter((/** @type {any} */ i) => i.kind === "number")
        .map((/** @type {any} */ i) => ({ name: i.name, sweep: Array.from({ length: 9 }, (_, k) => i.min + ((i.max - i.min) * k) / 8) })),
    });
    buildControls(q(".slider-list"), others, values, (/** @type {string} */ name, /** @type {any} */ v) => {
      values[name] = v;
      syncControls(q(".slider-list"), others, values);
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
      q(".error").textContent = failed ? `Some points failed: ${failed.error}` : "";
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
      report({ plot: plot.title, series: series.map((s) => s.label), points: series[0]?.points.filter((p) => Number.isFinite(p[1])).length ?? 0, error: undefined });
    } catch (e) {
      if (mine !== seq) return;
      const message = String(/** @type {Error} */ (e).message);
      q(".error").textContent = message;
      report({ plot: plot.title, error: message });
    }
  }

  function draw() {
    const x = input(plot.x);
    toX = window.CodeStudyChart.draw(q(".chart"), { xLabel: `${x.label}${x.unit ? ` (${x.unit})` : ""}`, xMin: x.min, xMax: x.max, series: [...kept, ...series], crosshair });
    q(".legend").replaceChildren(
      ...[...series, ...kept].map((s) => {
        const item = el("span", { className: `legend-item${s.dashed ? " kept" : ""}` });
        item.append(Object.assign(el("i"), { style: `background:${s.color}` }), s.label);
        return item;
      }),
    );
  }

  const cite = q("a.cite");
  cite.textContent = `original: ${tool.link}`;
  cite.dataset.open = tool.link;
  q(".port").textContent = spec.sim ? spec.sim.setup : spec.code;
  q(".notes").replaceChildren(...spec.notes.map((/** @type {string} */ n) => el("li", { textContent: n })));
  q(".simplified").hidden = !spec.notes.length;
  for (const i of spec.inputs) values[i.name] = i.default;
  q(".suggestions").replaceChildren(
    ...spec.plots.map((/** @type {any} */ p) => {
      const b = el("button", { className: "suggestion" });
      b.dataset.title = p.title;
      b.append(el("strong", { textContent: p.title }), el("span", { textContent: p.why }));
      b.onclick = () => choose(p);
      return b;
    }),
  );
  q(".keep").onclick = () => {
    kept = [...kept, ...series.map((s) => ({ ...s, label: `${s.label} (kept)`, dashed: true }))].slice(-6);
    draw();
  };
  q(".clear-kept").onclick = () => ((kept = []), draw());
  const canvas = q(".chart");
  canvas.addEventListener("mousemove", (/** @type {MouseEvent} */ e) => {
    crosshair = toX(((e.clientX - canvas.getBoundingClientRect().left) / canvas.clientWidth) * canvas.width);
    draw();
  });
  canvas.addEventListener("mouseleave", () => ((crosshair = undefined), draw()));

  report({ plot: undefined, points: 0 });

  return {
    choose: (/** @type {number} */ index) => spec.plots[index] && choose(spec.plots[index]),
    /** Moves one of the sliders, as if dragged (the demo recordings use these). */
    set: (/** @type {string} */ name, /** @type {any} */ v) => {
      const slider = root.querySelector(`.slider-list [data-name="${name}"]`);
      if (!slider || !plot) return;
      values[name] = v;
      syncControls(q(".slider-list"), spec.inputs.filter((/** @type {any} */ i) => i.name !== plot.x && i.name !== plot.compare), values);
      void compute();
    },
    /** 📌 Keep curve. */
    keep: () => q(".keep").click(),
    /** The accent colour changed: redraw with it. */
    refresh: () => plot && compute(),
  };
};
