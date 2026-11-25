import { describe, expect, it } from "vitest";
import { formatTokens, sumUsage, usageView } from "../src/ai/panel/usage.js";

const run = (input: number, cacheRead: number, cacheWrite: number, output: number, costUsd?: number) => ({
  inputTokens: input,
  cacheReadTokens: cacheRead,
  cacheWriteTokens: cacheWrite,
  outputTokens: output,
  costUsd,
});

describe("token usage", () => {
  it("formats token counts short", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1500)).toBe("1.5k");
    expect(formatTokens(43266)).toBe("43.3k");
    expect(formatTokens(1_250_000)).toBe("1.25M");
  });

  it("shows nothing before the first run", () => {
    expect(usageView([])).toEqual({ badge: "", rows: [] });
  });

  it("shows one run without a total", () => {
    const view = usageView([{ title: "Explain: speed", usage: run(2, 27359, 15907, 4, 0.1328) }]);
    expect(view.badge).toBe("🪙 43.3k tokens · $0.13");
    expect(view.rows).toEqual([{ title: "Explain: speed", input: "43.3k", cached: "63%", output: "4", cost: "$0.13" }]);
    expect(view.total).toBeUndefined();
  });

  it("adds a total row for several runs, and leaves cost out when a run didn't report one", () => {
    const entries = [
      { title: "Explain", usage: run(100, 900, 0, 200, 0.004) },
      { title: "🧮 Math", usage: run(50, 950, 0, 300) },
    ];
    expect(sumUsage(entries)).toMatchObject({ inputTokens: 150, cacheReadTokens: 1850, outputTokens: 500, costUsd: undefined });
    const view = usageView(entries);
    expect(view.badge).toBe("🪙 2.5k tokens");
    expect(view.rows[0].cost).toBe("< $0.01");
    expect(view.rows[1].cost).toBe("—");
    expect(view.total).toMatchObject({ title: "Total", input: "2k", output: "500", cost: "—" });
  });
});
