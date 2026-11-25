// Diagram blocks: Mermaid (UML class and sequence diagrams…), drawn by answer.js once the block is on the page.
// @ts-check

/** The drawn diagram as a standalone SVG file's text, or undefined while it isn't drawn yet. */
function diagramSvg(/** @type {HTMLElement} */ body) {
  const svg = body.querySelector("svg");
  if (!svg) return undefined;
  const copy = /** @type {Element} */ (svg.cloneNode(true));
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  return copy.outerHTML;
}

window.CodeStudyBlocks.register("diagram", {
  tools: [
    {
      icon: "⤢",
      title: "Close-up (zoom and pan)",
      run: (body, _block, api) => {
        const svg = body.querySelector("svg");
        if (svg) api.zoom(svg);
      },
    },
    {
      icon: "⬇",
      title: "Save as SVG",
      run: (body, _block, api) => {
        const svg = diagramSvg(body);
        if (svg) api.post({ type: "saveSvg", svg });
      },
    },
    { icon: "⧉", title: "Copy Mermaid source", run: (_body, block, api) => api.post({ type: "copy", text: block.source ?? "" }) },
  ],
});
