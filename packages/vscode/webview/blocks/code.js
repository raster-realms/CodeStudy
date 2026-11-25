// Code blocks: pseudocode, examples and snippets. The language (if any) is shown as a small label.
// @ts-check
window.CodeStudyBlocks.register("code", {
  tools: [{ icon: "⧉", title: "Copy code", run: (_body, block, api) => api.post({ type: "copy", text: block.source ?? "" }) }],
  decorate: (body, block) => {
    if (block.lang) body.prepend(Object.assign(document.createElement("span"), { className: "block-lang", textContent: block.lang }));
  },
});
