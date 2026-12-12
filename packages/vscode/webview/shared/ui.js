// Small helpers shared by the Playground and the Plotter (tools/): element creation, number rounding, accent colours,
// and the input controls (sliders, checkboxes, dropdowns, list boxes) built from a spec's inputs.
// @ts-check

window.CodeStudyUi = (() => {
  const el = (/** @type {string} */ tag, props = {}) => Object.assign(document.createElement(tag), props);
  const num = (/** @type {any} */ v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v);
  /** A value for display: numbers to 6 significant digits, lists as "[1, 2, 3]". */
  const round = (/** @type {any} */ v) => (Array.isArray(v) ? `[${v.map(num).join(", ")}]` : num(v));
  const shown = (/** @type {any} */ i, /** @type {any} */ v) =>
    i.kind === "number" ? `${round(v)}${i.unit ? " " + i.unit : ""}` : i.kind === "list" ? `${v.length} item${v.length === 1 ? "" : "s"}` : "";
  /** "5, 2, 4 1" → [5, 2, 4, 1]: numbers separated by commas or spaces, at most 50. */
  const parseList = (/** @type {string} */ text) =>
    text
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map(Number)
      .filter(Number.isFinite)
      .slice(0, 50);

  /** Puts `values` into the controls and their read-outs. (A plain function: tools call it destructured.) */
  function syncControls(/** @type {HTMLElement} */ container, /** @type {any[]} */ inputs, /** @type {Record<string, any>} */ values) {
    for (const i of inputs) {
      const field = container.querySelector(`[data-name="${i.name}"]`);
      if (!field) continue;
      if (i.kind === "boolean") field.checked = values[i.name];
      else if (i.kind === "list") {
        // Not while the user types in it: that would move the caret.
        if (document.activeElement !== field) field.value = values[i.name].join(", ");
      } else if (document.activeElement !== field || i.kind !== "text") field.value = values[i.name];
      container.querySelector(`[data-for="${i.name}"]`).textContent = shown(i, values[i.name]);
    }
  }

  return {
    syncControls,
    el,
    round,

    /** The value of an accent colour variable (for canvas drawing). */
    accent: (/** @type {string} */ name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#2dd4bf",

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
          } else if (i.kind === "list") {
            field = el("input", { type: "text", className: "list", spellcheck: false, placeholder: "e.g. 5, 2, 4, 1" });
            field.addEventListener("input", () => onChange(i.name, parseList(field.value)));
          } else if (i.kind === "text") {
            field = el("input", { type: "text", className: "list", spellcheck: false });
            field.addEventListener("input", () => onChange(i.name, field.value));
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
