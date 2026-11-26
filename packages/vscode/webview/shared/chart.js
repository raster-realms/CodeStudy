// A small line chart on a canvas, for the Plotter (tools/plot.js): several curves, axes with their ranges, a legend, and a crosshair
// readout. No libraries.
// @ts-check

window.CodeStudyChart = {
  /**
   * Draws `series` (each a list of [x, y] points) over x in [xMin, xMax]. Returns a function that maps a mouse x on the
   * canvas to the nearest x value, for the crosshair.
   * @param {HTMLCanvasElement} canvas
   * @param {{ xLabel: string, xMin: number, xMax: number, series: {label: string, color: string, points: number[][], dashed?: boolean}[], crosshair?: number }} chart
   */
  draw(canvas, chart) {
    const { round } = window.CodeStudyUi;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    const W = canvas.width, H = canvas.height, top = 16, right = 16, bottom = 34, left = 64;
    const muted = getComputedStyle(document.body).getPropertyValue("--vscode-descriptionForeground") || "#999";
    ctx.clearRect(0, 0, W, H);
    ctx.font = "11px sans-serif";
    ctx.fillStyle = muted;
    const ys = chart.series.flatMap((s) => s.points.map((p) => p[1])).filter(Number.isFinite);
    if (!ys.length) {
      ctx.fillText("Nothing to plot: the outputs aren't numbers here.", left, H / 2);
      return () => undefined;
    }
    let lo = Math.min(...ys), hi = Math.max(...ys);
    if (hi === lo) (hi += 1), (lo -= 1);
    const pad = (hi - lo) * 0.05;
    (lo -= pad), (hi += pad);
    const px = (/** @type {number} */ v) => left + ((v - chart.xMin) / (chart.xMax - chart.xMin)) * (W - left - right);
    const py = (/** @type {number} */ v) => H - bottom - ((v - lo) / (hi - lo)) * (H - top - bottom);

    // Axes, grid and labels.
    ctx.strokeStyle = "rgba(128,128,128,0.25)";
    ctx.lineWidth = 1;
    for (let k = 0; k <= 4; k++) {
      const y = lo + ((hi - lo) * k) / 4;
      ctx.beginPath(), ctx.moveTo(left, py(y)), ctx.lineTo(W - right, py(y)), ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillText(String(round(y)), left - 6, py(y) + 4);
    }
    ctx.textAlign = "left";
    ctx.fillText(String(round(chart.xMin)), left, H - bottom + 16);
    ctx.textAlign = "right";
    ctx.fillText(String(round(chart.xMax)), W - right, H - bottom + 16);
    ctx.textAlign = "center";
    ctx.fillText(chart.xLabel, (left + W - right) / 2, H - 6);

    // Curves.
    for (const s of chart.series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.dashed ? 1.5 : 2;
      ctx.setLineDash(s.dashed ? [5, 4] : []);
      ctx.beginPath();
      let drawing = false;
      for (const [x, y] of s.points) {
        if (!Number.isFinite(y)) {
          drawing = false;
          continue;
        }
        drawing ? ctx.lineTo(px(x), py(y)) : ctx.moveTo(px(x), py(y));
        drawing = true;
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Crosshair with each curve's value at that x.
    if (chart.crosshair !== undefined) {
      const x = chart.crosshair;
      ctx.strokeStyle = muted;
      ctx.beginPath(), ctx.moveTo(px(x), top), ctx.lineTo(px(x), H - bottom), ctx.stroke();
      ctx.textAlign = "left";
      let line = 0;
      for (const s of chart.series) {
        const near = s.points.reduce((a, b) => (Math.abs(b[0] - x) < Math.abs(a[0] - x) ? b : a));
        if (!Number.isFinite(near[1])) continue;
        ctx.fillStyle = s.color;
        ctx.beginPath(), ctx.arc(px(near[0]), py(near[1]), 3, 0, 7), ctx.fill();
        ctx.fillText(`${s.label}: ${round(near[1])}`, Math.min(px(x) + 8, W - 160), top + 12 + 14 * line++);
      }
      ctx.fillStyle = muted;
      ctx.fillText(`${chart.xLabel} = ${round(x)}`, Math.min(px(x) + 8, W - 160), top + 12 + 14 * line);
    }

    return (/** @type {number} */ canvasX) => {
      const v = chart.xMin + ((canvasX - left) / (W - left - right)) * (chart.xMax - chart.xMin);
      return v < chart.xMin || v > chart.xMax ? undefined : v;
    };
  },
};
