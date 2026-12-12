/** The library functions, constants and container methods simulated code can call. No VS Code imports. */
import type { TypeRef } from "./ast.js";
import type { Interp } from "./interp.js";
import { ANY, Arr, basicType, Cell, copyVal, Dict, DOUBLE, FLOAT, FN, format, INT, isNum, NULL, Obj, plain, Stop, UNDEF, Unsupported, wrapInt, type Fn, type Ptr, type SimType, type Val } from "./values.js";

export interface Native {
  /** `name` is the name it was called by (a trailing f asks for a float); `type` its first template argument. */
  run: (sim: Interp, args: Cell[], name: string, type?: SimType) => Val | Cell;
  /** Works on each component of a vector (shaders). */
  each?: boolean;
}

const n = (sim: Interp, c: Cell | undefined) => {
  const v = c && sim.read(c);
  if (v?.t.k === "bool") return Number(v.v);
  if (sim.sem.js && v && !isNum(v.t)) return v.t.k === "null" ? 0 : Number(v.v);
  if (!v || !isNum(v.t)) throw new Unsupported(`a number was expected, not ${v ? format(v, sim.sem) : "nothing"}`);
  return Number(v.v);
};

/** The type a math function gives: float for floats (and `sqrtf`), else double. */
function floatType(sim: Interp, args: Cell[], name: string): SimType {
  if (sim.sem.js) return basicType("number", "js", 64)!;
  if (/[a-z]f$/.test(name) && NATIVE[name.slice(0, -1)]) return FLOAT;
  const types = args.map((a) => a.val?.t).filter((t): t is SimType => !!t && isNum(t));
  const overloads = ["cpp", "shader", "other"].includes(sim.src.family);
  if (overloads && types.some((t) => t.k === "float") && types.every((t) => t.k === "float" && t.bits === 32)) return FLOAT;
  return sim.src.family === "shader" ? FLOAT : DOUBLE;
}
const real = (t: SimType, v: number): Val => ({ t, v: t.k === "float" && t.bits === 32 ? Math.fround(v) : v });

const math = (f: (...x: number[]) => number): Native => ({
  each: true,
  run: (sim, args, name) => {
    const v = f(...args.map((a) => n(sim, a)));
    if (Number.isNaN(v) && !args.some((a) => Number.isNaN(n(sim, a)))) sim.warn(`${name}(${args.map((a) => format(a.val, sim.sem)).join(", ")}) has no real result: gives ${format(real(DOUBLE, v), sim.sem)}`);
    return real(floatType(sim, args, name), v);
  },
});

/** min and max: any number of values of one type, or one list. */
const extreme = (sign: number): Native => ({
  each: true,
  run: (sim, args, name) => {
    let cells = args;
    const first = args[0] && sim.read(args[0]);
    if (first?.v instanceof Arr) cells = first.v.cells;
    let less: ((a: Val, b: Val) => boolean) | undefined;
    const last = cells[cells.length - 1];
    if (last?.val?.t.k === "fn") {
      cells = cells.slice(0, -1);
      less = (a, b) => sim.truthy(sim.value(sim.callValue(last.val!, [new Cell(a), new Cell(b)])));
    }
    if (!cells.length) return sim.sem.js ? real(basicType("number", "js", 64)!, -sign * -Infinity) : sim.num(0);
    let t = sim.read(cells[0]).t;
    for (const c of cells) if (isNum(t)) t = sim.common(t, sim.read(c).t);
    if (/f$/.test(name)) t = FLOAT;
    let best = cells[0];
    for (const c of cells.slice(1)) {
      const [a, b] = [sim.read(c), sim.read(best)];
      if (less ? (sign < 0 ? less(a, b) : less(b, a)) : sim.truthy(sim.binop(sign < 0 ? "<" : ">", a, b))) best = c;
      if (!less && isNum(a.t) && Number.isNaN(Number(a.v)) && sim.sem.js) return a;
    }
    const v = sim.read(best);
    return isNum(t) && isNum(v.t) ? sim.convert(v, t, true) : best;
  },
});

const range = (sim: Interp, a: Cell, b?: Cell): { cells: Cell[]; from: number; to: number } => {
  const [p, q] = [sim.read(a), b && sim.read(b)];
  if (p.v instanceof Arr) return { cells: p.v.cells, from: 0, to: q && isNum(q.t) ? Number(q.v) : p.v.cells.length };
  if (p.t.k !== "ptr" || !p.v) throw new Unsupported("a range was expected");
  const at = p.v as Ptr;
  const to = q?.t.k === "ptr" && q.v ? (q.v as Ptr).i : q && isNum(q.t) ? at.i + Number(q.v) : at.cells.length;
  return { cells: at.cells, from: at.i, to };
};

/** Sorts cells' values in place, stably, with the program's own comparison if it has one. */
function sortCells(sim: Interp, cells: Cell[], from: number, to: number, cmp?: Cell, text = false) {
  const vals = cells.slice(from, to).map((c) => sim.read(c));
  const f = cmp?.val && cmp.val.t.k !== "null" ? cmp.val : undefined;
  vals.sort((a, b) => {
    if (!f) {
      if (text) return plain(a, sim.sem) < plain(b, sim.sem) ? -1 : plain(a, sim.sem) > plain(b, sim.sem) ? 1 : 0;
      return sim.truthy(sim.binop("<", a, b)) ? -1 : sim.truthy(sim.binop("<", b, a)) ? 1 : 0;
    }
    const r = sim.value(sim.callValue(f, [new Cell(a), new Cell(b)]));
    if (r.t.k !== "bool") return Number(r.v);
    return r.v ? -1 : sim.truthy(sim.value(sim.callValue(f, [new Cell(b), new Cell(a)]))) ? 1 : 0;
  });
  vals.forEach((v, i) => (cells[from + i].val = v));
}

const half = {
  away: (x: number) => Math.sign(x) * Math.floor(Math.abs(x) + 0.5),
  even: (x: number) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x)),
};

const print = (newline: boolean): Native => ({
  run: (sim, args) => {
    const [first, ...rest] = args.map((a) => sim.read(a));
    let text: string;
    if (first?.t.k === "str" && /%[-+ 0#]*\d*(\.\d+)?(l|ll|z|h)?[a-zA-Z]/.test(first.v) && rest.length) {
      text = (first.v as string).replace(/%([-+ 0#]*)(\d*)(?:\.(\d+))?(?:l|ll|z|h)*([a-zA-Z%])/g, (all, flags: string, width: string, prec: string, kind: string) => {
        if (kind === "%") return "%";
        const v = rest.shift();
        if (!v) return all;
        const out = /[fFeg]/.test(kind) ? Number(v.v).toFixed(prec === undefined ? 6 : Number(prec)) : /[xX]/.test(kind) ? BigInt.asUintN(64, BigInt(v.v)).toString(16) : /[dui]/.test(kind) && (isNum(v.t) || v.t.k === "bool") ? String(kind === "u" && Number(v.v) < 0 ? BigInt.asUintN(32, BigInt(v.v)) : Number.isInteger(v.v) || typeof v.v === "bigint" ? v.v : Number(v.v)) : kind === "c" ? String.fromCodePoint(Number(v.v)) : plain(v, sim.sem);
        return flags.includes("-") ? out.padEnd(Number(width)) : out.padStart(Number(width), flags.includes("0") ? "0" : " ");
      });
    } else if (first?.t.k === "str" && /\{\d/.test(first.v) && rest.length) text = (first.v as string).replace(/\{(\d+)[^}]*\}/g, (_, i: string) => (rest[Number(i)] ? plain(rest[Number(i)], sim.sem) : ""));
    else text = args.map((a) => plain(sim.read(a), sim.sem)).join(" ");
    sim.print(text + (newline ? "\n" : ""));
    return UNDEF;
  },
});
const asText: Native = { run: (sim, [a]) => sim.str(plain(sim.read(a), sim.sem)) };
const nothing: Native = { run: () => UNDEF };
const same: Native = { run: (_, args) => args[0] };
const toInt = (f: (x: number) => number): Native => ({ run: (sim, [a]) => sim.num(f(n(sim, a))) });
const toLong = (f: (x: number) => number): Native => ({ run: (sim, [a]) => sim.num(f(n(sim, a)), basicType("long", sim.src.family, sim.src.longBits)) });
const test = (f: (x: number) => boolean): Native => ({ run: (sim, [a]) => sim.bool(f(n(sim, a))) });
const cut = (f: (x: number) => number): Native => ({
  each: true,
  run: (sim, args, name, type) => {
    const v = real(floatType(sim, args, name), f(n(sim, args[0])));
    return type ? sim.convert(v, type, true) : sim.sem.name === "Python" || (sim.sem.name === "Java" && name === "round") ? sim.convert(v, basicType("long", sim.src.family, 64) ?? INT, true) : v;
  },
});
const roundWay = (sim: Interp, x: number) => (sim.sem.js || sim.sem.name === "Java" ? Math.floor(x + 0.5) : sim.sem.name === "C#" || sim.sem.name === "Python" ? half.even(x) : half.away(x));
const vector = (f: (sim: Interp, ...v: Obj[]) => Val | Cell): Native => ({
  run: (sim, args) => {
    const objs = args.map((a) => sim.read(a));
    if (objs.some((o) => !(o.v instanceof Obj))) throw new Unsupported("a vector was expected");
    return f(sim, ...objs.map((o) => o.v as Obj));
  },
});
const parts = (o: Obj) => [...o.fields.values()].map((c) => Number(c.val?.v ?? 0));
const vecOf = (sim: Interp, o: Obj, v: number[]) => sim.construct({ k: "class", cls: o.cls }, v.map((x) => new Cell(real(FLOAT, x))));
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

const abs: Native = {
  each: true,
  run: (sim, [a], name) => {
    const v = sim.read(a);
    if (v.t.k !== "int" || name === "fabs" || name === "fabsf") return math(Math.abs).run(sim, [a], name);
    return Number(v.v) < 0 ? sim.arith("-", sim.num(0, v.t), v) : v;
  },
};

export const NATIVE: Record<string, Native> = Object.assign(Object.create(null), {
  sqrt: math(Math.sqrt), cbrt: math(Math.cbrt), sin: math(Math.sin), cos: math(Math.cos), tan: math(Math.tan), asin: math(Math.asin), acos: math(Math.acos), atan: math((y, x) => (x === undefined ? Math.atan(y) : Math.atan2(y, x))),
  sinh: math(Math.sinh), cosh: math(Math.cosh), tanh: math(Math.tanh), exp: math(Math.exp), exp2: math((x) => 2 ** x), log: math((x, b) => (b === undefined ? Math.log(x) : Math.log(x) / Math.log(b))), ln: math(Math.log),
  log2: math(Math.log2), log10: math(Math.log10), log1p: math(Math.log1p), expm1: math(Math.expm1), pow: math(Math.pow), atan2: math(Math.atan2), hypot: math(Math.hypot), fmod: math((a, b) => a % b),
  degrees: math((x) => (x * 180) / Math.PI), radians: math((x) => (x * Math.PI) / 180), fract: math((x) => x - Math.floor(x)), frac: math((x) => x - Math.floor(x)), saturate: math((x) => Math.min(1, Math.max(0, x))),
  clamp01: math((x) => Math.min(1, Math.max(0, x))), step: math((e, x) => (x < e ? 0 : 1)), inversesqrt: math((x) => 1 / Math.sqrt(x)), rsqrt: math((x) => 1 / Math.sqrt(x)), copysign: math((a, b) => (Object.is(Math.sign(b), -0) || b < 0 ? -Math.abs(a) : Math.abs(a))),
  smoothstep: math((a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }),
  fma: math((a, b, c) => a * b + c), fdim: math((a, b) => Math.max(0, a - b)), fmin: math(Math.min), fmax: math(Math.max), ldexp: math((a, b) => a * 2 ** b),
  floor: cut(Math.floor), ceil: cut(Math.ceil), trunc: cut(Math.trunc), truncate: cut(Math.trunc), fix: cut(Math.trunc), nearbyint: cut(half.even), rint: cut(half.even),
  ceiling: cut(Math.ceil),
  round: { each: true, run: (sim: Interp, args: Cell[], name: string) => {
    const digits = args[1] && isNum(sim.read(args[1]).t) ? n(sim, args[1]) : 0;
    if (digits) return real(floatType(sim, args.slice(0, 1), name), Number(n(sim, args[0]).toFixed(digits)));
    return cut((x) => roundWay(sim, x)).run(sim, args.slice(0, 1), name);
  } },
  floorToInt: toInt(Math.floor), ceilToInt: toInt(Math.ceil), roundToInt: toInt(half.even),
  lround: toLong(half.away), lrint: toLong(half.even),
  floordiv: { run: (sim, [a, b]) => {
    const [x, y] = [sim.read(a), sim.read(b)];
    if (Number(y.v) === 0) throw new Stop("division by zero: ZeroDivisionError");
    if (x.t.k === "int" && y.t.k === "int") {
      const [p, q] = [BigInt(x.v), BigInt(y.v)];
      const d = p / q;
      return { t: x.t, v: wrapInt(p % q !== 0n && p < 0n !== q < 0n ? d - 1n : d, x.t).v };
    }
    return real(DOUBLE, Math.floor(Number(x.v) / Number(y.v)));
  } },
  abs, fabs: abs, labs: abs, llabs: abs, absi: abs,
  sign: { each: true, run: (sim, [a], name) => (name === "signf" ? real(FLOAT, n(sim, a) >= 0 ? 1 : -1) : sim.convert(sim.num(Math.sign(n(sim, a))), sim.sem.js ? DOUBLE : sim.read(a).t, true)) },
  min: extreme(-1), max: extreme(1),
  clamp: { each: true, run: (sim, [x, a, b], name) => NATIVE.min.run(sim, [new Cell(sim.value(NATIVE.max.run(sim, [x, a], name))), b], name) },
  lerp: { each: true, run: (sim, args, name) => {
    const [a, b] = args.map((x) => n(sim, x));
    const t = /^lerpf$/.test(name) ? Math.min(1, Math.max(0, n(sim, args[2]))) : n(sim, args[2]);
    return real(floatType(sim, args, name), a + (b - a) * t);
  } },
  mix: math((a, b, t) => a + (b - a) * t),
  isnan: test(Number.isNaN), isNaN: test(Number.isNaN), naN: test(Number.isNaN), isNan: test(Number.isNaN), isinf: test((x) => Math.abs(x) === Infinity), isInfinity: test((x) => Math.abs(x) === Infinity), isInfinite: test((x) => Math.abs(x) === Infinity),
  isfinite: test(Number.isFinite), isFinite: test(Number.isFinite), isInteger: test(Number.isInteger), signbit: test((x) => x < 0 || Object.is(x, -0)),
  floorMod: { run: (sim, [a, b]) => { const [x, y] = [n(sim, a), n(sim, b)]; return sim.num(((x % y) + y) % y, sim.read(a).t); } },
  imul: { run: (sim, [a, b]) => real(basicType("number", "js", 64)!, Math.imul(n(sim, a), n(sim, b))) }, fround: math(Math.fround),

  swap: { run: (sim, [a, b]) => {
    const [x, y] = [copyVal(sim.read(a), sim.sem), copyVal(sim.read(b), sim.sem)];
    sim.store(a, y);
    sim.store(b, x);
    return UNDEF;
  } },
  exchange: { run: (sim, [a, b]) => { const old = copyVal(sim.read(a), sim.sem); sim.store(a, sim.read(b)); return old; } },
  move: same, forward: same, ref: same, cref: same, as_const: same, assume: nothing, forward_as_tuple: { run: (_, args) => ({ t: { k: "arr", elem: ANY }, v: new Arr(args) }) },
  make_pair: { run: (sim, [a, b]) => sim.pair(sim.read(a), new Cell(sim.read(b))) }, make_tuple: { run: (_, args) => ({ t: { k: "arr", elem: ANY }, v: new Arr(args.map((a) => new Cell(a.val))) }) },
  make_unique: { run: (sim, args, _n, t = ANY) => ({ t: { k: "ptr", to: t }, v: { cells: [new Cell(sim.construct(t, args, true), t)], i: 0 } }) }, make_shared: { run: (sim, args, _n, t = ANY) => NATIVE.make_unique.run(sim, args, "", t) },
  addressof: { run: (sim, [a]) => ({ t: { k: "ptr", to: sim.read(a).t }, v: { cells: [a], i: 0 } }) },
  begin: { run: (sim, [a]) => callMethod(sim, a, "begin", [])! }, end: { run: (sim, [a]) => callMethod(sim, a, "end", [])! }, size: { run: (sim, [a]) => callMethod(sim, a, "size", [])! }, len: { run: (sim, [a]) => callMethod(sim, a, "length", [])! }, append: { run: (sim, [a, ...r]) => { for (const x of r) callMethod(sim, a, "push_back", [x]); return a; } },
  next: { run: (sim, [p, k]) => sim.binop("+", sim.read(p), k ? sim.read(k) : sim.num(1)) }, prev: { run: (sim, [p, k]) => sim.binop("-", sim.read(p), k ? sim.read(k) : sim.num(1)) }, advance: { run: (sim, [p, k]) => { sim.store(p, sim.binop("+", sim.read(p), sim.read(k))); return UNDEF; } },
  sort: { run: (sim, [a, b, c]) => { const viaPtr = b?.val?.t.k === "ptr"; const r = range(sim, a, viaPtr ? b : undefined); sortCells(sim, r.cells, r.from, r.to, viaPtr ? c : b); return UNDEF; } },
  stable_sort: { run: (sim, args) => NATIVE.sort.run(sim, args, "") },
  reverse: { run: (sim, [a, b]) => { const r = range(sim, a, b); const vals = r.cells.slice(r.from, r.to).map((c) => c.val).reverse(); vals.forEach((v, i) => (r.cells[r.from + i].val = v)); return UNDEF; } },
  fill: { run: (sim, args) => { const r = range(sim, args[0], args.length > 2 ? args[1] : undefined); for (let i = r.from; i < r.to; i++) sim.store(r.cells[i], sim.read(args[args.length - 1])); return UNDEF; } },
  iota: { run: (sim, [a, b, c]) => { const r = range(sim, a, b); let v = sim.read(c); for (let i = r.from; i < r.to; i++) { sim.store(r.cells[i], v); v = sim.binop("+", v, sim.num(1)); } return UNDEF; } },
  accumulate: { run: (sim, [a, b, c, f]) => { const r = range(sim, a, b); return r.cells.slice(r.from, r.to).reduce((s, x) => (f ? sim.value(sim.callValue(sim.read(f), [new Cell(s), x])) : sim.convert(sim.binop("+", s, sim.read(x)), s.t, true)), sim.read(c)); } },
  reduce: { run: (sim, args) => NATIVE.accumulate.run(sim, args, "") },
  copy: { run: (sim, [a, b, c]) => { if (!b) return copyVal(sim.read(a), { ...sim.sem, copies: true }); const r = range(sim, a, b); const to = range(sim, c); r.cells.slice(r.from, r.to).map((x) => sim.read(x)).forEach((v, i) => sim.store(sim.target({ t: { k: "ptr", to: ANY }, v: { cells: to.cells, i: to.from + i } }), v)); return UNDEF; } },
  find: { run: (sim, [a, b, v]) => { const r = range(sim, a, b); let i = r.from; while (i < r.to && !sim.truthy(sim.binop("==", sim.read(r.cells[i]), sim.read(v)))) i++; return { t: { k: "ptr", to: ANY }, v: { cells: r.cells, i } }; } },
  find_if: { run: (sim, [a, b, f]) => { const r = range(sim, a, b); let i = r.from; while (i < r.to && !sim.truthy(sim.value(sim.callValue(sim.read(f), [r.cells[i]])))) i++; return { t: { k: "ptr", to: ANY }, v: { cells: r.cells, i } }; } },
  count: { run: (sim, [a, b, v]) => { const r = range(sim, a, b); return sim.num(r.cells.slice(r.from, r.to).filter((c) => sim.truthy(sim.binop("==", sim.read(c), sim.read(v)))).length); } },
  distance: { run: (sim, [a, b]) => (sim.read(a).v instanceof Obj ? NATIVE.length.run(sim, [new Cell(sim.binop("-", sim.read(a), sim.read(b)))], "") : sim.binop("-", sim.read(b), sim.read(a))) },
  max_element: { run: (sim, [a, b]) => { const r = range(sim, a, b); let best = r.from; for (let i = best + 1; i < r.to; i++) if (sim.truthy(sim.binop(">", sim.read(r.cells[i]), sim.read(r.cells[best])))) best = i; return { t: { k: "ptr", to: ANY }, v: { cells: r.cells, i: best } }; } },
  min_element: { run: (sim, [a, b]) => { const r = range(sim, a, b); let best = r.from; for (let i = best + 1; i < r.to; i++) if (sim.truthy(sim.binop("<", sim.read(r.cells[i]), sim.read(r.cells[best])))) best = i; return { t: { k: "ptr", to: ANY }, v: { cells: r.cells, i: best } }; } },
  memcpy: { run: (sim, [to, from, bytes]) => { const [p, q] = [range(sim, to), range(sim, from)]; const t = sim.read(q.cells[q.from]).t; const count = n(sim, bytes) / (isNum(t) ? t.bits / 8 : 8); for (let i = 0; i < count; i++) sim.store(sim.target({ t: { k: "ptr", to: ANY }, v: { cells: p.cells, i: p.from + i } }), sim.deref({ t: { k: "ptr", to: ANY }, v: { cells: q.cells, i: q.from + i } })); return UNDEF; } },
  memset: { run: (sim, [to, v]) => { const p = range(sim, to); if (n(sim, v) !== 0) throw new Unsupported("memset with a value other than 0"); for (let i = p.from; i < p.cells.length; i++) p.cells[i].val = sim.zero(p.cells[i].t ?? p.cells[i].val?.t ?? INT); return UNDEF; } },

  to_string: { run: (sim, [a]) => sim.str(isNum(sim.read(a).t) && sim.read(a).t.k === "float" ? n(sim, a).toFixed(6) : plain(sim.read(a), sim.sem)) }, toString: asText, valueOf: asText, String: { run: (sim, [a]) => sim.str(a ? plain(sim.read(a), sim.sem) : "") }, str: { run: (sim, [a]) => sim.str(plain(sim.read(a), sim.sem)) },
  stoi: { run: (sim, [a]) => sim.num(parseInt(plain(sim.read(a), sim.sem), 10)) }, atoi: { run: (sim, [a]) => sim.num(parseInt(plain(sim.read(a), sim.sem), 10) || 0) }, stof: { run: (sim, [a]) => real(FLOAT, parseFloat(plain(sim.read(a), sim.sem))) }, stod: { run: (sim, [a]) => real(DOUBLE, parseFloat(plain(sim.read(a), sim.sem))) },
  parseInt: { run: (sim, [a, r]) => { const v = parseInt(plain(sim.read(a), sim.sem), r ? n(sim, r) : 10); return sim.sem.js ? real(basicType("number", "js", 64)!, v) : sim.num(v); } }, parseFloat: { run: (sim, [a]) => real(sim.sem.js ? basicType("number", "js", 64)! : FLOAT, parseFloat(plain(sim.read(a), sim.sem))) },
  Number: { run: (sim, [a]) => real(basicType("number", "js", 64)!, Number(sim.read(a).v)) }, Boolean: { run: (sim, [a]) => sim.bool(sim.truthy(sim.read(a))) }, BigInt: { run: (sim, [a]) => ({ t: basicType("bigint", "js", 64)!, v: BigInt(sim.read(a).v) }) },
  isDigit: { run: (sim, [a]) => sim.bool(/^\d$/.test(plain(sim.read(a), sim.sem))) }, isdigit: { run: (sim, [a]) => sim.bool(n(sim, a) >= 48 && n(sim, a) <= 57) }, isalpha: { run: (sim, [a]) => sim.bool(/[a-z]/i.test(String.fromCodePoint(n(sim, a)))) }, isspace: { run: (sim, [a]) => sim.bool(/\s/.test(String.fromCodePoint(n(sim, a)))) },
  tolower: { run: (sim, [a]) => ({ t: sim.read(a).t, v: String.fromCodePoint(n(sim, a)).toLowerCase().codePointAt(0)! }) }, toupper: { run: (sim, [a]) => ({ t: sim.read(a).t, v: String.fromCodePoint(n(sim, a)).toUpperCase().codePointAt(0)! }) },
  strcmp: { run: (sim, [a, b]) => { const [x, y] = [a, b].map((c) => plain(sim.read(c), sim.sem)); return sim.num(x < y ? -1 : x > y ? 1 : 0); } },
  strlen: { run: (sim, [a]) => sim.size(plain(sim.convert(sim.read(a), { k: "str" }), sim.sem).length) },

  printf: print(false), fprintf: { run: (sim, args) => print(false).run(sim, args.slice(1), "") }, puts: print(true), print: print(true), println: print(true), writeLine: print(true), write: print(false), log_: print(true),
  "console.log": print(true), "console.warn": print(true), "console.error": print(true), "Debug.Log": print(true),
  assert: { run: (sim, [a, m]) => { if (!sim.truthy(sim.read(a))) throw new Stop(`assertion failed${m?.val?.t.k === "str" ? `: ${m.val.v}` : ""}`); return UNDEF; } }, ASSERT: { run: (sim, args) => NATIVE.assert.run(sim, args, "") },
  free: nothing, ignore: nothing, unused: nothing, UNUSED: nothing, launder: same,
  runtime_error: { run: (sim, [a], name) => sim.error(name, a?.val) }, logic_error: { run: (sim, [a], name) => sim.error(name, a?.val) }, invalid_argument: { run: (sim, [a], name) => sim.error(name, a?.val) }, out_of_range: { run: (sim, [a], name) => sim.error(name, a?.val) }, Error: { run: (sim, [a], name) => sim.error(name, a?.val) },

  // Vectors, as shaders write them.
  dot: vector((_, a, b) => real(FLOAT, dot(parts(a), parts(b)))),
  length: { run: (sim, args) => (sim.read(args[0]).v instanceof Obj ? real(FLOAT, Math.sqrt(dot(parts(sim.read(args[0]).v), parts(sim.read(args[0]).v)))) : callMethod(sim, args[0], "length", [])!) },
  normalize: vector((sim, a) => { const v = parts(a); const l = Math.sqrt(dot(v, v)); return vecOf(sim, a, v.map((x) => x / l)); }),
  cross: vector((sim, a, b) => { const [x, y] = [parts(a), parts(b)]; return vecOf(sim, a, [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]); }),
  reflect: vector((sim, a, b) => { const [i, k] = [parts(a), parts(b)]; const d = 2 * dot(i, k); return vecOf(sim, a, i.map((x, j) => x - d * k[j])); }),

  // JavaScript's and other libraries' own.
  "Array.from": { run: (sim, [a, f]) => {
    const v = sim.read(a);
    const len = v.v instanceof Obj ? v.v.fields.get("length") : undefined;
    const cells = len ? Array.from({ length: n(sim, len) }, () => new Cell(UNDEF)) : sim.iterate(v).map((c) => new Cell(c.val));
    const out = f ? cells.map((c, i) => new Cell(sim.value(sim.callValue(sim.read(f), [c, new Cell(real(basicType("number", "js", 64)!, i))])))) : cells;
    return { t: { k: "arr", elem: ANY }, v: new Arr(out) };
  } },
  "Array.isArray": { run: (sim, [a]) => sim.bool(sim.read(a).v instanceof Arr) },
  "Object.keys": { run: (sim, [a]) => sim.arr(sim.iterate(sim.read(a), true).map((c) => c.val!)) },
  "Object.values": { run: (sim, [a]) => sim.arr([...(sim.read(a).v as Obj).fields.values()].map((c) => sim.read(c))) },
  "Object.entries": { run: (sim, [a]) => sim.arr([...(sim.read(a).v as Obj).fields].map(([k, c]) => sim.pair(sim.str(k), c))) },
  "Number.isInteger": test(Number.isInteger),
  "Arrays.fill": { run: (sim, args) => NATIVE.fill.run(sim, args, "") }, "Arrays.sort": { run: (sim, args) => NATIVE.sort.run(sim, args, "") }, "Arrays.toString": { run: (sim, [a]) => sim.str(format(sim.read(a), sim.sem)) },
  asList: { run: (_, args) => ({ t: { k: "arr", elem: args[0]?.val?.t ?? ANY }, v: new Arr(args.map((a) => new Cell(a.val))) }) }, of: { run: (_, args) => ({ t: { k: "arr", elem: args[0]?.val?.t ?? ANY }, v: new Arr(args.map((a) => new Cell(a.val))) }) },
} satisfies Record<string, Native>);

/** Library constants: `M_PI`, `Math.PI`, `INT_MAX`, `int.MaxValue`, `std::numeric_limits<float>::max()`. */
export function constant(sim: Interp, name: string, scope?: string, type?: TypeRef | object): Val | undefined {
  const { family } = sim.src;
  const num = (v: number, t: SimType = scope === "Mathf" || scope === "MathF" ? FLOAT : sim.sem.js ? basicType("number", "js", 64)! : DOUBLE) => real(t, v);
  const limits = (t: SimType, which: string): Val | undefined => {
    if (t.k === "int") {
      const bits = t.bits || 64;
      const max = t.signed ? 2n ** BigInt(bits - 1) - 1n : 2n ** BigInt(bits) - 1n;
      const v = which === "max" ? max : t.signed ? -max - 1n : 0n;
      return { t, v: wrapInt(v, t).v };
    }
    if (t.k !== "float") return undefined;
    const f = t.bits === 32;
    const of: Record<string, number> = { max: f ? 3.4028234663852886e38 : Number.MAX_VALUE, lowest: f ? -3.4028234663852886e38 : -Number.MAX_VALUE, min: f ? 1.1754943508222875e-38 : 2.2250738585072014e-308, epsilon: f ? 2 ** -23 : Number.EPSILON, infinity: Infinity, quiet_NaN: NaN };
    return which in of ? { t, v: of[which] } : undefined;
  };
  if (scope === "numeric_limits") {
    const t = type && "name" in type ? sim.type(type as TypeRef) : undefined;
    return t && limits(t, name.replace("()", "").replace(/^lowest$/, t.k === "int" ? "min" : "lowest"));
  }
  if (scope && ["PI", "Pi", "pi", "E", "Epsilon", "Deg2Rad", "Rad2Deg", "Infinity", "NegativeInfinity", "Tau"].includes(name)) {
    const v = { PI: Math.PI, Pi: Math.PI, pi: Math.PI, E: Math.E, Epsilon: scope === "Mathf" ? 1.401298e-45 : 5e-324, Deg2Rad: Math.PI / 180, Rad2Deg: 180 / Math.PI, Infinity, NegativeInfinity: -Infinity, Tau: 2 * Math.PI }[name];
    if (/^(Math|MathF|Mathf|math|float|double|std|numbers)$/.test(scope)) return num(v!, scope === "float" ? FLOAT : undefined);
  }
  if (scope) {
    const t = basicType(scope, family, 64);
    const which = { MaxValue: "max", MAX_VALUE: "max", MAX: "max", max: "max", MinValue: "lowest", MIN_VALUE: t?.k === "int" ? "min" : "lowest", MIN: "lowest", min: "min", PositiveInfinity: "infinity", POSITIVE_INFINITY: "infinity", NaN: "quiet_NaN", EPSILON: "epsilon", MAX_SAFE_INTEGER: "safe" }[name];
    if (which === "safe") return num(Number.MAX_SAFE_INTEGER);
    if (t && which) return limits(t, t.k === "int" && which === "lowest" ? "min" : which);
    if (scope !== "std") return undefined;
  }
  switch (name) {
    case "M_PI": case "PI": case "pi": return num(Math.PI, name === "PI" && family === "shader" ? FLOAT : DOUBLE);
    case "M_PI_2": return num(Math.PI / 2);
    case "M_PI_4": return num(Math.PI / 4);
    case "M_E": return num(Math.E);
    case "M_SQRT2": return num(Math.SQRT2);
    case "INFINITY": case "HUGE_VALF": return real(FLOAT, Infinity);
    case "Infinity": return sim.sem.js ? num(Infinity) : undefined;
    case "NaN": return sim.sem.js ? num(NaN) : undefined;
    case "NAN": return real(FLOAT, NaN);
    case "FLT_MAX": return limits(FLOAT, "max");
    case "FLT_MIN": return limits(FLOAT, "min");
    case "FLT_EPSILON": return limits(FLOAT, "epsilon");
    case "DBL_MAX": return limits(DOUBLE, "max");
    case "DBL_EPSILON": return limits(DOUBLE, "epsilon");
    case "cout": case "cerr": case "clog": return { t: { k: "stream" }, v: name };
    case "endl": return sim.str("\n");
    case "npos": return { t: basicType("size_t", "cpp", 64)!, v: 2n ** 64n - 1n };
  }
  const m = /^(U?)(INT|CHAR|SHRT|LONG|LLONG|INT8|INT16|INT32|INT64|SIZE)_(MAX|MIN)$/.exec(name);
  if (m) {
    const bits = { INT: 32, CHAR: 8, SHRT: 16, LONG: sim.src.longBits, LLONG: 64, INT8: 8, INT16: 16, INT32: 32, INT64: 64, SIZE: 64 }[m[2]]!;
    const t: SimType = { k: "int", name: m[2] === "INT" ? (m[1] ? "unsigned int" : "int") : m[2] === "SIZE" ? "size_t" : `${m[1] ? "u" : ""}int${bits}_t`, bits, signed: !m[1] && m[2] !== "SIZE" };
    return limits(t, m[3] === "MAX" ? "max" : "min");
  }
  if (sim.sem.js && NATIVE[name]) return { t: FN, v: { native: (args) => NATIVE[name].run(sim, args, name) } satisfies Fn };
  return undefined;
}

/** A library method or property of a value (`v.size()`, `items.length`); undefined when there's none by that name. */
export function callMethod(sim: Interp, self: Cell, name: string, args: Cell[]): Val | Cell | undefined {
  const v = sim.read(self);
  if (v.v instanceof Arr) return arrayMethod(sim, v, v.v, name, args);
  if (v.v instanceof Dict) return dictMethod(sim, v, v.v, name, args);
  if (v.t.k === "str") return stringMethod(sim, self, v.v, name, args);
  if (isNum(v.t)) {
    if (name === "toFixed") return sim.str(n(sim, self).toFixed(args[0] ? n(sim, args[0]) : 0));
    if (name === "toString" || name === "ToString") return sim.str(args[0]?.val && isNum(args[0].val.t) ? n(sim, self).toString(n(sim, args[0])) : plain(v, sim.sem));
    if (name === "equals" || name === "Equals") return sim.binop("==", v, sim.read(args[0]));
    if (name === "compareTo" || name === "CompareTo") return sim.num(Math.sign(Number(v.v) - n(sim, args[0])));
  }
  if (v.v instanceof Obj) {
    if (["what", "getMessage", "Message"].includes(name)) return v.v.fields.get("message");
    if (["getKey", "getValue"].includes(name)) return v.v.fields.get(name.slice(3).toLowerCase());
    if (name === "hasOwnProperty") return sim.bool(v.v.fields.has(plain(sim.read(args[0]), sim.sem)));
    if (name === "equals" || name === "Equals") return sim.bool(v.v === sim.read(args[0]).v);
  }
  return undefined;
}

function arrayMethod(sim: Interp, v: Val, a: Arr, name: string, args: Cell[]): Val | Cell | undefined {
  const { cells } = a;
  const elem = v.t.k === "arr" ? v.t.elem : ANY;
  const val = (i: number) => sim.read(args[i]);
  const call = (f: Cell, ...xs: Cell[]) => sim.value(sim.callValue(sim.read(f), xs));
  const yes = (f: Cell, c: Cell, i: number) => sim.truthy(call(f, c, idx(i)));
  const idx = (i: number) => new Cell(sim.sem.js ? real(basicType("number", "js", 64)!, i) : sim.num(i));
  const count = (i: number): Val => (sim.sem.js ? real(basicType("number", "js", 64)!, i) : sim.num(i));
  const make = (c: Cell[]): Val => ({ t: { k: "arr", elem, name: v.t.k === "arr" ? v.t.name : undefined }, v: new Arr(c) });
  const ptr = (i: number): Val => ({ t: { k: "ptr", to: elem }, v: { cells, i } });
  const add = (x: Val) => new Cell(sim.convert(x, elem), elem.k === "any" ? undefined : elem);
  const none = () => {
    if (!cells.length) throw new Stop(`${name}() on an empty ${sim.sem.garbage ? "container: undefined behaviour" : "list"}`);
  };
  const same = (c: Cell, x: Val) => sim.truthy(sim.binop(sim.sem.js ? "===" : "==", sim.read(c), x));
  const at = (i: number) => (i < 0 ? Math.max(0, cells.length + i) : Math.min(i, cells.length));
  switch (name) {
    case "size": case "length": case "Length": case "Count": case "count":
      if (args[0] && name.toLowerCase() === "count") return count(cells.filter((c, i) => yes(args[0], c, i)).length);
      return sim.size(cells.length);
    case "ssize": return sim.num(cells.length, basicType("int64_t", "cpp", 64));
    case "empty": case "isEmpty": return sim.bool(!cells.length);
    case "push_back": case "Add": case "add": case "addLast": case "append": case "Enqueue": case "offer": case "Push":
      if (args.length === 2) {
        cells.splice(Number(val(0).v), 0, add(val(1)));
        return UNDEF;
      }
      cells.push(add(val(0)));
      return name === "add" || name === "offer" ? sim.bool(true) : UNDEF;
    case "emplace_back": case "emplace": cells.push(new Cell(elem.k === "class" ? sim.construct(elem, args, true) : sim.convert(val(0), elem), elem)); return cells[cells.length - 1];
    case "push": for (let i = 0; i < args.length; i++) cells.push(add(val(i))); return sim.sem.js ? sim.size(cells.length) : UNDEF;
    case "push_front": case "addFirst": case "unshift": cells.unshift(...args.map((_, i) => add(val(i)))); return sim.size(cells.length);
    case "pop_back": none(); cells.pop(); return UNDEF;
    case "pop_front": none(); cells.shift(); return UNDEF;
    case "pop": case "Pop": case "removeLast": {
      if (!cells.length && sim.sem.js) return UNDEF;
      none();
      // A std::queue pops its front, a stack its back.
      const c = v.t.k === "arr" && v.t.name?.startsWith("queue") ? cells.shift()! : cells.pop()!;
      return sim.sem.garbage ? UNDEF : sim.read(c);
    }
    case "shift": case "Dequeue": case "poll": case "removeFirst": if (!cells.length) { if (sim.sem.js) return UNDEF; if (name === "poll") return NULL; none(); } return sim.read(cells.shift()!);
    case "top": case "Peek": case "peek": case "back": case "Last": case "getLast":
      if (!cells.length && name === "peek") return NULL;
      none();
      return v.t.k === "arr" && /^(queue|Queue|ArrayDeque)/.test(v.t.name ?? "") && /eek/.test(name) ? cells[0] : cells[cells.length - 1];
    case "front": case "First": case "getFirst": none(); return cells[0];
    case "clear": case "Clear": cells.length = 0; return UNDEF;
    case "reserve": case "shrink_to_fit": case "EnsureCapacity": case "ensureCapacity": return UNDEF;
    case "capacity": return sim.size(cells.length);
    case "resize": { const want = Number(val(0).v); while (cells.length < want) cells.push(new Cell(args[1] ? sim.convert(val(1), elem) : sim.zero(elem), elem)); cells.length = want; return UNDEF; }
    case "assign": { const want = Number(val(0).v); cells.length = 0; for (let i = 0; i < want; i++) cells.push(add(val(1))); return UNDEF; }
    case "begin": case "cbegin": case "data": return ptr(0);
    case "end": case "cend": return ptr(cells.length);
    case "at": case "get": case "ElementAt": { const i = Number(val(0).v); if (sim.sem.js) return cells[i < 0 ? cells.length + i : i] ?? UNDEF; if (sim.sem.name === "C++" && !(i in cells)) throw new Stop(`at(${i}) throws std::out_of_range (length ${cells.length})`); return sim.at(v, i); }
    case "set": { const c = sim.at(v, Number(val(0).v)); const old = sim.read(c); sim.store(c, val(1)); return old; }
    case "fill": case "Fill": for (const c of cells) c.val = sim.convert(val(0), elem); return v;
    case "insert": case "Insert": {
      const p = val(0);
      const i = p.t.k === "ptr" ? (p.v as Ptr).i : Number(p.v);
      cells.splice(i, 0, add(val(1)));
      return ptr(i);
    }
    case "erase": { const [p, q] = [val(0).v as Ptr, args[1] ? (val(1).v as Ptr) : undefined]; cells.splice(p.i, q ? q.i - p.i : 1); return ptr(p.i); }
    case "RemoveAt": case "remove": case "Remove": {
      const byIndex = name === "RemoveAt" || (name === "remove" && sim.sem.name === "Java" && val(0).t.k === "int" && elem.k !== "int");
      const i = byIndex ? Number(val(0).v) : cells.findIndex((c) => same(c, val(0)));
      if (i < 0) return sim.bool(false);
      const c = sim.at(v, i);
      cells.splice(i, 1);
      return byIndex ? sim.read(c) : sim.bool(true);
    }
    case "swap": { const b = val(0).v as Arr; [a.cells, b.cells] = [b.cells, a.cells]; return UNDEF; }
    case "indexOf": case "IndexOf": return count(cells.findIndex((c) => same(c, val(0))));
    case "includes": case "contains": case "Contains": return sim.bool(cells.some((c) => same(c, val(0))));
    case "join": return sim.str(cells.map((c) => plain(sim.read(c), sim.sem)).join(args[0] ? val(0).v : ","));
    case "slice": case "subList": case "GetRange": { const from = args[0] ? at(Number(val(0).v)) : 0; const to = args[1] ? (name === "GetRange" ? from + Number(val(1).v) : at(Number(val(1).v))) : cells.length; const part = cells.slice(from, to); return make(sim.sem.name === "Go" ? part : part.map((c) => new Cell(c.val, c.t))); }
    case "concat": return make([...cells, ...args.flatMap((x) => (sim.read(x).v instanceof Arr ? (sim.read(x).v as Arr).cells : [x]))].map((c) => new Cell(c.val, c.t)));
    case "splice": { const from = at(Number(val(0).v)); return make(cells.splice(from, args[1] ? Number(val(1).v) : cells.length - from, ...args.slice(2).map((c) => new Cell(c.val)))); }
    case "reverse": case "Reverse": { const vals = cells.map((c) => c.val).reverse(); vals.forEach((x, i) => (cells[i].val = x)); return v; }
    case "sort": case "Sort": sortCells(sim, cells, 0, cells.length, args[0], sim.sem.js); return v;
    case "map": case "Select": return { t: { k: "arr", elem: ANY }, v: new Arr(cells.map((c, i) => new Cell(call(args[0], c, idx(i))))) };
    case "filter": case "Where": return make(cells.filter((c, i) => yes(args[0], c, i)).map((c) => new Cell(c.val, c.t)));
    case "forEach": case "ForEach": cells.forEach((c, i) => call(args[0], c, idx(i))); return UNDEF;
    case "some": case "Any": case "Exists": return sim.bool(args[0] ? cells.some((c, i) => yes(args[0], c, i)) : cells.length > 0);
    case "every": case "All": return sim.bool(cells.every((c, i) => yes(args[0], c, i)));
    case "find": case "Find": case "FirstOrDefault": return cells.find((c, i) => yes(args[0], c, i)) ?? (sim.sem.js ? UNDEF : sim.zero(elem));
    case "findIndex": case "FindIndex": return count(cells.findIndex((c, i) => yes(args[0], c, i)));
    case "reduce": case "Aggregate": {
      const fn = sim.sem.js ? args[0] : args[args.length - 1];
      const init = args.length > 1 ? (sim.sem.js ? args[1] : args[0]) : undefined;
      if (!init && !cells.length) throw new Stop("reduce of an empty array with no initial value: TypeError");
      return cells.slice(init ? 0 : 1).reduce((s, c, i) => call(fn, new Cell(s), c, idx(init ? i : i + 1)), sim.read(init ?? cells[0]));
    }
    case "Sum": case "sum": return cells.map((c) => (args[0] ? call(args[0], c) : sim.read(c))).reduce((s, x) => sim.binop("+", s, x), sim.zero(args[0] || elem.k === "any" ? (cells[0] ? (args[0] ? call(args[0], cells[0]).t : sim.read(cells[0]).t) : INT) : elem));
    case "Max": case "Min": return NATIVE[name.toLowerCase()].run(sim, cells, "");
    case "ToArray": case "ToList": case "clone": case "Clone": case "toArray": case "AsSpan": case "stream": return make(cells.map((c) => new Cell(c.val && copyVal(c.val, sim.sem), c.t)));
    case "keys": return sim.arr(cells.map((_, i) => count(i)));
    case "entries": return sim.arr(cells.map((c, i) => sim.pair(count(i), c)));
  }
  return undefined;
}

function dictMethod(sim: Interp, v: Val, d: Dict, name: string, args: Cell[]): Val | Cell | undefined {
  const isMap = v.t.k === "map";
  const [keyT, valT] = v.t.k === "map" || v.t.k === "set" ? [v.t.key, v.t.val] : [ANY, ANY];
  const key = () => sim.convert(sim.read(args[0]), keyT);
  const entry = () => d.entries.get(sim.key(key()));
  const pairs = () => [...d.entries.values()].map((e) => (isMap ? new Cell(sim.pair(e.key, e.cell)) : new Cell(e.key)));
  const put = (val: Val) => {
    const k = key();
    const id = sim.key(k);
    const old = d.entries.get(id);
    if (old) old.cell.val = sim.convert(val, valT);
    else d.entries.set(id, { key: k, cell: new Cell(sim.convert(val, valT), valT) });
    return !old;
  };
  const at = (i: number, cells = pairs()): Val => ({ t: { k: "ptr", to: ANY }, v: { cells, i } });
  switch (name) {
    case "size": case "Count": return sim.size(d.entries.size);
    case "count": return sim.num(entry() ? 1 : 0);
    case "empty": case "isEmpty": return sim.bool(!d.entries.size);
    case "has": case "containsKey": case "ContainsKey": case "contains": case "Contains": return sim.bool(!!entry());
    case "get": case "at": case "getOrDefault": case "GetValueOrDefault": {
      const e = entry();
      if (e) return e.cell;
      if (args[1]) return args[1];
      if (name === "at") throw new Stop(`at(${format(key(), sim.sem)}) throws std::out_of_range`);
      return sim.sem.js ? UNDEF : NULL;
    }
    case "set": case "put": case "putIfAbsent": if (name !== "putIfAbsent" || !entry()) put(sim.read(args[1])); return sim.sem.js ? v : UNDEF;
    case "add": case "Add": case "insert": case "emplace": {
      const x = sim.read(args[0]);
      if (isMap && x.v instanceof Obj && args.length === 1) {
        const [k, val] = [...x.v.fields.values()];
        args = [k, val];
      } else if (isMap && x.v instanceof Arr && args.length === 1) args = x.v.cells;
      if (isMap && entry() && name === "Add") throw new Stop("the key is already in the dictionary: ArgumentException");
      if (isMap && entry()) return UNDEF;
      const added = put(isMap ? sim.read(args[1]) : sim.bool(true));
      return sim.sem.js ? v : sim.bool(added);
    }
    case "erase": case "delete": case "remove": case "Remove": {
      if (args[0].val?.t.k === "ptr") args = [[...sim.read(sim.target(args[0].val)).v.fields.values()][0] as Cell];
      const e = entry();
      d.entries.delete(sim.key(key()));
      return name === "remove" && isMap ? (e?.cell ?? NULL) : sim.bool(!!e);
    }
    case "clear": case "Clear": d.entries.clear(); return UNDEF;
    case "find": { const i = [...d.entries.keys()].indexOf(sim.key(key())); const cells = pairs(); return i < 0 ? at(cells.length, cells) : at(i, cells); }
    case "begin": return at(0);
    case "end": return at(d.entries.size);
    case "keys": case "Keys": case "keySet": return sim.arr([...d.entries.values()].map((e) => e.key), keyT);
    case "values": case "Values": return { t: { k: "arr", elem: valT }, v: new Arr([...d.entries.values()].map((e) => (isMap ? e.cell : new Cell(e.key)))) };
    case "entries": case "entrySet": return { t: { k: "arr", elem: ANY }, v: new Arr(pairs()) };
    case "forEach": for (const e of [...d.entries.values()]) sim.callValue(sim.read(args[0]), sim.sem.name === "Java" ? [new Cell(e.key), e.cell] : [isMap ? e.cell : new Cell(e.key), new Cell(e.key)]); return UNDEF;
  }
  return undefined;
}

function stringMethod(sim: Interp, self: Cell, s: string, name: string, args: Cell[]): Val | Cell | undefined {
  const num = (i: number) => n(sim, args[i]);
  const text = (i: number) => plain(sim.read(args[i]), sim.sem);
  const count = (i: number): Val => (sim.sem.js ? real(basicType("number", "js", 64)!, i) : sim.num(i));
  const char = (i: number): Val => ({ t: basicType("char", sim.src.family, 64)!, v: s.codePointAt(i) ?? 0 });
  const clampAt = (i: number) => Math.min(s.length, Math.max(0, i));
  switch (name) {
    case "size": case "length": case "Length": return sim.size(s.length);
    case "empty": case "isEmpty": return sim.bool(!s);
    case "c_str": case "data": case "toString": case "ToString": case "str": return sim.str(s);
    case "at": case "charAt": if (sim.sem.js) return sim.str(s[num(0)] ?? ""); if (!(num(0) in [...s])) throw new Stop(`index ${num(0)} is out of bounds (length ${s.length})`); return char(num(0));
    case "back": return char(s.length - 1);
    case "front": return char(0);
    case "charCodeAt": case "codePointAt": return count(s.codePointAt(num(0)) ?? NaN);
    case "substr": return sim.str(s.substr(num(0), args[1] ? num(1) : undefined));
    case "substring": return sim.str(s.substring(num(0), args[1] ? num(1) : undefined));
    case "Substring": return sim.str(s.substr(num(0), args[1] ? num(1) : undefined));
    case "slice": return sim.str(s.slice(num(0), args[1] ? num(1) : undefined));
    case "indexOf": case "IndexOf": return count(s.indexOf(text(0), args[1] ? num(1) : 0));
    case "find": { const i = s.indexOf(text(0), args[1] ? num(1) : 0); return i < 0 ? constant(sim, "npos") : sim.size(i); }
    case "includes": case "contains": case "Contains": return sim.bool(s.includes(text(0)));
    case "startsWith": case "StartsWith": case "starts_with": return sim.bool(s.startsWith(text(0)));
    case "endsWith": case "EndsWith": case "ends_with": return sim.bool(s.endsWith(text(0)));
    case "toUpperCase": case "ToUpper": return sim.str(s.toUpperCase());
    case "toLowerCase": case "ToLower": return sim.str(s.toLowerCase());
    case "trim": case "Trim": return sim.str(s.trim());
    case "repeat": return sim.str(s.repeat(num(0)));
    case "padStart": case "PadLeft": return sim.str(s.padStart(num(0), args[1] ? text(1) : " "));
    case "replace": case "Replace": return sim.str(sim.sem.js ? s.replace(text(0), text(1)) : s.split(text(0)).join(text(1)));
    case "split": case "Split": return sim.arr(s.split(args[0] ? text(0) : " ").map((x) => sim.str(x)), { k: "str" });
    case "toCharArray": case "ToCharArray": return sim.arr([...s].map((_, i) => char(i)), basicType("char", sim.src.family, 64));
    case "equals": case "Equals": return sim.bool(s === text(0));
    case "compareTo": case "compare": return sim.num(s < text(0) ? -1 : s > text(0) ? 1 : 0);
    case "push_back": case "append": self.val = sim.str(s + text(0)); return UNDEF;
    case "pop_back": self.val = sim.str(s.slice(0, -1)); return UNDEF;
    case "clear": self.val = sim.str(""); return UNDEF;
    case "insert": self.val = sim.str(s.slice(0, clampAt(num(0))) + text(1) + s.slice(clampAt(num(0)))); return UNDEF;
    case "begin": return { t: { k: "ptr", to: basicType("char", sim.src.family, 64)! }, v: { cells: [...s].map((_, i) => new Cell(char(i))), i: 0 } };
  }
  return undefined;
}
