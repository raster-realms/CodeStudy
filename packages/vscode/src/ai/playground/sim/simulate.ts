/**
 * The simulation behind the Playground and the Plotter: reads the short setup the AI wrote, works out its inputs, and
 * runs the repository's own code with them. Used by the extension (to check the setup before showing it) and by the
 * answer page (bundled as dist/sim.js). No VS Code imports.
 */
import { IDENT, numberList, type PortInput, type PortValue } from "../../port/portSpec.js";
import type { Param, Program } from "./ast.js";
import { NATIVE } from "./builtins.js";
import { MATRIX, SAMPLER, SHADER } from "./shaders.js";
import { Interp, SimSyntaxError, type SimSource, type SimStep } from "./interp.js";
import { tokenize, type Source, type Token } from "./lexer.js";
import { BUILTIN_TYPES, Parser } from "./parser.js";
import { Arr, Cell, DOUBLE, format, isNum, Obj, Stop, Thrown, Unsupported, type SimType, type Val } from "./values.js";

export type { SimSource, SimStep, SimVar } from "./interp.js";
export type { Source } from "./lexer.js";

/** A worked example: what it shows, and the arguments it gives `run`. */
export interface SimExample {
  name: string;
  description: string;
  args: string;
}
export interface SimPlot {
  title: string;
  why: string;
  x: string;
  ys: string[];
  compare?: string;
}

/** The AI's answer: code around the studied code, and what its comment lines say. */
export interface Setup {
  title: string;
  code: string;
  examples: SimExample[];
  plots: SimPlot[];
  ranges: Record<string, { min: number; max: number; step?: number; unit?: string }>;
  notes: string[];
  /** What calls in the studied code return, instead of running: one value, or one per call in turn. */
  returns: Record<string, string[]>;
  /** Lines of the studied file replaced by a stand-in. */
  lines: { line: number; code: string }[];
  /** Repository files to run with it. */
  uses: string[];
}

export interface SimResult {
  name: string;
  value: string;
  /** Set when it can be plotted. */
  num?: number;
}

export type SimRun =
  | {
      ok: true;
      results: SimResult[];
      steps: SimStep[];
      /** What the code printed. */
      output: string;
      truncated: boolean;
      /** The code itself stopped: an exception, undefined behaviour, an endless loop. */
      stopped?: string;
      /** Where it stopped, and the global pointers that were still null. */
      stoppedAt?: string;
      unset?: string[];
      /** Built-ins that stood in for the repository's own functions. */
      assumed: string[];
    }
  | {
      ok: false;
      error: string;
      missing: string[];
      /** Built-ins in use when it failed: the repository's own may be what's needed. */
      assumed?: string[];
      line?: number;
      path?: string;
    };

/** Reads the setup out of the AI's answer: its last code block. */
export function readSetup(answer: string): { setup: Setup } | { error: string } {
  const code = [...answer.matchAll(/```[\w+#]*[ \t]*\r?\n([\s\S]*?)```/g)].map((m) => m[1]).filter((c) => /\brun\s*\(/.test(c)).at(-1);
  if (!code) return { error: "the answer has no code block with a run(…) function" };
  const setup: Setup = { title: "", code: code.trimEnd(), examples: [], plots: [], ranges: {}, returns: {}, notes: [], lines: [], uses: [] };
  for (const raw of code.split("\n")) {
    const m = /^\s*(?:\/\/|#)\s*(title|example|returns|range|note|use|line|plot)\s*:?\s*(.*?)\s*$/i.exec(raw);
    if (!m) continue;
    const parts = m[2].split("|").map((p) => p.trim());
    switch (m[1].toLowerCase()) {
      case "title": setup.title = m[2]; break;
      case "note": if (m[2]) setup.notes.push(m[2]); break;
      case "use": setup.uses.push(m[2].replace(/^`|`$/g, "").replace(/:\d+(-\d+)?$/, "")); break;
      // The description may be left out; the arguments are always last (and may hold a "|" of their own).
      case "example": if (parts.length >= 2) setup.examples.push({ name: parts[0], description: parts.length > 2 ? parts[1] : "", args: parts.slice(parts.length > 2 ? 2 : 1).join("|") }); break;
      case "returns": {
        // math::height_at | 12.5     tree.sample(p) | 1; 2; 3
        const name = /([A-Za-z_]\w*)\s*(?:\(.*\))?$/.exec(parts[0])?.[1];
        if (name && parts.length > 1) setup.returns[name] = splitTop(parts.slice(1).join("|"));
        break;
      }
      case "range": {
        const r = /^(\w+)\s*[:=]?\s*(-?[\d.e+-]+?)\s*(?:\.\.|to)\s*(-?[\d.e+-]+)(?:\s*step\s*([\d.e-]+))?\s*(.*)$/i.exec(m[2]);
        if (r && Number(r[3]) > Number(r[2])) setup.ranges[r[1]] = { min: Number(r[2]), max: Number(r[3]), step: Number(r[4]) || undefined, unit: r[5] || undefined };
        break;
      }
      case "line": {
        const l = /^(\d+)\s*:?\s?(.*)$/.exec(m[2]);
        if (l) setup.lines.push({ line: Number(l[1]), code: l[2] });
        break;
      }
      case "plot": {
        // title | why | x -> y, y2 | compare
        const axis = /^(\w+)\s*->\s*(.+)$/.exec(parts[2] ?? "");
        if (axis) setup.plots.push({ title: parts[0], why: parts[1], x: axis[1], ys: axis[2].split(",").map((y) => y.trim()).filter(Boolean), compare: parts[3] || undefined });
        break;
      }
    }
  }
  return { setup };
}

/** `1; {2; 3}` → "1", "{2; 3}". */
function splitTop(text: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of text) {
    if ("({[".includes(c)) depth++;
    if (")}]".includes(c)) depth--;
    if (c === ";" && !depth) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((x) => x.trim()).filter((x, i) => x || !i);
}

/** The studied file with its stand-in lines put in. */
export function withLines(s: Source, lines: Setup["lines"]): Source {
  if (!lines.length) return s;
  const text = s.text.split("\n");
  for (const l of lines) if (text[l.line - s.firstLine] !== undefined) text[l.line - s.firstLine] = l.code;
  return { ...s, text: text.join("\n") };
}

function failure(e: unknown): Extract<SimRun, { ok: false }> {
  if (e instanceof SimSyntaxError) return { ok: false, error: e.message, missing: [], line: e.line, path: e.path };
  if (e instanceof Unsupported) return { ok: false, error: e.message, missing: e.missing };
  return { ok: false, error: `the simulator failed: ${(e as Error).message}`, missing: [] };
}

/** An input's value as the parameter's type holds it. */
function toCell(sim: Interp, v: PortValue, p: Param): Cell {
  const t = sim.sem.js || !p.type ? undefined : sim.type(p.type);
  const one = (x: number): Val => (Number.isInteger(x) && !sim.sem.js ? sim.num(x, { k: "int", name: "", bits: 64, signed: true }) : { t: sim.sem.js ? { k: "float", name: "number", bits: 64 } : DOUBLE, v: x });
  let val: Val;
  if (Array.isArray(v)) val = { t: { k: "arr", elem: { k: "any" }, braces: !sim.sem.js }, v: new Arr(v.map((x) => new Cell(one(x)))) };
  else if (typeof v === "number") val = one(v);
  else if (typeof v === "boolean") val = sim.bool(v);
  else val = (enumOf(sim, p) && sim.enumValue(enumOf(sim, p)!, v)?.val) || sim.str(v);
  return new Cell(t ? sim.convert(val, t, true) : val);
}

const enumOf = (sim: Interp, p: Param): string | undefined => (p.type && sim.program.enums.has(p.type.name) ? p.type.name : undefined);

function fromVal(sim: Interp, v: Val, p: Param): PortValue | undefined {
  const en = enumOf(sim, p) ?? (v.t.k === "int" ? v.t.enumOf : undefined);
  if (en) return sim.program.enums.get(en)?.items.find((i) => Number(sim.enumValue(en, i.name)?.val?.v) === Number(v.v))?.name;
  if (isNum(v.t)) return Number(v.v);
  if (v.t.k === "bool" || v.t.k === "str") return v.v;
  const cells = v.v instanceof Arr ? v.v.cells : v.v instanceof Obj ? [...v.v.fields.values()] : v.t.k === "ptr" && v.v ? v.v.cells : undefined;
  return cells && numberList(cells.map((c: Cell) => (c.val && isNum(c.val.t) ? Number(c.val.v) : undefined)));
}

export interface SimInputs {
  inputs: PortInput[];
  examples: { name: string; description: string; values: Record<string, PortValue> }[];
}

const nice = (x: number) => Number(x.toPrecision(2));

/** The inputs (run's parameters) and each example's values, read from the setup by running its argument lists. */
export function simInputs(src: SimSource, setup: Pick<Setup, "examples" | "ranges">): SimInputs | Extract<SimRun, { ok: false }> {
  let made: Interp | undefined;
  try {
    const sim = (made = interp(src));
    const run = sim.runFn;
    if (!run) throw new Unsupported("the setup has no run(…) function", ["run"]);
    const examples = setup.examples.slice(0, 6).map((e) => {
      const call = new Parser(tokenize({ path: "", text: `run(${e.args})`, firstLine: 1 }), sim.sem.js, sim.typeNames).expr();
      if (call.k !== "call") throw new Unsupported(`example "${e.name}" isn't a list of arguments`);
      const values: Record<string, PortValue> = {};
      run.params.forEach((p, i) => {
        const arg = call.args[i] ?? p.def;
        if (!arg) throw new Unsupported(`example "${e.name}" gives no value for ${p.name}`);
        // JavaScript examples may come with C-style braces, and the other way round.
        const raw = sim.eval(arg);
        const v = fromVal(sim, p.type && !sim.sem.js ? sim.convert(raw, sim.type(p.type), true) : raw, p);
        if (v === undefined) throw new Unsupported(`${p.name} must be a number, a boolean, an enum, a string or a list of numbers`);
        // 0.2 as a 32-bit float is 0.200000003: the control shows 0.2.
        const tidy = (x: number) => (Number.isInteger(x) ? x : Number(x.toPrecision(7)));
        values[p.name] = typeof v === "number" ? tidy(v) : Array.isArray(v) ? v.map(tidy) : v;
      });
      return { name: e.name, description: e.description, values };
    });
    if (!examples.length) throw new Unsupported("the setup has no example lines");
    const inputs = run.params.map((p): PortInput => {
      const name = p.name;
      const label = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/_/g, " ");
      const first = examples[0].values[name];
      const en = enumOf(sim, p);
      if (en) return { name, label, kind: "choice", options: sim.program.enums.get(en)!.items.map((i) => i.name), default: String(first) };
      if (Array.isArray(first)) return { name, label, kind: "list", default: first };
      if (typeof first === "boolean") return { name, label, kind: "boolean", default: first };
      if (typeof first === "string") return { name, label, kind: "text", default: first };
      const all = examples.map((e) => Number(e.values[name]));
      const r = setup.ranges[name];
      const t: SimType | undefined = p.type && !sim.sem.js ? sim.type(p.type) : undefined;
      const whole = t ? t.k === "int" : all.every(Number.isInteger);
      const max = r?.max ?? (Math.max(...all) > 0 ? nice(Math.max(...all) * 2) : 10);
      const min = r?.min ?? (Math.min(...all) < 0 ? nice(Math.min(...all) * 2) : 0);
      // The examples are always reachable on the slider.
      const [lo, hi] = [Math.min(min, ...all), Math.max(max, ...all)];
      const step = r?.step ?? (whole ? Math.max(1, Math.round((hi - lo) / 200)) : nice((hi - lo) / 200));
      return { name, label, kind: "number", min: lo, max: hi, step, default: first as number, unit: r?.unit };
    });
    const bad = inputs.find((i) => !IDENT.test(i.name));
    if (bad) throw new Unsupported(`run's parameters need names`);
    return { inputs, examples };
  } catch (e) {
    if (e instanceof Stop || e instanceof Thrown) return { ok: false, error: e.message, missing: [] };
    return { ...failure(e), assumed: [...(made?.assumed ?? [])] };
  }
}

/** Numbers and text out of what run(…) returned: a struct's fields are results of their own. */
function results(sim: Interp, v: Val): SimResult[] {
  const one = (name: string, x: Val | undefined): SimResult => ({ name, value: format(x, sim.sem), num: x && (isNum(x.t) || x.t.k === "bool") ? Number(x.v) : undefined });
  if (v.t.k === "void") return [];
  // A vec3 reads better as one value; a struct made for the results as several.
  if (v.v instanceof Obj && !/^\w*?(vec|float|vector)\d$/i.test(v.v.cls?.name ?? "")) return [...v.v.fields].map(([k, c]) => one(k, c.val));
  return [one("result", v)];
}

/** Runs the code once with these inputs, recording its steps. */
/** The code as read for the last run of these sources: a slider runs the same code again and again. */
const READ = new WeakMap<Source[], { key: string; sim: Interp }>();
function interp(src: SimSource): Interp {
  const key = JSON.stringify([src.family, src.longBits, src.setup, src.path, src.startLine, src.endLine, !!src.loose, src.returns]);
  const last = READ.get(src.sources);
  if (last?.key === key) return new Interp(src, last.sim);
  const sim = new Interp(src);
  READ.set(src.sources, { key, sim });
  return new Interp(src, sim);
}

export function simulate(src: SimSource, inputs: Record<string, PortValue>, timeoutMs = 1000): SimRun {
  let sim: Interp | undefined;
  try {
    sim = interp(src);
    const { runFn } = sim;
    if (!runFn) throw new Unsupported("the setup has no run(…) function", ["run"]);
    const args = runFn.params.map((p) => toCell(sim!, inputs[p.name], p));
    const common = () => ({ steps: sim!.steps, output: sim!.output, truncated: sim!.truncated, assumed: [...sim!.assumed] });
    try {
      const v = sim.start(args, timeoutMs);
      return { ok: true, results: results(sim, v), ...common() };
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      const last = sim.steps[sim.steps.length - 1];
      if (last) last.note = last.note ? `${last.note}; ${e.message}` : e.message;
      const at = sim.now && `${sim.now.src.path || "your block"}:${sim.now.line}`;
      const unset = e.message === sim.nullError() ? sim.unset : [];
      return { ok: true, results: [], ...common(), stopped: e.message, stoppedAt: at, ...(unset.length && { unset }) };
    }
  } catch (e) {
    const at = sim?.now && { line: sim.now.line, path: sim.now.src.path };
    const f = { ...failure(e), assumed: [...(sim?.assumed ?? [])] };
    return f.line === undefined && at ? { ...f, line: at.line, path: at.path } : f;
  }
}

/** Runs many input sets and keeps only the numbers, for plotting. */
export function simulateMany(src: SimSource, sets: Record<string, PortValue>[], timeoutMs = 3000): { ok: boolean; out: Record<string, number>; error?: string }[] {
  const until = Date.now() + timeoutMs;
  return sets.map((inputs) => {
    if (Date.now() > until) return { ok: false, out: {}, error: "the plot took too long" };
    const r = simulate({ ...src, quiet: true }, inputs, Math.min(1000, Math.max(50, until - Date.now())));
    if (!r.ok) return { ok: false, out: {}, error: r.error };
    return r.stopped ? { ok: false, out: {}, error: r.stopped } : { ok: true, out: Object.fromEntries(r.results.filter((x) => x.num !== undefined).map((x) => [x.name, x.num!])) };
  });
}

// ---- Which code a simulation needs ----

const KEYWORDS = new Set(
  ("if else for while do return break continue switch case default new delete this class struct enum template typename const static inline void public private protected " +
    "virtual override true false null nullptr using namespace operator sizeof auto var let function in of is as throw try catch finally foreach ref out std include define " +
    "constexpr unsigned signed extern typedef friend explicit noexcept import export from extends implements interface super base final readonly get set undefined typeof instanceof").split(" "),
);

/** Reads files (leniently) without running anything. */
export function readProgram(sources: Source[], js: boolean): Program {
  const program: Program = { fns: new Map(), classes: new Map(), enums: new Map(), globals: new Map(), aliases: new Map(), decls: [], skipped: [] };
  for (const s of sources) {
    try {
      new Parser(tokenize(s), js, new Set()).program(program);
    } catch {
      /* a file that can't even be split into tokens defines nothing here */
    }
  }
  return program;
}

/** The names `program` defines. */
export function defines(program: Program, name: string): boolean {
  return program.fns.get(name)?.some((f) => f.body) || program.classes.has(name) || program.enums.has(name) || program.globals.has(name) || program.aliases.has(name) || [...program.enums.values()].some((e) => e.items.some((i) => i.name === name));
}

/** Names the code uses as types or functions that neither it, `known`, nor the simulator's library defines. */
export function openNames(code: Source, known: Program, shader = false): string[] {
  let toks: Token[];
  try {
    toks = tokenize(code);
  } catch {
    return [];
  }
  const out = new Set<string>();
  toks.forEach((t, i) => {
    const [before, after] = [toks[i - 1]?.v, toks[i + 1]];
    if (t.k !== "id" || KEYWORDS.has(t.v) || BUILTIN_TYPES.has(t.v) || before === "." || before === "->" || NATIVE[t.v] || (shader && (SHADER[t.v] || SAMPLER.test(t.v) || MATRIX.test(t.v) || t.v.startsWith("gl_"))) || /^(int|float|double|char|bool|long|short)$/.test(t.v)) return;
    const called = after.v === "(";
    const typed = after.k === "id" || ["*", "&", "<", "::"].includes(after.v) || before === "new" || before === "<";
    const constant = /^[A-Z][A-Z\d_]+$|^[ck][A-Z]/.test(t.v);
    if ((called || typed || constant) && !defines(known, t.v)) out.add(t.v);
  });
  return [...out];
}

/** Keeps only the declarations the setup and the studied lines can reach, so a saved simulation stays small. */
export function prune(src: SimSource): SimSource {
  const ids = new Set<string>();
  /** Every word, also the ones that are keywords somewhere: a method may be called `set`. */
  const words = new Set<string>();
  /** Adds the names written in some text (as written: macros aren't replaced yet). */
  const add = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").match(/[A-Za-z_]\w*/g)?.forEach((w) => (words.add(w), !KEYWORDS.has(w) && !BUILTIN_TYPES.has(w) && ids.add(w)));
  interface Part { s: Source; from: number; to: number; /** Lines of it that are parts of their own. */ without: Set<number>; text: string; wanted: () => boolean }
  const parts: Part[] = [];
  for (const s of src.sources) {
    const lines = s.text.split("\n");
    const part = (from: number, to: number, wanted: (text: string) => boolean, without = new Set<number>()) => {
      const text = lines.slice(from - s.firstLine, to - s.firstLine + 1).map((l, i) => (without.has(from + i) ? "" : l)).join("\n");
      parts.push({ s, from, to, without, text, wanted: () => wanted(text) });
    };
    if (src.loose && s.path === src.path && s.firstLine === src.startLine) {
      part(s.firstLine, s.firstLine + lines.length - 1, () => true);
      continue;
    }
    const program = readProgram([s], src.family === "js");
    for (const { names, start, end } of program.decls) {
      const [name, owner] = names;
      const mine = s.path === src.path && start <= src.endLine && end >= src.startLine;
      // A class's methods count one by one: an engine's matrix class has fifty, and a run uses two.
      const methods = new Set<number>();
      for (const m of program.classes.get(name)?.methods ?? []) {
        if (!m.lines || m.name === "constructor" || m.name.startsWith("operator")) continue;
        if (m.lines.from < start || m.lines.to > end || (s.path === src.path && m.lines.from <= src.endLine && m.lines.to >= src.startLine)) continue;
        for (let l = m.lines.from; l <= m.lines.to; l++) methods.add(l);
        part(m.lines.from, m.lines.to, () => ids.has(name) && words.has(m.name));
      }
      part(start, end, (text) => {
        if (mine) return true;
        if (name === "constructor") return ids.has(owner);
        if (name.startsWith("operator")) return owner ? ids.has(owner) : /\b[A-Z]?\w*\b/g.test(text) && text.split("{")[0].match(/[A-Za-z_]\w*/g)!.some((w) => ids.has(w));
        return names.some((n) => ids.has(n.split("::").pop()!));
      }, methods);
    }
    lines.forEach((l, i) => {
      const def = /^\s*#\s*define\s+(\w+)/.exec(l);
      if (!def) return;
      let end = i;
      while (/\\\s*$/.test(lines[end])) end++;
      part(s.firstLine + i, s.firstLine + end, () => ids.has(def[1]));
    });
  }
  add(src.setup);
  Object.values(src.returns ?? {}).forEach((vs) => vs.forEach(add));
  const kept = new Set<Part>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of parts) {
      if (kept.has(p) || !p.wanted()) continue;
      kept.add(p);
      add(p.text);
      grew = true;
    }
  }
  // One source per run of kept lines, at its own line numbers.
  const sources: Source[] = [];
  for (const s of src.sources) {
    const lines = s.text.split("\n");
    const use = new Set<number>();
    // Inside a class, dropped methods leave blank lines: the class stays one piece, at its line numbers.
    const blank = new Set<number>();
    for (const p of kept) if (p.s === s) for (let l = p.from; l <= p.to; l++) use.add(l), p.without.has(l) && blank.add(l);
    for (const p of kept) if (p.s === s) for (let l = p.from; l <= p.to; l++) if (!p.without.has(l)) blank.delete(l);
    const sorted = [...use].sort((x, y) => x - y);
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      while (sorted[j + 1] === sorted[j] + 1) j++;
      sources.push({ path: s.path, firstLine: sorted[i], text: lines.slice(sorted[i] - s.firstLine, sorted[j] - s.firstLine + 1).map((l, k) => (blank.has(sorted[i] + k) ? "" : l)).join("\n") });
      i = j + 1;
    }
  }
  return { ...src, sources };
}
