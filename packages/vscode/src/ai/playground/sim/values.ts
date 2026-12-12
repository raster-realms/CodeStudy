/** The simulator's values and types, and how each language treats them. No VS Code imports. */
import type { Language } from "../../port/language.js";
import type { ClassDecl, FnDecl } from "./ast.js";

export type Family = Language["family"];

export type SimType =
  /** bits 0: an integer that never overflows (Python). Values are numbers up to 32 bits, else bigints. */
  | { k: "int"; name: string; bits: number; signed: boolean; char?: boolean; enumOf?: string }
  | { k: "float"; name: string; bits: 32 | 64 }
  | { k: "bool" | "str" | "null" | "void" | "any" | "fn" | "stream" }
  | { k: "class"; cls?: ClassDecl; targs?: Map<string, SimType | Val> }
  | { k: "arr"; elem: SimType; len?: number; name?: string; /** `{1, 2}` before it's given a type. */ braces?: boolean }
  | { k: "map" | "set"; key: SimType; val: SimType }
  | { k: "ptr"; to: SimType };

export interface Val {
  t: SimType;
  // Depends on t.k: number | bigint, boolean, string, Obj, Arr, Dict, Ptr | null, Fn. Checked by t.k everywhere.
  v: any;
}

/** A place in memory: a variable, a field, an array element. `val` is undefined until it's set. */
export class Cell {
  constructor(
    public val: Val | undefined,
    /** The declared type: what's stored is converted to it. Undefined takes anything. */
    public t?: SimType,
    /** A field whose type isn't known: only a problem if something reads it. */
    readonly unknown?: string,
  ) {}
}

export class Obj {
  fields = new Map<string, Cell>();
  constructor(
    readonly cls?: ClassDecl,
    readonly targs?: Map<string, SimType | Val>,
  ) {}
}
export class Arr {
  constructor(public cells: Cell[]) {}
}
/** A map or set: entries by a key made from the value. */
export class Dict {
  entries = new Map<string, { key: Val; cell: Cell }>();
}
/** A pointer or iterator: a position in a run of cells (a single variable is a run of one). */
export interface Ptr {
  cells: Cell[];
  i: number;
}
export interface Fn {
  decl?: FnDecl;
  env?: Scope;
  self?: Cell;
  native?: (args: Cell[]) => Val | Cell;
}

export class Scope {
  vars = new Map<string, Cell>();
  constructor(readonly parent?: Scope) {}
  find(name: string): Cell | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const c = s.vars.get(name);
      if (c) return c;
    }
    return undefined;
  }
}

/** The program itself stops here: undefined behaviour, an exception, a panic, an endless loop. */
export class Stop extends Error {}
/** The simulator can't go on: something is missing from the setup, or isn't simulated. */
export class Unsupported extends Error {
  constructor(
    message: string,
    /** The names it didn't find. */
    readonly missing: string[] = [],
  ) {
    super(message);
  }
}
/** An exception the program threw. */
export class Thrown extends Error {
  constructor(readonly val: Val) {
    super("exception");
  }
}

/** What differs between languages, beyond their syntax. */
export interface Semantics {
  name: string;
  js: boolean;
  /** Integer `/`: truncates, or gives a fraction (JavaScript, Python, Lua). */
  realDivision: boolean;
  /** `%` takes the divisor's sign. */
  floorMod: boolean;
  overflow: "wraps" | "undefined" | "panics";
  /** Classes and arrays are copied when assigned. A C# or Swift struct is too. */
  copies: boolean;
  /** Out of bounds: undefined behaviour, an exception, or JavaScript's undefined. */
  bounds: "undefined" | "throws" | "js";
  boundsError: string;
  /** Local variables hold garbage until set. */
  garbage: boolean;
  /** Small integers become int in arithmetic. */
  promotes: boolean;
  /** Untyped literals take the other side's type (Go, Rust, Swift). */
  literalsAdapt: boolean;
  negativeIndex: boolean;
  /** Printed for the null value. */
  nil: string;
}

const C_LIKE: Semantics = {
  name: "C++", js: false, realDivision: false, floorMod: false, overflow: "undefined", copies: true, bounds: "undefined", boundsError: "undefined behaviour",
  garbage: true, promotes: true, literalsAdapt: false, negativeIndex: false, nil: "nullptr",
};
const MANAGED: Semantics = { ...C_LIKE, overflow: "wraps", copies: false, bounds: "throws", garbage: false, nil: "null" };

export const SEMANTICS: Record<Family, Semantics> = {
  c: { ...C_LIKE, name: "C", nil: "NULL" },
  cpp: C_LIKE,
  csharp: { ...MANAGED, name: "C#", boundsError: "IndexOutOfRangeException" },
  java: { ...MANAGED, name: "Java", boundsError: "ArrayIndexOutOfBoundsException" },
  kotlin: { ...MANAGED, name: "Kotlin", boundsError: "IndexOutOfBoundsException", promotes: false, literalsAdapt: true },
  go: { ...MANAGED, name: "Go", boundsError: "panic: index out of range", promotes: false, literalsAdapt: true, nil: "nil" },
  rust: { ...MANAGED, name: "Rust", overflow: "panics", copies: true, boundsError: "panic: index out of bounds", promotes: false, literalsAdapt: true, nil: "None" },
  swift: { ...MANAGED, name: "Swift", overflow: "panics", copies: true, boundsError: "fatal error: index out of range", promotes: false, literalsAdapt: true, nil: "nil" },
  python: { ...MANAGED, name: "Python", realDivision: true, floorMod: true, boundsError: "IndexError", negativeIndex: true, nil: "None" },
  lua: { ...MANAGED, name: "Lua", realDivision: true, floorMod: true, boundsError: "nil index", nil: "nil" },
  shader: { ...C_LIKE, name: "the shader", overflow: "wraps", literalsAdapt: true },
  js: { ...MANAGED, name: "JavaScript", js: true, realDivision: true, bounds: "js", boundsError: "undefined" },
  other: { ...MANAGED, name: "the original", boundsError: "index out of range" },
};

const int = (name: string, bits: number, signed = true, char = false): SimType => ({ k: "int", name, bits, signed, char });
export const DOUBLE: SimType = { k: "float", name: "double", bits: 64 };
export const FLOAT: SimType = { k: "float", name: "float", bits: 32 };
export const INT = int("int", 32);
export const BOOL: SimType = { k: "bool" };
export const STR: SimType = { k: "str" };
export const ANY: SimType = { k: "any" };
export const VOID: SimType = { k: "void" };
export const FN: SimType = { k: "fn" };
export const NULL: Val = { t: { k: "null" }, v: null };
/** JavaScript's undefined, and what a void function gives. */
export const UNDEF: Val = { t: VOID, v: undefined };

/** A numeric (or bool, string) type by name, in a language; undefined when it isn't one. */
export function basicType(name: string, family: Family, longBits: number): SimType | undefined {
  const js = family === "js";
  if (js) {
    if (["number", "Number"].includes(name)) return { k: "float", name: "number", bits: 64 };
    if (name === "bigint" || name === "BigInt") return int("bigint", 0);
  }
  const unsigned = /\bunsigned\b/.test(name);
  if (unsigned || /\b(signed|long|short)\b/.test(name)) {
    if (/double/.test(name)) return { k: "float", name, bits: 64 };
    if (/char/.test(name)) return int(name, 8, !unsigned, true);
    if (/short/.test(name)) return int(name, 16, !unsigned);
    if (/long long/.test(name)) return int(name, 64, !unsigned);
    if (/long/.test(name)) return int(name, longBits, !unsigned);
    return int(name, 32, !unsigned);
  }
  const sized = /^(u?)int(8|16|32|64)(?:_t)?$/.exec(name) ?? /^(u|i)(8|16|32|64)$/.exec(name) ?? /^(U?)Int(8|16|32|64)$/.exec(name);
  if (sized) return int(name, Number(sized[2]), !/^u/i.test(sized[1]));
  switch (name) {
    case "int": return family === "python" || family === "lua" ? int("int", 0) : int("int", family === "go" || family === "swift" ? 64 : 32);
    case "Int": return int("Int", family === "swift" ? 64 : 32);
    case "Integer": return int(name, 32);
    case "pyint": return int("int", 0);
    case "uint": return int(name, family === "go" ? 64 : 32, false);
    case "UInt": return int(name, family === "swift" ? 64 : 32, false);
    case "Long": return int(name, 64);
    case "ulong": case "ULong": return int(name, 64, false);
    case "Short": return int(name, 16);
    case "ushort": return int(name, 16, false);
    case "byte": case "Byte": return int(name, 8, family === "java" || family === "kotlin");
    case "sbyte": return int(name, 8);
    case "char": case "Char": case "Character": case "wchar_t": return family === "c" || family === "cpp" ? int(name, name === "char" ? 8 : 16, name === "char", true) : int(name, 16, false, true);
    case "char8_t": return int(name, 8, false, true);
    case "char16_t": return int(name, 16, false, true);
    case "char32_t": case "rune": return int(name, 32, false, true);
    case "size_t": case "uintptr_t": case "usize": case "nuint": return int(name, 64, false);
    case "ssize_t": case "ptrdiff_t": case "intptr_t": case "isize": case "nint": return int(name, 64);
    case "float": return { k: "float", name, bits: family === "python" || family === "lua" ? 64 : 32 };
    case "Float": case "half": case "real": case "f32": case "float32": return { k: "float", name, bits: 32 };
    case "double": case "Double": case "decimal": case "f64": case "float64": return { k: "float", name, bits: 64 };
    case "bool": case "boolean": case "Boolean": case "Bool": return BOOL;
    case "string": case "String": case "string_view": case "str": case "wstring": return STR;
    case "void": return VOID;
    case "auto": case "var": case "dynamic": case "object": case "any": case "unknown": return ANY;
  }
  return undefined;
}

export const isNum = (t: SimType): t is Extract<SimType, { k: "int" | "float" }> => t.k === "int" || t.k === "float";
export const isScalar = (t: SimType) => isNum(t) || t.k === "bool" || t.k === "str" || t.k === "null";

export function typeName(t: SimType | undefined, sem: Semantics): string {
  if (!t) return "";
  switch (t.k) {
    case "int": return t.enumOf ?? t.name;
    case "float": return t.name;
    case "str": return "string";
    case "class": return t.cls?.name ?? "object";
    case "arr": return t.name ?? `${typeName(t.elem, sem) || (sem.js ? "" : "auto")}[${t.len ?? ""}]`;
    case "map": case "set": return t.k;
    case "ptr": return `${typeName(t.to, sem)}*`;
    case "fn": return "function";
    case "any": return "";
    default: return t.k;
  }
}

const BIG = (bits: number) => bits === 0 || bits > 32;

/** An integer as its type stores it (wrapped to its width), and whether wrapping changed it. */
export function wrapInt(v: number | bigint, t: Extract<SimType, { k: "int" }>): { v: number | bigint; changed: boolean } {
  if (t.bits === 0) return { v: BigInt(v), changed: false };
  if (!BIG(t.bits) && typeof v === "number" && Number.isSafeInteger(v)) {
    const max = t.signed ? 2 ** (t.bits - 1) - 1 : 2 ** t.bits - 1;
    const min = t.signed ? -(2 ** (t.bits - 1)) : 0;
    if (v >= min && v <= max) return { v: v === 0 ? 0 : v, changed: false };
  }
  const big = BigInt(v);
  const wrapped = t.signed ? BigInt.asIntN(t.bits, big) : BigInt.asUintN(t.bits, big);
  return { v: BIG(t.bits) ? wrapped : Number(wrapped), changed: wrapped !== big };
}

/** A copy of a value where its type is copied on assignment, else the same one. */
export function copyVal(v: Val, sem: Semantics): Val {
  if (!copied(v, sem)) return v;
  if (v.v instanceof Obj) {
    const o = new Obj(v.v.cls, v.v.targs);
    for (const [k, c] of v.v.fields) o.fields.set(k, new Cell(c.val && copyVal(c.val, sem), c.t));
    return { t: v.t, v: o };
  }
  if (v.v instanceof Arr) return { t: v.t, v: new Arr(v.v.cells.map((c) => new Cell(c.val && copyVal(c.val, sem), c.t))) };
  if (v.v instanceof Dict) {
    const d = new Dict();
    for (const [k, e] of v.v.entries) d.entries.set(k, { key: e.key, cell: new Cell(e.cell.val && copyVal(e.cell.val, sem), e.cell.t) });
    return { t: v.t, v: d };
  }
  return v;
}

/** Whether assigning this value copies it: everything in C++, only structs in C# and Go. */
export function copied(v: Val, sem: Semantics): boolean {
  if (sem.js) return false;
  if (v.v instanceof Obj) return sem.name === "Swift" ? v.v.cls?.kind === "struct" : sem.copies || (v.v.cls?.kind === "struct" && sem.name !== "Java");
  return (v.v instanceof Arr || v.v instanceof Dict) && (sem.copies || (sem.name === "Go" && v.t.k === "arr" && v.t.len !== undefined));
}

/** A C string in memory: its characters up to the \0; undefined when it isn't one. */
export function cString(v: Val, sem: Semantics): string | undefined {
  if (!sem.garbage || !v.v || (v.t.k !== "ptr" && v.t.k !== "arr")) return undefined;
  const of = v.t.k === "ptr" ? v.t.to : v.t.elem;
  if (of.k !== "int" || !of.char) return undefined;
  const cells: Cell[] = v.v.cells;
  let s = "";
  for (let i: number = v.t.k === "ptr" ? v.v.i : 0; i < cells.length; i++) {
    const c = cells[i].val;
    if (!c) return undefined;
    if (Number(c.v) === 0) return s;
    s += String.fromCodePoint(Number(c.v) & (of.bits === 8 ? 0xff : 0x1fffff));
  }
  return undefined;
}

const MAX_ITEMS = 32;

/** A value for the variables table, as its language writes it: `2.0`, `'a'`, `[1, 2]`, `{x: 1.0}`. */
/** Characters left for the value being shown, while `shown` runs. */
let room = Infinity;

/** A value for a step's note or variables: a car with forty fields shows the first few, not all its parts each step. */
export function shown(v: Val | undefined, sem: Semantics): string {
  room = 240;
  try {
    return format(v, sem);
  } finally {
    room = Infinity;
  }
}

export function format(v: Val | undefined, sem: Semantics, depth = 0): string {
  if (depth && room <= 0) return "…";
  const s = text(v, sem, depth);
  if (!/^[[{→]/.test(s)) room -= s.length + 2;
  return s;
}

function text(v: Val | undefined, sem: Semantics, depth: number): string {
  if (!v) return sem.garbage ? "(not set)" : sem.nil;
  const { t } = v;
  const list = (items: string[], n: number) => [...items, ...(n > items.length ? [`… ${n - items.length} more`] : [])].join(", ");
  switch (t.k) {
    case "int":
      return t.char ? `'${String.fromCodePoint(Math.max(0, Number(v.v))).replace("\0", "\\0").replace("\n", "\\n")}'` : String(v.v);
    case "float": {
      const n = Number(v.v);
      if (!Number.isFinite(n)) return sem.js ? String(n) : Number.isNaN(n) ? "nan" : n > 0 ? "inf" : "-inf";
      const s = String(Number(n.toPrecision(t.bits === 32 ? 7 : 12)));
      return sem.js || /[.e]/.test(s) ? s : `${s}.0`;
    }
    case "str": return JSON.stringify(v.v);
    case "null": return sem.nil;
    case "void": return sem.js ? "undefined" : "";
    case "fn": return "(function)";
    case "stream": return "(stream)";
  }
  if (v.v === null || v.v === undefined) return sem.nil;
  const chars = cString(v, sem);
  if (chars !== undefined) return JSON.stringify(chars);
  if (v.v instanceof Obj) {
    const { fields } = v.v;
    if (depth > 2) return "{…}";
    const out: string[] = [];
    for (const [k, c] of fields) {
      if (out.length === 12 || (room <= 0 && out.length)) break;
      room -= k.length + 2;
      out.push(`${k}: ${format(c.val, sem, depth + 1)}`);
    }
    return `{${list(out, fields.size)}}`;
  }
  if (v.v instanceof Arr) return depth > 2 ? "[…]" : `[${list(v.v.cells.slice(0, MAX_ITEMS).map((c) => format(c.val, sem, depth + 1)), v.v.cells.length)}]`;
  if (v.v instanceof Dict) {
    const entries = [...v.v.entries.values()];
    return `{${list(entries.slice(0, MAX_ITEMS).map((e) => format(e.key, sem, depth + 1) + (t.k === "map" ? `: ${format(e.cell.val, sem, depth + 1)}` : "")), entries.length)}}`;
  }
  if (t.k === "ptr") {
    const p = v.v as Ptr;
    if (p.i < 0 || p.i >= p.cells.length) return p.i === p.cells.length ? "→ the end" : "→ out of range";
    if (p.cells.length === 1) return depth > 1 ? "→ …" : `→ ${format(p.cells[0].val, sem, depth + 1)}`;
    if (p.i === 0) return `→ [${list(p.cells.slice(0, MAX_ITEMS).map((c) => format(c.val, sem, depth + 1)), p.cells.length)}]`;
    return `→ [${p.i}] ${format(p.cells[p.i].val, sem, depth + 1)}`;
  }
  return String(v.v);
}

/** A value as text in a string or on the console: no quotes. */
export const plain = (v: Val, sem: Semantics): string =>
  cString(v, sem) ?? (v.t.k === "str" ? v.v : v.t.k === "int" && v.t.char ? String.fromCodePoint(Number(v.v)) : v.t.k === "float" && sem.js ? String(v.v) : v.t.k === "float" ? format(v, { ...sem, js: sem.js || sem.bounds === "undefined" }) : format(v, sem));
