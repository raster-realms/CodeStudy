/**
 * Typed blocks: what a notebook cell's output is made of. The AI fills them in as JSON (see prompts.ts); CodeStudy
 * checks them, resolves their references (refs.ts) and draws each type the same way every time (render.ts).
 * No VS Code imports.
 */
import { readJson } from "../port/portSpec.js";

/** A code reference: "path:line" or "path:start-end", the path from the repository root. */
export type Ref = string;

export type TypedBlock =
  | { type: "answer"; text: string }
  | { type: "points"; title?: string; items: { text: string; why?: string; ref?: Ref }[] }
  | { type: "flow"; title?: string; steps: { text: string; ref?: Ref }[] }
  | { type: "formula"; title?: string; latex: string; symbols: { symbol: string; code?: string; meaning: string }[]; ref?: Ref }
  | { type: "diagram"; title?: string; mermaid: string }
  | { type: "code"; title?: string; lang?: string; code: string; notes?: string[] }
  | { type: "findings"; title?: string; items: { severity: Severity; text: string; ref?: Ref }[] }
  | { type: "table"; title?: string; columns: string[]; rows: string[][] }
  | { type: "details"; title: string; text: string }
  /** The AI asks back (the question was ambiguous): one click on an option answers it as the next Chat cell. */
  | { type: "question"; text: string; options: string[] }
  /** Free markdown: answers that aren't typed (reviews, older sessions), and the fallback when JSON doesn't parse. */
  | { type: "text"; text: string }
  /** A live Playground or Plotter: its number in the panel's tools. */
  | { type: "tool"; index: number };

export type Severity = "high" | "medium" | "low";

/** What the AI sent besides the blocks: proposals for the next cells, and the code its answer is about. */
export interface Reply {
  blocks: TypedBlock[];
  proposals: Record<string, string[]>;
  focus?: string;
  /** True when the reply wasn't the JSON asked for, and was kept as plain text instead. */
  fallback?: boolean;
}

type Json = Record<string, unknown>;
const str = (v: unknown, max = 4000): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const opt = (v: unknown, max?: number): string | undefined => str(v, max) || undefined;
const arr = (v: unknown, max: number): Json[] => (Array.isArray(v) ? v.slice(0, max).map((x) => (x ?? {}) as Json) : []);
const ref = (v: unknown): Ref | undefined => {
  const s = str(v, 300).replace(/^`|`$/g, "");
  return /:\d+(-\d+)?$/.test(s) ? s : undefined;
};

/** One block from the AI's JSON, checked; undefined when it's unusable. Lists are capped so a reply can't run away. */
export function readBlock(raw: Json): TypedBlock | undefined {
  const title = opt(raw.title, 200);
  switch (raw.type) {
    case "answer":
      return str(raw.text) ? { type: "answer", text: str(raw.text, 1200) } : undefined;
    case "points": {
      const items = arr(raw.items, 12).map((i) => ({ text: str(i.text, 600), why: opt(i.why, 600), ref: ref(i.ref) })).filter((i) => i.text);
      return items.length ? { type: "points", title, items } : undefined;
    }
    case "flow": {
      const steps = arr(raw.steps, 16).map((s) => ({ text: str(s.text, 400), ref: ref(s.ref) })).filter((s) => s.text);
      return steps.length ? { type: "flow", title, steps } : undefined;
    }
    case "formula": {
      const latex = str(raw.latex, 2000);
      if (!latex) return undefined;
      const symbols = arr(raw.symbols, 16)
        .map((s) => ({ symbol: str(s.symbol, 100), code: opt(s.code, 100), meaning: str(s.meaning, 300) }))
        .filter((s) => s.symbol && s.meaning);
      return { type: "formula", title, latex, symbols, ref: ref(raw.ref) };
    }
    case "diagram":
      return str(raw.mermaid) ? { type: "diagram", title, mermaid: str(raw.mermaid, 8000) } : undefined;
    case "code": {
      const code = typeof raw.code === "string" ? raw.code.replace(/\s+$/, "").slice(0, 12000) : "";
      const notes = (Array.isArray(raw.notes) ? raw.notes : []).map((n) => str(n, 400)).filter(Boolean).slice(0, 6);
      return code ? { type: "code", title, lang: opt(raw.lang, 30), code, notes: notes.length ? notes : undefined } : undefined;
    }
    case "findings": {
      const sev = (s: unknown): Severity => (s === "high" || s === "low" ? s : "medium");
      const items = arr(raw.items, 12).map((i) => ({ severity: sev(i.severity), text: str(i.text, 600), ref: ref(i.ref) })).filter((i) => i.text);
      return items.length ? { type: "findings", title, items } : undefined;
    }
    case "table": {
      const columns = (Array.isArray(raw.columns) ? raw.columns : []).map((c) => str(c, 100)).slice(0, 8);
      const rows = (Array.isArray(raw.rows) ? raw.rows : [])
        .filter(Array.isArray)
        .slice(0, 30)
        .map((r) => columns.map((_, i) => str((r as unknown[])[i], 300)));
      return columns.length && rows.length ? { type: "table", title, columns, rows } : undefined;
    }
    case "details":
      return str(raw.text) ? { type: "details", title: title ?? "More detail", text: str(raw.text, 12000) } : undefined;
    case "question": {
      const options = (Array.isArray(raw.options) ? raw.options : []).map((o) => str(o, 80)).filter(Boolean).slice(0, 4);
      return str(raw.text) ? { type: "question", text: str(raw.text, 300), options } : undefined;
    }
    case "text":
      return str(raw.text) ? { type: "text", text: str(raw.text, 20000) } : undefined;
    default:
      return undefined;
  }
}

/**
 * Reads a cell's reply: the last ```json block (or the whole reply, if it's JSON). Anything that isn't the JSON asked
 * for is kept as one text block, so nothing the AI wrote is lost.
 */
export function parseReply(text: string): Reply {
  const trimmed = text.trim();
  let raw: Json | undefined;
  if (trimmed.startsWith("{")) {
    try {
      raw = JSON.parse(trimmed) as Json;
    } catch {
      raw = undefined;
    }
  }
  if (!raw) {
    const json = readJson(text);
    if ("raw" in json) raw = json.raw;
  }
  const blocks = raw ? arr(raw.blocks, 30).map(readBlock).filter((b): b is TypedBlock => !!b) : [];
  if (!raw || !blocks.length) {
    const prose = trimmed.replace(/```json[\s\S]*?```/g, "").trim();
    return { blocks: prose ? [{ type: "text", text: prose }] : [], proposals: {}, fallback: true };
  }
  const proposals: Record<string, string[]> = {};
  // "next" has one question per kind; "proposals" is what it was called before 0.3, with a list for each.
  const next = raw.next ?? raw.proposals;
  if (next && typeof next === "object") {
    for (const [type, list] of Object.entries(next as Json)) {
      const items = (Array.isArray(list) ? list : [list]).map((p) => str(p, 120)).filter(Boolean).slice(0, 4);
      if (items.length) proposals[type] = items;
    }
  }
  const focus = str(raw.focus, 300);
  return { blocks, proposals, focus: focus && focus.toLowerCase() !== "none" ? focus : undefined };
}

/** Every reference in `blocks`, in order, with a way to replace each (refs.ts resolves them). */
export function mapRefs(blocks: TypedBlock[], fn: (ref: Ref) => Ref | undefined): TypedBlock[] {
  const one = <T extends { ref?: Ref }>(x: T): T => (x.ref === undefined ? x : { ...x, ref: fn(x.ref) });
  return blocks.map((b) => {
    switch (b.type) {
      case "points":
        return { ...b, items: b.items.map(one) };
      case "flow":
        return { ...b, steps: b.steps.map(one) };
      case "findings":
        return { ...b, items: b.items.map(one) };
      case "formula":
        return one(b);
      default:
        return b;
    }
  });
}

/** A block as Markdown: for saved sessions and exports. `tool` gives a live tool's written summary. */
export function blockMarkdown(b: TypedBlock, tool: (index: number) => string = () => ""): string {
  const cite = (r?: Ref) => (r ? ` (\`${r}\`)` : "");
  const head = (t?: string) => (t ? `**${t}**\n\n` : "");
  switch (b.type) {
    case "answer":
      return `**${b.text}**`;
    case "points":
      return head(b.title) + b.items.map((i, n) => `${n + 1}. ${i.text}${cite(i.ref)}${i.why ? `\n   *${i.why}*` : ""}`).join("\n");
    case "flow":
      return head(b.title) + b.steps.map((s, n) => `${n + 1}. ${s.text}${cite(s.ref)}`).join("\n");
    case "formula": {
      const symbols = b.symbols.map((s) => `- $${s.symbol}$${s.code ? ` (\`${s.code}\`)` : ""}: ${s.meaning}`).join("\n");
      return `${head(b.title)}$$${b.latex}$$${b.ref ? `\n\nIn \`${b.ref}\`.` : ""}${symbols ? `\n\n${symbols}` : ""}`;
    }
    case "diagram":
      return `${head(b.title)}\`\`\`mermaid\n${b.mermaid}\n\`\`\``;
    case "code":
      return `${head(b.title)}\`\`\`${b.lang ?? ""}\n${b.code}\n\`\`\`${b.notes?.length ? `\n\n${b.notes.map((n) => `- ${n}`).join("\n")}` : ""}`;
    case "findings":
      return head(b.title) + b.items.map((i) => `- **${i.severity}**: ${i.text}${cite(i.ref)}`).join("\n");
    case "table": {
      const row = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`;
      return `${head(b.title)}${row(b.columns)}\n| ${b.columns.map(() => "---").join(" | ")} |\n${b.rows.map(row).join("\n")}`;
    }
    case "details":
      return `**${b.title}**\n\n${b.text}`;
    case "question":
      return `> **${b.text}**${b.options.length ? `\n>\n> ${b.options.map((o) => `*${o}*`).join(" · ")}` : ""}`;
    case "text":
      return b.text;
    case "tool":
      return tool(b.index);
  }
}
