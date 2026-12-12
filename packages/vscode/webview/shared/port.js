// For Playgrounds and Plots saved before 0.3: runs an AI-written port in a Web Worker: no DOM, no VS Code API, no network (the page's CSP), and every call has a
// time limit, after which the worker is restarted. Used by the Playground and the Plotter (tools/).
// @ts-check

window.CodeStudyPort = {
  /**
   * @param {string} code JavaScript defining `function run(input)`.
   * @returns {{ compute: (inputs: Record<string, any>[]) => Promise<{ok: boolean, out?: any, error?: string}[]> }}
   */
  create(code, timeoutMs = 1000) {
    /** @type {Worker | undefined} */ let worker;
    /** Set when the port itself doesn't load (e.g. a syntax error); every run then fails with it. */
    let loadError = "";
    let nextId = 0;
    /** @type {Map<number, {resolve: (r: any[]) => void, reject: (e: Error) => void, timer: any}>} */
    const pending = new Map();

    const failAll = (/** @type {string} */ message) => {
      for (const p of pending.values()) clearTimeout(p.timer), p.reject(new Error(message));
      pending.clear();
    };

    const start = () => {
      worker?.terminate();
      const harness = `
self.onmessage = (e) => {
  const results = e.data.inputs.map((input) => {
    try { return { ok: true, out: JSON.parse(JSON.stringify(run({ ...input }) ?? {})) }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
  postMessage({ id: e.data.id, results });
};`;
      worker = new Worker(URL.createObjectURL(new Blob([code, harness], { type: "text/javascript" })));
      worker.onmessage = (e) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(e.data.id);
        p.resolve(e.data.results);
      };
      worker.onerror = (e) => {
        e.preventDefault();
        loadError = `The port doesn't load: ${e.message}`;
        failAll(loadError);
      };
    };
    start();

    return {
      /** Runs the port on each input set, in one worker call. */
      compute(inputs) {
        if (loadError) return Promise.reject(new Error(loadError));
        const id = ++nextId;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            failAll(`The port took longer than ${timeoutMs / 1000}s (an endless loop?) and was stopped.`);
            start();
          }, timeoutMs);
          pending.set(id, { resolve, reject, timer });
          /** @type {Worker} */ (worker).postMessage({ id, inputs });
        });
      },
    };
  },
};
