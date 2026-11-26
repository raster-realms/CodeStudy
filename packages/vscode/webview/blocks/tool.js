// A live tool inside the answer: the Playground or the Plotter (tools/<kind>.js). The block holds only the tool's
// number; its spec comes with the panel's "update" message. The block keeps its element when sections are added
// below it, so the tool keeps running, with its examples, sliders and steps as they were.
// @ts-check

window.CodeStudyToolHost = (() => {
  /** @type {any[]} */ let tools = [];
  /** @type {Map<number, any>} */ const mounted = new Map();
  return {
    /** The tools the extension sent with the latest update. */
    setTools(/** @type {any[]} */ list) {
      tools = list ?? [];
    },
    mount(/** @type {HTMLElement} */ body, /** @type {number} */ index, /** @type {{post: (m: object) => void}} */ api) {
      const tool = tools[index];
      const make = tool && window.CodeStudyTools?.[tool.kind];
      if (!make) return void (body.textContent = "This tool isn't available.");
      body.classList.add("tool", `tool-${tool.kind}`);
      body.dataset.index = String(index);
      const post = (/** @type {object} */ m) => api.post({ ...m, index });
      try {
        mounted.set(index, make(body, tool, { post }));
      } catch (e) {
        body.textContent = `The tool couldn't start: ${String(/** @type {Error} */ (e).message)}`;
      }
    },
    /** A call from the extension: { index, call, args }. */
    call(/** @type {{index: number, call: string, args: any[]}} */ m) {
      mounted.get(m.index)?.[m.call]?.(...(m.args ?? []));
    },
    /** Redraw what depends on the accent colour. */
    refreshAll() {
      for (const t of mounted.values()) t.refresh?.();
    },
  };
})();

window.CodeStudyBlocks.register("tool", {
  decorate(body, block, api) {
    window.CodeStudyToolHost.mount(body, Number(block.source), api);
  },
});
