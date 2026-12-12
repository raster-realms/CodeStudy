// Examples & Playground, drawn inside the answer as one of its sections (blocks/tool.js mounts it). Load a worked
// example or set inputs; CodeStudy's simulator (dist/sim.js) runs the repository's own code with its language's rules
// and records each step. Playgrounds saved before 0.3 have a JavaScript port by the AI instead (shared/port.js).
// Stepping happens in the real source file, like a debugger: the extension marks the current line and shows what each
// executed line did there; this page has the step buttons, what the line does, and the variables. Only the studied lines
// are steps: the functions they call return what the AI suggested (spec.sim.returns), or run without steps. Several can live on
// one page, so everything is looked up inside its own root.
// @ts-check

window.CodeStudyTools = window.CodeStudyTools ?? {};

window.CodeStudyTools.playground = (/** @type {HTMLElement} */ root, /** @type {any} */ tool, /** @type {{post: (m: object) => void}} */ api) => {
  const { el, round, buildControls, syncControls } = window.CodeStudyUi;
  const spec = tool.spec;
  root.innerHTML = `
<p class="warn">${spec.sim ? "Your own code, run by CodeStudy's simulator with its language's rules (not compiled)." : "A simulation: this runs a JavaScript port the AI wrote, not your code."} <a href="#" class="cite"></a></p>
<h4>Examples</h4><div class="examples"></div>
<div class="grid">
  <div><h4>Inputs</h4><div class="inputs"></div></div>
  <div><h4>Outputs</h4><table class="outputs"></table><p class="error"></p></div>
</div>
<div class="returns"><h4>What the calls return (suggested by the AI, not run)</h4><table></table></div>
<div class="stepbox">
  <div class="stepbar">
    <div class="debugbar" role="toolbar" aria-label="Step through">
      <button data-go="back" title="Step back (←)" aria-label="Step back (←)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 9.5A5.5 5.5 0 0 0 3 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.4 3.9 2.8 7.2 6 6.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="12.6" r="1.6" fill="currentColor"/></svg></button>
      <button data-go="over" title="Step (F10 or →): the line shows in your source file" aria-label="Step (F10 or →)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 9.5A5.5 5.5 0 0 1 13 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.6 3.9 13.2 7.2 10 6.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8" cy="12.6" r="1.6" fill="currentColor"/></svg></button>
      <button data-go="stop" class="stop" title="Stop: clear the editor (Esc)" aria-label="Stop: clear the editor (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor"/></svg></button>
    </div>
    <input class="step-slider" type="range" min="0" step="1" aria-label="Step"><span class="step-label"></span>
  </div>
  <p class="step-note"></p><ul class="step-warn"></ul>
  <table class="vars"></table>
</div>
<details class="simplified"><summary>What ${spec.sim ? "the simulation" : "the port"} simplifies</summary><ul class="notes"></ul></details>
<details><summary>${spec.sim ? "The setup around your code (written by the AI)" : "The port (JavaScript, written by the AI)"}</summary><pre class="port"></pre></details>`;
  const q = (/** @type {string} */ sel) => /** @type {any} */ (root.querySelector(sel));

  /** @type {Record<string, any>} */ const values = {};
  const port = spec.sim ? undefined : window.CodeStudyPort.create(spec.code);
  /** @typedef {{ name: string, type: string, value: string, changed?: boolean }} Variable */
  /** @typedef {{ path?: string, line?: number, stack: string[], frame: number, depth: number, note: string, warn: string[], vars: Variable[] }} Step */
  /** @type {Step[]} */ let steps = [];
  let current = 0;
  /** Set once the user steps: from then on every step (and every recompute) is shown in the editor. */
  let stepping = false;
  /** Reported to the extension (the integration tests read it); `mounted` tells a kept section from a redrawn one. */
  const state = { kind: "playground", title: spec.title, mounted: Math.random().toString(36).slice(2), examples: spec.examples.map((/** @type {any} */ e) => e.name) };
  const report = (/** @type {object} */ more) => (Object.assign(state, more), api.post({ type: "toolState", state }));

  // ---- Running the port ----

  let runSeq = 0;
  async function run() {
    const seq = ++runSeq;
    if (!port) return simulate();
    try {
      const [res] = await port.compute([{ ...values }]);
      if (seq !== runSeq) return; // a newer slider position is already being computed
      if (!res.ok) throw new Error(res.error);
      q(".error").textContent = "";
      drawOutputs(spec.outputs.map((/** @type {any} */ o) => [o.label, `${res.out[o.name] === undefined ? "—" : round(res.out[o.name])}${o.unit ? " " + o.unit : ""}`]));
      steps = portSteps(Array.isArray(res.out.trace) ? res.out.trace : []);
      report({ outputs: res.out, error: undefined, steps: steps.length });
      goTo(Math.min(current, Math.max(0, steps.length - 1)));
    } catch (e) {
      if (seq !== runSeq) return;
      const message = String(/** @type {Error} */ (e).message);
      q(".error").textContent = message;
      steps = [];
      report({ error: message });
      goTo(0);
    }
  }

  /** Runs the real code in the simulator. */
  function simulate() {
    const r = window.CodeStudySim.simulate(spec.sim, { ...values });
    const error = r.ok ? (r.stopped ? `Stops: ${r.stopped}` : "") : r.error;
    q(".error").textContent = error;
    const results = r.ok ? r.results : [];
    drawOutputs([...results.map((/** @type {any} */ x) => [x.name, x.value]), ...(r.ok && r.output ? [["printed", r.output.trimEnd()]] : [])]);
    steps = r.ok ? r.steps.map((/** @type {any} */ s, /** @type {number} */ i) => ({ ...s, warn: s.warn ?? [], vars: marked(s, r.steps.slice(0, i).findLast((/** @type {any} */ b) => b.frame === s.frame)) })) : [];
    report({
      outputs: Object.fromEntries(results.map((/** @type {any} */ x) => [x.name, x.num ?? x.value])),
      error: error || undefined,
      steps: steps.length,
    });
    goTo(Math.min(current, Math.max(0, steps.length - 1)));
    if (r.ok && r.truncated) q(".step-label").textContent += " (only the first ones are kept)";
  }

  /** The variables at a step, with those the line before changed marked. */
  const marked = (/** @type {any} */ step, /** @type {any} */ before) =>
    step.vars.map((/** @type {Variable} */ v) => ({ ...v, changed: !!before && before.vars.find((/** @type {Variable} */ b) => b.name === v.name)?.value !== v.value }));

  const drawOutputs = (/** @type {string[][]} */ rows) =>
    q(".outputs").replaceChildren(
      ...rows.map(([label, value]) => {
        const tr = el("tr");
        tr.append(el("td", { textContent: label }), el("td", { className: "value", textContent: value }));
        return tr;
      }),
    );

  /** An older port's trace as steps: each entry has only the variables its line set. */
  function portSteps(/** @type {any[]} */ trace) {
    /** @type {Record<string, any>} */ const all = {};
    return trace.map((t) => {
      const set = t?.vars ?? {};
      Object.assign(all, set);
      const vars = Object.entries(all).map(([name, v]) => ({ name, type: "", value: fmt(v), changed: name in set }));
      return { line: Number.isInteger(t?.line) ? t.line : undefined, stack: [], frame: 0, depth: 0, warn: [], note: typeof t === "string" ? t : String(t?.note ?? ""), vars };
    });
  }

  // ---- Stepping ----

  /** What the editor shows after each line the current call has run: what it did, the latest time round. */
  function inlineValues() {
    /** @type {Record<number, string>} */ const byLine = {};
    const now = steps[current];
    for (let i = 0; now && i <= current; i++) {
      const s = steps[i];
      if (s.line === undefined || s.frame !== now.frame || s.path !== now.path) continue;
      const text = spec.sim ? [s.note, ...s.warn.map((w) => `⚠ ${w}`)].filter(Boolean).join("  ") : s.vars.filter((v) => v.changed).map((v) => `${v.name} = ${v.value}`).join(", ");
      if (text) byLine[s.line] = text.length > 120 ? `${text.slice(0, 119)}…` : text;
    }
    return byLine;
  }

  const fmt = (/** @type {any} */ v) => (typeof v === "string" ? JSON.stringify(v) : String(round(v)));

  function goTo(/** @type {number} */ index) {
    current = Math.max(0, Math.min(index, steps.length - 1));
    const step = steps[current];
    const has = steps.length > 0;
    q(".stepbox").classList.toggle("empty", !has);
    q(".step-slider").max = String(Math.max(0, steps.length - 1));
    q(".step-slider").value = String(current);
    q(".step-label").textContent = has ? `Step ${current + 1} of ${steps.length}` : "No steps recorded";
    q(".step-note").textContent = step ? `${step.line !== undefined ? `Line ${step.line}: ` : ""}${step.note}` : "";
    q(".step-warn").replaceChildren(...(step?.warn ?? []).map((w) => el("li", { textContent: w })));
    drawVariables(step);
    report({ step: current, line: step?.line });
    if (stepping) api.post({ type: "toolStep", line: step?.line, values: inlineValues() });
  }

  /** A step the user asked for: from now on the editor follows this Playground, until Stop. */
  function stepTo(/** @type {number} */ index) {
    if (!stepping) q(".stepbox").scrollIntoView({ behavior: "smooth", block: "nearest" });
    stepping = true;
    root.classList.add("stepping");
    goTo(index);
  }

  /** Stop: the editor no longer follows, and its highlight and values are cleared. */
  function stop() {
    stepping = false;
    root.classList.remove("stepping");
    api.post({ type: "toolStepOff" });
    report({ stopped: true });
  }

  function drawVariables(/** @type {Step | undefined} */ step) {
    q(".vars").replaceChildren(
      ...(step?.vars ?? []).map((v) => {
        const tr = el("tr", { className: v.changed ? "changed" : "" });
        tr.append(el("td", { textContent: v.name }), el("td", { className: "type", textContent: v.type }), el("td", { className: "value", textContent: v.value }));
        return tr;
      }),
    );
  }

  // ---- Examples and inputs ----

  function loadExample(/** @type {any} */ example) {
    Object.assign(values, example.values);
    syncControls(q(".inputs"), spec.inputs, values);
    root.querySelectorAll(".example").forEach((b) => b.classList.toggle("active", /** @type {HTMLElement} */ (b).dataset.name === example.name));
    current = 0;
    void run();
  }

  function set(/** @type {string} */ name, /** @type {any} */ v) {
    values[name] = v;
    syncControls(q(".inputs"), spec.inputs, values);
    root.querySelectorAll(".example.active").forEach((b) => b.classList.remove("active"));
    void run();
  }

  const cite = q("a.cite");
  cite.textContent = `original: ${tool.link}`;
  cite.dataset.open = tool.link;
  q(".port").textContent = spec.sim ? spec.sim.setup : spec.code;
  // What the code's calls give, since they aren't stepped into.
  const given = Object.entries(spec.sim?.returns ?? {}).filter(([, v]) => v[0] && v[0] !== "void");
  q(".returns").hidden = !given.length;
  q(".returns table").replaceChildren(
    ...given.map(([name, v]) => {
      const tr = el("tr");
      tr.append(el("td", { textContent: `${name}(…)` }), el("td", { className: "value", textContent: v.join(", then ") }));
      return tr;
    }),
  );
  q(".notes").replaceChildren(...spec.notes.map((/** @type {string} */ n) => el("li", { textContent: n })));
  q(".simplified").hidden = !spec.notes.length;
  q(".examples").replaceChildren(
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
  buildControls(q(".inputs"), spec.inputs, values, set);

  /** A step button or key. */
  function act(/** @type {string} */ go) {
    if (go === "stop") stop();
    else if (go === "back") stepTo(current - 1);
    else if (go === "over") stepTo(current + 1);
  }
  root.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => act(/** @type {HTMLElement} */ (b).dataset.go ?? "")));
  q(".step-slider").oninput = () => stepTo(Number(q(".step-slider").value));
  // Debugger keys while the pointer or focus is in this Playground (not while typing in one of its fields).
  /** @type {Record<string, string>} */
  const keys = { ArrowRight: "over", F10: "over", ArrowLeft: "back", Escape: "stop" };
  root.tabIndex = -1;
  root.addEventListener("keydown", (e) => {
    if (/** @type {HTMLElement} */ (e.target).closest("input, select")) return;
    const go = e.ctrlKey || e.shiftKey ? undefined : keys[e.key];
    if (go && (go !== "stop" || stepping)) (act(go), e.preventDefault());
  });

  if (spec.examples[0]) loadExample(spec.examples[0]);
  else void run();

  /** What the extension can ask of it (the integration tests use these). */
  return {
    set,
    goto: (/** @type {number} */ step) => stepTo(step),
    /** A step button: "over", "back", "stop". */
    step: (/** @type {string} */ go) => act(go),
    /** Loads worked example `index`, as if its card was clicked. */
    example: (/** @type {number} */ index) => spec.examples[index] && loadExample(spec.examples[index]),
    refresh: () => {},
  };
};
