// Examples & Playground, drawn inside the answer as one of its sections (blocks/tool.js mounts it). Load a worked
// example or set inputs; the AI's port runs in a sealed-off worker (shared/port.js) and records each step. Stepping
// happens in the real source file, like a debugger: the extension marks the current line and shows each executed
// line's values there; this page has the step buttons, what the step did, and the variables. Several can live on one
// page, so everything is looked up inside its own root.
// @ts-check

window.CodeStudyTools = window.CodeStudyTools ?? {};

window.CodeStudyTools.playground = (/** @type {HTMLElement} */ root, /** @type {any} */ tool, /** @type {{post: (m: object) => void}} */ api) => {
  const { el, round, buildControls, syncControls } = window.CodeStudyUi;
  const spec = tool.spec;
  root.innerHTML = `
<p class="warn">A simulation: this runs a JavaScript port the AI wrote, not your code. <a href="#" class="cite"></a></p>
<h4>Examples</h4><div class="examples"></div>
<div class="grid">
  <div><h4>Inputs</h4><div class="inputs"></div></div>
  <div><h4>Outputs</h4><table class="outputs"></table><p class="error"></p></div>
</div>
<div class="stepbox">
  <h4>Step through, in your editor</h4>
  <p class="step-hint">Press ↓ Into (or →): the current line and its values show in your source file, like a debugger.</p>
  <div class="stepbar">
    <button data-go="first" title="Back to the first step">⏮</button>
    <button data-go="back" title="One step back (←)">◀ Back</button>
    <button data-go="into" title="Next step, into calls (F11 or →)">↓ Into</button>
    <button data-go="over" title="Next step in this function, over calls (F10)">→ Over</button>
    <button data-go="out" title="Run to the end of this function, back to its caller (Shift+F11)">↑ Out</button>
    <button data-go="cursor" title="Run to the line your cursor is on in the editor">⇥ To cursor</button>
    <button data-go="last" title="Last step">⏭</button>
    <button data-go="stop" class="stop" title="Stop stepping and clear the editor (Esc)">■ Stop</button>
  </div>
  <div class="stepbar"><input class="step-slider" type="range" min="0" step="1"><span class="step-label"></span></div>
  <p class="step-note"></p>
  <div class="stepgrid">
    <div><h4>Variables</h4><table class="vars"></table></div>
    <div><h4>Call stack</h4><ol class="callstack"></ol></div>
  </div>
</div>
<details><summary>What the port simplifies</summary><ul class="notes"></ul></details>
<details><summary>The port (JavaScript, written by the AI)</summary><pre class="port"></pre></details>`;
  const q = (/** @type {string} */ sel) => /** @type {any} */ (root.querySelector(sel));

  /** @type {Record<string, any>} */ const values = {};
  const port = window.CodeStudyPort.create(spec.code);
  /** @typedef {{ line?: number, fn?: string, depth: number, note: string, vars: Record<string, any> }} Step */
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
    try {
      const [res] = await port.compute([{ ...values }]);
      if (seq !== runSeq) return; // a newer slider position is already being computed
      if (!res.ok) throw new Error(res.error);
      q(".error").textContent = "";
      q(".outputs").replaceChildren(
        ...spec.outputs.map((/** @type {any} */ o) => {
          const v = res.out[o.name];
          const tr = el("tr");
          tr.append(el("td", { textContent: o.label }), el("td", { className: "value", textContent: `${v === undefined ? "—" : round(v)}${o.unit ? " " + o.unit : ""}` }));
          return tr;
        }),
      );
      steps = (Array.isArray(res.out.trace) ? res.out.trace : []).map(toStep);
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

  /** A trace entry as a step: older ports trace plain strings, and have no function or call depth. */
  const toStep = (/** @type {any} */ t) =>
    typeof t === "string"
      ? { note: t, vars: {}, depth: 0 }
      : {
          line: Number.isInteger(t?.line) ? t.line : undefined,
          fn: typeof t?.fn === "string" ? t.fn : undefined,
          depth: Number.isInteger(t?.depth) && t.depth >= 0 ? t.depth : 0,
          note: String(t?.note ?? ""),
          vars: t?.vars ?? {},
        };

  // ---- Stepping ----

  /** The latest value of each variable after the current step. */
  function variables() {
    /** @type {Record<string, any>} */ const vars = {};
    for (let i = 0; i <= current && i < steps.length; i++) Object.assign(vars, steps[i].vars);
    return vars;
  }

  /** For each executed line up to the current step, its values as "a = 1, b = 2" (what the editor shows after it). */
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
    q(".stepbox").classList.toggle("empty", !has);
    q(".step-slider").max = String(Math.max(0, steps.length - 1));
    q(".step-slider").value = String(current);
    q(".step-label").textContent = has ? `Step ${current + 1} of ${steps.length}` : "No steps recorded";
    q(".step-note").textContent = step ? `${step.line !== undefined ? `Line ${step.line}: ` : ""}${step.note}` : "";
    drawVariables(step);
    drawCallStack();
    report({ step: current, line: step?.line, depth: step?.depth, stack: callStack() });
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

  const depthAt = (/** @type {number} */ i) => steps[i]?.depth ?? 0;
  /** The first step after the current one that `ok` accepts, else the last step. */
  const nextWhere = (/** @type {(i: number) => boolean} */ ok) => {
    for (let i = current + 1; i < steps.length; i++) if (ok(i)) return i;
    return steps.length - 1;
  };
  /** @type {Record<string, () => number | undefined>} */
  const moves = {
    first: () => 0,
    back: () => current - 1,
    // Into: simply the next step, which goes into a call when there is one.
    into: () => current + 1,
    // Over: the next step in this function or its callers, skipping what calls do.
    over: () => nextWhere((i) => depthAt(i) <= depthAt(current)),
    // Out: the first step back in the caller.
    out: () => nextWhere((i) => depthAt(i) < depthAt(current)),
    last: () => steps.length - 1,
  };

  /** Runs to the next step on `line` (wrapping round to the start), or says the example never gets there. */
  function runTo(/** @type {number} */ line) {
    const after = steps.findIndex((s, i) => i > current && s.line === line);
    const index = after >= 0 ? after : steps.findIndex((s) => s.line === line);
    if (index >= 0) return stepTo(index);
    q(".step-note").textContent = `Line ${line} isn't reached in this example.`;
  }

  /** Who called whom at the current step, innermost first: rebuilt from the depth of each step so far. */
  function callStack() {
    /** @type {string[]} */ const stack = [];
    for (let i = 0; i <= current && i < steps.length; i++) {
      stack.length = steps[i].depth + 1;
      stack[steps[i].depth] = steps[i].fn ?? (steps[i].depth === 0 ? spec.title : "(call)");
    }
    return stack.filter(Boolean).reverse();
  }

  function drawCallStack() {
    q(".callstack").replaceChildren(...callStack().map((fn, i) => el("li", { textContent: fn, className: i === 0 ? "top" : "" })));
  }

  function drawVariables(/** @type {Step | undefined} */ step) {
    q(".vars").replaceChildren(
      ...Object.entries(variables()).map(([k, v]) => {
        const tr = el("tr", { className: step && k in step.vars ? "changed" : "" });
        tr.append(el("td", { textContent: k }), el("td", { className: "value", textContent: fmt(v) }));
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
  q(".port").textContent = spec.code;
  q(".notes").replaceChildren(...spec.notes.map((/** @type {string} */ n) => el("li", { textContent: n })));
  q("details").hidden = !spec.notes.length;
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

  /** A step button or key: "stop", "cursor" (ask the extension for the editor's cursor line), or a move. */
  function act(/** @type {string} */ go) {
    if (go === "stop") return stop();
    if (go === "cursor") return api.post({ type: "toolCursor" });
    const to = moves[go]?.();
    if (to !== undefined) stepTo(to);
  }
  root.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => act(/** @type {HTMLElement} */ (b).dataset.go ?? "")));
  q(".step-slider").oninput = () => stepTo(Number(q(".step-slider").value));
  // Debugger keys while the pointer or focus is in this Playground (not while typing in one of its fields).
  /** @type {Record<string, string>} */
  const keys = { ArrowRight: "into", F11: "into", ArrowLeft: "back", F10: "over", "Shift+F11": "out", Escape: "stop" };
  root.tabIndex = -1;
  root.addEventListener("keydown", (e) => {
    if (/** @type {HTMLElement} */ (e.target).closest("input, select")) return;
    const go = keys[`${e.shiftKey ? "Shift+" : ""}${e.key}`];
    if (go && (go !== "stop" || stepping)) (act(go), e.preventDefault());
  });

  if (spec.examples[0]) loadExample(spec.examples[0]);
  else void run();

  /** What the extension can ask of it (the integration tests use these). */
  return {
    set,
    goto: (/** @type {number} */ step) => stepTo(step),
    /** A step button: "into", "over", "out", "back", "first", "last", "stop". */
    step: (/** @type {string} */ go) => act(go),
    /** The editor's cursor line, answering "To cursor". */
    runTo,
    /** Loads worked example `index`, as if its card was clicked. */
    example: (/** @type {number} */ index) => spec.examples[index] && loadExample(spec.examples[index]),
    refresh: () => {},
  };
};
