// Small helpers shared by the Playground and the Plotter pages: element shortcuts, number rounding, accent colours,
// and the input controls (sliders, checkboxes, dropdowns) built from a spec's inputs.
// @ts-check

window.CodeStudyUi = (() => {
  const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
  const el = (/** @type {string} */ tag, props = {}) => Object.assign(document.createElement(tag), props);
  const round = (/** @type {any} */ v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v);
  const shown = (/** @type {any} */ i, /** @type {any} */ v) => (i.kind === "number" ? `${round(v)}${i.unit ? " " + i.unit : ""}` : "");

  /** Puts `values` into the controls and their read-outs. (A plain function: pages call it destructured.) */
  function syncControls(/** @type {HTMLElement} */ container, /** @type {any[]} */ inputs, /** @type {Record<string, any>} */ values) {
    for (const i of inputs) {
      const field = container.querySelector(`[data-name="${i.name}"]`);
      if (!field) continue;
      if (i.kind === "boolean") field.checked = values[i.name];
      else field.value = values[i.name];
      container.querySelector(`[data-for="${i.name}"]`).textContent = shown(i, values[i.name]);
    }
  }

  return {
    syncControls,
    $,
    el,
    round,

    /** The value of an accent colour variable (for canvas drawing). */
    accent: (/** @type {string} */ name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#a855f7",

    /** Applies accent colours sent by the extension (CodeStudy › UI › Accent Colour). */
    applyAccent(/** @type {Record<string, string> | undefined} */ accent) {
      for (const [k, v] of Object.entries(accent ?? {})) document.documentElement.style.setProperty(`--cs-${k}`, v);
    },

    /**
     * Builds a control per input into `container`. `values` holds the current values (defaults filled in);
     * `onChange(name, value)` runs when the user changes one.
     */
    buildControls(/** @type {HTMLElement} */ container, /** @type {any[]} */ inputs, /** @type {Record<string, any>} */ values, onChange) {
      container.replaceChildren(
        ...inputs.map((i) => {
          if (!(i.name in values)) values[i.name] = i.default;
          const row = el("label", { className: "control" });
          let field;
          if (i.kind === "number") {
            field = el("input", { type: "range", min: i.min, max: i.max, step: i.step });
            field.addEventListener("input", () => onChange(i.name, Number(field.value)));
          } else if (i.kind === "boolean") {
            field = el("input", { type: "checkbox" });
            field.addEventListener("change", () => onChange(i.name, field.checked));
          } else {
            field = el("select");
            field.append(...i.options.map((/** @type {string} */ o) => el("option", { value: o, textContent: o })));
            field.addEventListener("change", () => onChange(i.name, field.value));
          }
          field.dataset.name = i.name;
          const readout = el("span", { className: "value" });
          readout.dataset.for = i.name;
          row.append(el("span", { textContent: i.label }), field, readout);
          return row;
        }),
      );
      syncControls(container, inputs, values);
    },
  };
})();
