// The block registry for the answer panel. Each block kind (blocks/<kind>.js) registers how it's decorated and the
// buttons on its toolbar; answer.js asks the registry to draw every block the extension sends.
// To add a kind: recognise it in src/ai/panel/blocks.ts, add a module here, and list it in answerPanel.ts.
// @ts-check

/**
 * @typedef {{ key: string, kind: string, html: string, source?: string, lang?: string }} Block
 * @typedef {{ post: (message: object) => void, zoom: (el: Element) => void }} BlockApi
 * @typedef {{ icon: string, title: string, run: (body: HTMLElement, block: Block, api: BlockApi) => void }} BlockTool
 * @typedef {{ tools?: BlockTool[], decorate?: (body: HTMLElement, block: Block, api: BlockApi) => void }} BlockKind
 */

window.CodeStudyBlocks = (() => {
  /** @type {Record<string, BlockKind>} */
  const kinds = {};

  return {
    /** Registers a block kind. */
    register(/** @type {string} */ kind, /** @type {BlockKind} */ def) {
      kinds[kind] = def;
    },

    /** Draws one block: its rendered HTML, plus a toolbar that shows on hover. Unknown kinds draw as text. */
    create(/** @type {Block} */ block, /** @type {BlockApi} */ api) {
      const def = kinds[block.kind] ?? kinds.text ?? {};
      const section = document.createElement("section");
      section.className = `block block-${block.kind}`;
      section.dataset.key = block.key;
      const body = document.createElement("div");
      body.className = "block-body";
      body.innerHTML = block.html;
      section.append(body);
      if (def.tools?.length) {
        const bar = document.createElement("div");
        bar.className = "block-tools";
        for (const tool of def.tools) {
          const button = Object.assign(document.createElement("button"), { textContent: tool.icon, title: tool.title });
          button.addEventListener("click", (e) => {
            e.stopPropagation();
            tool.run(body, block, api);
          });
          bar.append(button);
        }
        section.append(bar);
      }
      def.decorate?.(body, block, api);
      return section;
    },
  };
})();
