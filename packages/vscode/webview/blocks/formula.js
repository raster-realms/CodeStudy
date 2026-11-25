// Formula blocks: display math ($$…$$), drawn with KaTeX by the extension.
// @ts-check
window.CodeStudyBlocks.register("formula", {
  tools: [
    {
      icon: "⤢",
      title: "Close-up (zoom and pan)",
      run: (body, _block, api) => api.zoom(body.querySelector(".katex-display") ?? body),
    },
    { icon: "⧉", title: "Copy LaTeX", run: (_body, block, api) => api.post({ type: "copy", text: block.source ?? "" }) },
  ],
});
