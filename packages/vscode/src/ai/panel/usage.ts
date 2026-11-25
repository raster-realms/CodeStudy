import type { AiUsage } from "../providers/provider.js";

/** One run's usage, labelled with what the run was ("Explain: speed", "🧮 Math"). */
export interface UsageEntry {
  title: string;
  usage: AiUsage;
}

/** A row of the panel's Usage table, ready to show. */
export interface UsageRow {
  title: string;
  /** All input tokens: uncached + cache read + cache write. */
  input: string;
  /** How much of the input came from the prompt cache. */
  cached: string;
  output: string;
  cost: string;
}

const allInput = (u: AiUsage) => u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;

/** 950 → "950", 43266 → "43.3k", 1250000 → "1.25M". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 2 : 1).replace(/\.?0+$/, "")}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

const formatCost = (usd?: number) => (usd === undefined ? "—" : usd < 0.01 ? "< $0.01" : `$${usd.toFixed(2)}`);

function row(title: string, u: AiUsage): UsageRow {
  const input = allInput(u);
  return {
    title,
    input: formatTokens(input),
    cached: input ? `${Math.round((u.cacheReadTokens / input) * 100)}%` : "—",
    output: formatTokens(u.outputTokens),
    cost: formatCost(u.costUsd),
  };
}

/** The sum of several runs (cost only when every run reported one). */
export function sumUsage(entries: UsageEntry[]): AiUsage {
  const sum = (f: (u: AiUsage) => number) => entries.reduce((n, e) => n + f(e.usage), 0);
  const costs = entries.map((e) => e.usage.costUsd);
  return {
    inputTokens: sum((u) => u.inputTokens),
    cacheReadTokens: sum((u) => u.cacheReadTokens),
    cacheWriteTokens: sum((u) => u.cacheWriteTokens),
    outputTokens: sum((u) => u.outputTokens),
    costUsd: costs.every((c) => c !== undefined) ? costs.reduce((a, c) => a! + c!, 0) : undefined,
  };
}

/** What the panel shows: a short badge ("44.1k tokens · $0.13") and the per-run table with a total row. */
export function usageView(entries: UsageEntry[]): { badge: string; rows: UsageRow[]; total?: UsageRow } {
  if (!entries.length) return { badge: "", rows: [] };
  const total = sumUsage(entries);
  const tokens = formatTokens(allInput(total) + total.outputTokens);
  return {
    badge: `🪙 ${tokens} tokens${total.costUsd !== undefined ? ` · ${formatCost(total.costUsd)}` : ""}`,
    rows: entries.map((e) => row(e.title, e.usage)),
    total: entries.length > 1 ? row("Total", total) : undefined,
  };
}
