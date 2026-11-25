// Close-up view for the answer panel: click a diagram or a display formula to open it full-screen, then zoom with
// the mouse wheel or + / −, drag to pan, 0 or "Fit" to reset, Esc or ✕ to close.
// @ts-check

(() => {
  const overlay = document.createElement("div");
  overlay.id = "zoom";
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="zoom-bar">
      <button data-z="in" title="Zoom in (+)">+</button>
      <button data-z="out" title="Zoom out (−)">−</button>
      <button data-z="fit" title="Fit (0)">Fit</button>
      <span class="zoom-level"></span>
      <button data-z="close" title="Close (Esc)">✕</button>
    </div>
    <div class="zoom-stage"><div class="zoom-content"></div></div>`;
  document.body.append(overlay);
  const stage = /** @type {HTMLElement} */ (overlay.querySelector(".zoom-stage"));
  const content = /** @type {HTMLElement} */ (overlay.querySelector(".zoom-content"));
  const level = /** @type {HTMLElement} */ (overlay.querySelector(".zoom-level"));

  let scale = 1, x = 0, y = 0;
  const apply = () => {
    content.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    level.textContent = `${Math.round(scale * 100)}%`;
  };

  /** Fits the content to the stage, centred. */
  function fit() {
    content.style.transform = "none";
    const box = content.getBoundingClientRect();
    const room = stage.getBoundingClientRect();
    scale = Math.min((room.width - 40) / box.width, (room.height - 40) / box.height, 4);
    x = (room.width - box.width * scale) / 2;
    y = (room.height - box.height * scale) / 2;
    apply();
  }

  /** Zooms by `factor`, keeping the point under (cx, cy) in place. */
  function zoomAt(/** @type {number} */ factor, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
    const next = Math.min(20, Math.max(0.1, scale * factor));
    x = cx - ((cx - x) * next) / scale;
    y = cy - ((cy - y) * next) / scale;
    scale = next;
    apply();
  }

  function open(/** @type {Element} */ source) {
    // Keep the id: Mermaid scopes each diagram's styles and arrow markers to it.
    const copy = /** @type {HTMLElement} */ (source.cloneNode(true));
    content.replaceChildren(copy);
    overlay.hidden = false;
    requestAnimationFrame(fit);
  }
  const close = () => ((overlay.hidden = true), content.replaceChildren());
  // For the block toolbars' "Close-up" buttons.
  window.CodeStudyZoom = { open };

  // Open: diagrams once drawn, and display formulas.
  document.addEventListener("click", (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    if (overlay.contains(target)) return;
    const zoomable = target.closest("#answer pre.mermaid[data-processed] svg, #answer .katex-display");
    if (zoomable) open(zoomable);
  });

  overlay.addEventListener("click", (e) => {
    const action = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.z;
    if (action === "in") zoomAt(1.25);
    if (action === "out") zoomAt(0.8);
    if (action === "fit") fit();
    if (action === "close") close();
  });
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  let drag = /** @type {{x: number, y: number} | null} */ (null);
  stage.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX - x, y: e.clientY - y };
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    x = e.clientX - drag.x;
    y = e.clientY - drag.y;
    apply();
  });
  stage.addEventListener("pointerup", () => (drag = null));

  document.addEventListener("keydown", (e) => {
    if (overlay.hidden) return;
    if (e.key === "Escape") close();
    if (e.key === "+" || e.key === "=") zoomAt(1.25);
    if (e.key === "-") zoomAt(0.8);
    if (e.key === "0") fit();
  });
})();
