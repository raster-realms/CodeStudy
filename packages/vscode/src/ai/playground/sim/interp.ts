/**
 * Runs parsed C-family code the way its own language would: typed integers that wrap or panic, 32-bit floats, values
 * copied or shared, pointers and references, bounds. While it runs it records each statement of the traced files as a
 * step: the line, what it evaluates to with the actual values, and every variable in scope. No VS Code imports.
 */
import type { ClassDecl, Expr, FnDecl, Param, Pattern, Pos, Program, Stmt, TypeRef } from "./ast.js";
import { callMethod, constant, NATIVE, type Native } from "./builtins.js";
import { build, discarded, MATRIX, SAMPLER, SHADER, shaderPrelude } from "./shaders.js";
import { tokenize, SimSyntaxError, type FnMacros, type Source, type Token } from "./lexer.js";
import { Parser } from "./parser.js";
import {
  ANY, Arr, BOOL, basicType, Cell, copied, copyVal, Dict, DOUBLE, FLOAT, FN, format, shown, INT, isNum, cString, NULL, Obj, plain, Scope, SEMANTICS, Stop, STR,
  Thrown, typeName, UNDEF, Unsupported, VOID, wrapInt, type Family, type Fn, type Ptr, type Semantics, type SimType, type Val,
} from "./values.js";

/** Everything a simulation runs from. Saved with the session. */
export interface SimSource {
  family: Family;
  /** Bits of C's `long` where it was made (32 on Windows). */
  longBits: number;
  /** The files it runs, traced line by line. */
  sources: Source[];
  /** The code around them: stand-ins and `run(…)`. Not traced, except lines marked `//@12` (a translated line). */
  setup: string;
  /** The studied file, and its lines. */
  path: string;
  startLine: number;
  endLine: number;
  /** Don't record steps (plots only need the results). */
  quiet?: boolean;
  /** The selected lines are statements, not functions: the setup runs them with `SELECTED;`. */
  loose?: boolean;
  /** See Setup.returns. */
  returns?: Record<string, string[]>;
}

export interface SimVar { name: string; type: string; value: string }
export interface SimStep {
  path: string;
  line: number;
  /** The functions being run, outermost first. */
  stack: string[];
  /** Which call this is: a step Over goes to the next step of the same one. */
  frame: number;
  depth: number;
  /** What the line does, with the actual values: "1 >= 0 && 5 > 2 → true". */
  note: string;
  /** Language effects worth knowing: overflow, narrowing, a read of a variable that isn't set. */
  warn?: string[];
  /** Variables before the line runs, as in a debugger. */
  vars: SimVar[];
}

const MAX_STEPS = 1500;
const MAX_OPS = 1_500_000;
const MAX_DEPTH = 200;

interface Frame {
  id: number;
  name: string;
  depth: number;
  scope: Scope;
  self?: Cell;
  cls?: ClassDecl;
  types: Map<string, SimType | Val>;
  /** The step of the line running now. */
  step?: SimStep;
  /** Values read by this statement, by node: what the note shows in place of the names. */
  seen: Map<object, string>;
  ret?: TypeRef;
  /** Functions called from a traced function (or the setup) are traced when their file is. */
  stack: string[];
}

type Signal = { k: "break" | "continue"; label?: string } | { k: "return"; v: Val | Cell } | undefined;
const LISTS = new Set("vector array list deque List IList ArrayList LinkedList Array Span ReadOnlySpan IEnumerable span initializer_list stack Stack queue Queue ArrayDeque Deque Collection Iterable slice Vec static_vector small_vector".split(" "));
const MAPS = new Set("map unordered_map Map HashMap TreeMap LinkedHashMap Dictionary IDictionary SortedDictionary".split(" "));
const SETS = new Set("set unordered_set Set HashSet TreeSet SortedSet".split(" "));
const POINTERS = new Set("unique_ptr shared_ptr weak_ptr optional Optional Nullable reference_wrapper iterator".split(" "));
const FUNCTIONS = new Set("function Func Action Predicate Function BiFunction BinaryOperator UnaryOperator Comparator Comparison Consumer Supplier".split(" "));
const VECTOR = /^(?:vec|float|half|double|int|uint|bool|Vector|dvec|ivec|uvec|bvec|glm_vec)([234])$/;

export class Interp {
  readonly sem: Semantics;
  readonly program: Program;
  readonly typeNames: Set<string>;
  /** Built-in functions used in place of the repository's own (`math::swap`). */
  readonly assumed: Set<string>;
  steps: SimStep[] = [];
  /** More steps ran than were recorded. */
  truncated = false;
  output = "";
  private globals = new Map<string, Cell>();
  private statics = new Map<object, Cell>();
  private ops = 0;
  private frames = 0;
  private deadline = Infinity;
  private selected?: Stmt[];
  private selectedToks?: Token[];
  private readonly fnMacros: FnMacros;
  frame: Frame;

  /** `like` has read the same code already (and not run it): splitting an engine's headers again takes 100 ms. */
  constructor(
    readonly src: SimSource,
    like?: Interp,
  ) {
    this.sem = SEMANTICS[src.family];
    if (like) {
      const { classes, enums, ...program } = like.program;
      this.program = { ...program, classes: new Map(classes), enums: new Map(enums) };
      this.typeNames = like.typeNames;
      this.fnMacros = like.fnMacros;
      this.selectedToks = like.selectedToks;
      this.assumed = new Set(like.assumed);
      this.literals = like.literals;
      this.frame = this.newFrame("run", undefined);
      this.frame.depth = -1;
      return;
    }
    this.program = { fns: new Map(), classes: new Map(), enums: new Map(), globals: new Map(), aliases: new Map(), decls: [], skipped: [] };
    this.typeNames = new Set();
    this.fnMacros = new Map();
    this.assumed = new Set();
    const macros = new Map<string, Token[]>();
    const texts: Source[] = src.sources.filter((s) => !(src.loose && s.path === src.path && s.firstLine === src.startLine));
    // Twice: a macro may be defined in a file that comes later, or by the setup.
    tokenize({ path: "", text: src.setup, firstLine: 1 }, macros, this.fnMacros);
    for (const s of texts) tokenize(s, macros, this.fnMacros);
    const files = texts.map((s) => tokenize(s, macros, this.fnMacros));
    // Read first, so its stand-ins win; split into tokens last, so it can use the files' macros.
    const toks = [tokenize({ path: "", text: src.setup, firstLine: 1 }, macros, this.fnMacros), ...files];
    const loose = src.loose ? src.sources.find((s) => s.path === src.path && s.firstLine === src.startLine) : undefined;
    if (loose) this.selectedToks = tokenize(loose, macros, this.fnMacros);
    // `//@12` at the end of a setup line: it's a translation of line 12 of the studied file.
    const marks = new Map<number, number>();
    src.setup.split("\n").forEach((l, i) => {
      const m = /\/\/\s*@(\d+)/.exec(l);
      if (m) marks.set(i + 1, Number(m[1]));
    });
    if (marks.size) {
      const traced: Source = { path: src.path, text: src.setup, firstLine: 1 };
      for (const t of toks[0]) {
        const line = marks.get(t.line);
        if (line !== undefined) Object.assign(t, { line, src: traced });
      }
    }
    for (const list of [...toks, this.selectedToks ?? []]) this.collectTypes(list);
    for (const list of toks) new Parser(list, this.sem.js, this.typeNames).program(this.program);
    if (src.family === "shader") {
      const own = shaderPrelude([...toks, this.selectedToks ?? []], (n) => this.program.classes.has(n) || this.program.globals.has(n));
      const more = tokenize({ path: "", text: own, firstLine: 1 });
      this.collectTypes(more);
      toks.push(more);
      new Parser(more, false, this.typeNames).program(this.program);
    }
    for (const v of this.neededVectors(toks)) this.addVector(v);
    this.frame = this.newFrame("run", undefined);
    this.frame.depth = -1;
  }

  private collectTypes(toks: Token[]) {
    for (let i = 0; i + 1 < toks.length; i++) {
      const [a, b] = [toks[i], toks[i + 1]];
      if (a.k !== "id" || b.k !== "id") continue;
      if (["class", "struct", "enum", "union", "interface", "record", "typename", "using"].includes(a.v)) this.typeNames.add(b.v === "class" || b.v === "struct" ? toks[i + 2].v : b.v);
    }
    // typedef … Name;
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].v !== "typedef") continue;
      let depth = 0;
      for (; i < toks.length && !(toks[i].v === ";" && !depth); i++) depth += toks[i].v === "{" ? 1 : toks[i].v === "}" ? -1 : 0;
      if (toks[i - 1]?.k === "id") this.typeNames.add(toks[i - 1].v);
    }
  }

  // ---- Small vectors (vec3, float4, Vector2) the code uses but nothing defines ----

  private neededVectors(toks: Token[][]): string[] {
    if (this.sem.js) return [];
    const used = new Set([...toks.flat(), ...(this.selectedToks ?? [])].filter((t) => t.k === "id" && VECTOR.test(t.v)).map((t) => t.v));
    return [...used].filter((n) => !this.program.classes.has(n) && !this.program.aliases.has(n));
  }

  addVector(name: string) {
    if (this.program.classes.has(name)) return;
    const n = Number(VECTOR.exec(name)![1]);
    const t = /^(d|double)/.test(name) ? "double" : /^i/.test(name) ? "int" : /^u/.test(name) ? "uint" : /^b/.test(name) ? "bool" : "float";
    const f = ["x", "y", "z", "w"].slice(0, n);
    const each = (g: (c: string) => string, sep = ", ") => f.map(g).join(sep);
    const op = (o: string) =>
      `${name} operator${o}(const ${name}& b) const { return ${name}(${each((c) => `${c} ${o} b.${c}`)}); } ${name} operator${o}(${t} b) const { return ${name}(${each((c) => `${c} ${o} b`)}); }` +
      `void operator${o}=(const ${name}& b) { ${each((c) => `${c} ${o}= b.${c};`, " ")} } void operator${o}=(${t} b) { ${each((c) => `${c} ${o}= b;`, " ")} }`;
    const dot = each((c) => `a.${c} * b.${c}`, " + ");
    const self = each((c) => `${c} * ${c}`, " + ");
    const code = `struct ${name} { ${t} ${f.join(", ")};
      ${name}() : ${each((c) => `${c}(0)`)} {} ${name}(${t} s) : ${each((c) => `${c}(s)`)} {} ${name}(${each((c) => `${t} ${c}`)}) : ${each((c) => `${c}(${c})`)} {}
      ${t}& operator[](int i) { return ${f.slice(0, -1).map((c, i) => `i == ${i} ? ${c} : `).join("")}${f[n - 1]}; }
      ${["+", "-", "*", "/", ...(t.endsWith("int") ? ["%", "&", "|", "^"] : [])].map(op).join("\n")}
      ${name} operator-() const { return ${name}(${each((c) => `-${c}`)}); }
      bool operator==(const ${name}& b) const { return ${each((c) => `${c} == b.${c}`, " && ")}; } bool operator!=(const ${name}& b) const { return !(*this == b); }
      ${t} magnitude => sqrt(${self}); ${t} sqrMagnitude => ${self}; ${name} normalized => magnitude > 0 ? *this / magnitude : *this;
      ${t} length() const { return sqrt(${self}); } ${t} dot(const ${name}& b) const { return ${each((c) => `${c} * b.${c}`, " + ")}; }
      static ${t} Dot(${name} a, ${name} b) { return ${dot}; } static ${t} Distance(${name} a, ${name} b) { return length(a - b); }
      static ${name} Lerp(${name} a, ${name} b, ${t} k) { k = clamp(k, ${t}(0), ${t}(1)); return a + (b - a) * k; }
      ${n === 3 ? `${name} cross(const ${name}& b) const { return ${name}(y * b.z - z * b.y, z * b.x - x * b.z, x * b.y - y * b.x); } static ${name} Cross(${name} a, ${name} b) { return a.cross(b); }` : ""}
    };
    ${["+", "-", "*", "/"].map((o) => `${name} operator${o}(${t} s, const ${name}& v) { return ${name}(${each((c) => `s ${o} v.${c}`)}); }`).join("\n")}`;
    this.typeNames.add(name);
    this.assumed.add(name);
    new Parser(tokenize({ path: "", text: code, firstLine: 1 }), false, this.typeNames).program(this.program);
  }

  // ---- Running ----

  /** Calls `run(…)` with the given arguments, and returns what it gives back. */
  start(args: Cell[], timeoutMs = 1000): Val {
    const run = this.program.fns.get("run")?.find((f) => f.body);
    if (!run) throw new Unsupported("the setup has no run(…) function", ["run"]);
    this.deadline = Date.now() + timeoutMs;
    run.params.forEach((p, i) => args[i] && this.runArgs.set(p.name, new Cell(args[i].val, args[i].t)));
    try {
      return this.value(this.call(run, args));
    } catch (e) {
      if (e instanceof Thrown) throw new Stop(`uncaught exception: ${this.describeThrown(e.val)}`);
      // JavaScript's own stack ran out before the simulated one.
      if (e instanceof RangeError) throw new Stop("stack overflow: the calls never end");
      throw e;
    }
  }

  get runFn(): FnDecl | undefined {
    return this.program.fns.get("run")?.find((f) => f.body);
  }

  describeThrown(v: Val): string {
    if (!(v.v instanceof Obj)) return plain(v, this.sem);
    const message = v.v.fields.get("message")?.val;
    return [v.v.cls?.name ?? "Error", message && plain(message, this.sem)].filter(Boolean).join(": ");
  }

  private tick() {
    if (++this.ops > MAX_OPS || ((this.ops & 4095) === 0 && Date.now() > this.deadline)) throw new Stop("it ran too long (an endless loop?)");
  }

  private newFrame(name: string, parent: Scope | undefined): Frame {
    const up = this.frame as Frame | undefined;
    return { id: ++this.frames, name, depth: (up?.depth ?? -1) + 1, scope: new Scope(parent), types: new Map(), seen: new Map(), stack: [] };
  }

  // ---- Steps ----

  /** The statement being run, also where steps aren't recorded. */
  now?: Pos;
  /** Only the studied lines are stepped through: what they call runs without steps. */
  private visible(p: Pos): boolean {
    return p.src.path === this.src.path && p.line >= this.src.startLine && p.line <= this.src.endLine;
  }

  /** How often each suggested call has been made: `1; 2; 3` gives one value after another. */
  private readonly given = new Map<string, number>();
  /** run(…)'s arguments, which suggested values may use. */
  private runArgs = new Map<string, Cell>();

  /** What a call in the studied code returns, when the setup says so (`// returns: name | value`): it isn't run. */
  private suggested(e: Extract<Expr, { k: "call" }>, name: string, decls: FnDecl[] | undefined): Val | Cell | undefined {
    const values = this.src.returns && Object.hasOwn(this.src.returns, name) ? this.src.returns[name] : undefined;
    if (!values || !this.visible(e)) return undefined;
    const args = this.args(e.args);
    const n = this.given.get(name) ?? 0;
    this.given.set(name, n + 1);
    const text = values[Math.min(n, values.length - 1)];
    if (!text || text === "void") return UNDEF;
    const decl = decls?.find((f) => f.params.length >= args.length);
    const outer = this.frame;
    const f = this.newFrame(name, undefined);
    f.types = outer.types;
    for (const [k, c] of this.runArgs) f.scope.vars.set(k, c);
    decl?.params.forEach((p, i) => args[i] && f.scope.vars.set(p.name, args[i]));
    this.frame = f;
    try {
      const v = this.eval(new Parser(tokenize({ path: "", text, firstLine: 1 }, undefined, this.fnMacros), this.sem.js, this.typeNames).expr());
      return decl?.ret && decl.ret.name !== "void" && !decl.tparams.length ? this.convert(v, this.type(decl.ret)) : v;
    } finally {
      this.frame = outer;
    }
  }

  /** Global pointers nothing has set: tables a program fills when it starts. */
  get unset(): string[] {
    return [...this.globals].filter(([, c]) => c.val && (c.val.t.k === "null" || (c.val.t.k === "ptr" && !c.val.v))).map(([n]) => n);
  }

  /** A new step at a statement. `loop` keeps each round of a one-line loop its own step. */
  private begin(p: Pos, line = p.line, loop = false) {
    const f = this.frame;
    this.now = p;
    if (this.src.quiet || !this.visible(p)) return void (f.step = undefined);
    f.seen = new Map();
    const last = this.steps[this.steps.length - 1];
    // Several statements on one line are one step, as in a debugger.
    if (!loop && last && f.step === last && last.line === line) return;
    if (this.steps.length >= MAX_STEPS) {
      this.truncated = true;
      f.step = undefined;
      return;
    }
    f.step = { path: p.src.path, line, stack: f.stack, frame: f.id, depth: f.stack.length - 1, note: "", vars: this.variables() };
    this.steps.push(f.step);
  }

  private note(text: string) {
    const s = this.frame.step;
    if (s && text) s.note = (s.note ? `${s.note}; ` : "") + text;
  }

  /** Something the language does here that a reader may not expect. */
  warn(text: string) {
    const s = this.frame.step;
    if (s && !s.warn?.includes(text)) (s.warn ??= []).push(text);
  }

  /** A value for a note: nothing when nobody reads them (a plot's runs). */
  private say(v: Val | undefined): string {
    return this.src.quiet ? "" : shown(v, this.sem);
  }

  private variables(): SimVar[] {
    const out = new Map<string, SimVar>();
    const show = (name: string, c: Cell) => {
      if (out.has(name) || c.val?.t.k === "fn") return;
      const t = c.val && (!c.t || c.t.k === "any") ? c.val.t : c.t;
      out.set(name, { name, type: typeName(t, this.sem), value: shown(c.val, this.sem) });
    };
    for (let s: Scope | undefined = this.frame.scope; s; s = s.parent) for (const [name, c] of [...s.vars].reverse()) show(name, c);
    if (this.frame.self?.val) show("this", this.frame.self);
    return [...out.values()].reverse();
  }

  /** The source of `e` with the values it read in place of the names. */
  private explain(e: Expr): string {
    if (this.src.quiet) return "";
    const parts: { s: number; e: number; text: string }[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as Expr;
      const text = this.frame.seen.get(node);
      if (text !== undefined && node.src === e.src) return void parts.push({ s: node.s, e: node.e, text });
      if (node.k === "lambda") return;
      for (const [k, v] of Object.entries(node)) if (k !== "src" && k !== "type") walk(v);
    };
    walk(e);
    const { text } = e.src;
    let out = "";
    let at = e.s;
    for (const p of parts.sort((a, b) => a.s - b.s)) {
      if (p.s < at) continue;
      out += text.slice(at, p.s);
      out += p.text.startsWith("-") && /[-+*/]\s*$/.test(out) ? `(${p.text})` : p.text;
      at = p.e;
    }
    out = (out + text.slice(at, e.e)).replace(/\/\*.*?\*\/|\/\/.*$/gm, "").replace(/\s+/g, " ").trim();
    return out.length > 140 ? `${out.slice(0, 139)}…` : out;
  }

  /** "2 * 3 → 6", or just "6" when there's nothing to work out. */
  private worked(e: Expr, v: Val | undefined): string {
    if (!this.frame.step) return "";
    const value = v ? shown(v, this.sem) : "";
    const text = this.explain(e);
    if (!value || text === value || Number(text) === Number(value || NaN)) return value || text;
    return value.length > 100 ? text : `${text} → ${value}`;
  }

  // ---- Types ----

  private typeCache = new Map<TypeRef, SimType>();

  type(t: TypeRef | undefined): SimType {
    if (!t) return ANY;
    const cached = this.typeCache.get(t);
    if (cached) return cached;
    let base = this.namedType(t);
    for (let i = 0; i < t.ptr; i++) base = { k: "ptr", to: base };
    for (const d of [...t.dims].reverse()) base = { k: "arr", elem: base, len: d ? Number(this.eval(d).v) : undefined };
    if (!this.frame.types.size && !t.args.length && !t.dims.length) this.typeCache.set(t, base);
    return base;
  }

  private arg(a: TypeRef | Expr | undefined): SimType {
    return !a ? ANY : "k" in a ? ANY : this.type(a);
  }

  /** A type named inside a class or one of its bases. */
  private innerType(cls: ClassDecl | undefined, name: string): TypeRef | undefined {
    if (!cls) return undefined;
    const own = cls.aliases?.get(name);
    if (own) return own;
    for (const b of cls.bases) {
      const base = this.program.classes.get(b);
      const found = base && base !== cls ? this.innerType(base, name) : undefined;
      if (found) return found;
    }
    return undefined;
  }

  private namedType(t: TypeRef): SimType {
    const { name, args } = t;
    const bound = this.frame.types.get(name);
    if (bound) return "t" in bound ? bound.t : bound;
    const inner = this.innerType(this.frame.cls, name);
    if (inner && inner !== t) return this.type(inner);
    const cls = this.program.classes.get(name);
    if (cls) return { k: "class", cls, targs: this.bindArgs(cls.tparams, args) };
    const alias = this.program.aliases.get(name);
    if (alias && alias !== t && alias.name !== name) return this.type(alias);
    if (this.program.enums.has(name)) return { ...INT, enumOf: name } as SimType;
    const basic = basicType(name, this.src.family, this.src.longBits);
    if (basic) return basic;
    // `List` or `Vec` in C++ is the project's own class, not a list of another language's: looked up, or assumed alike.
    if (this.sem.garbage && /^[A-Z]/.test(name) && [LISTS, MAPS, SETS, POINTERS].some((s) => s.has(name))) this.assumed.add(name);
    if (LISTS.has(name)) {
      const size = args[1];
      const elem = this.arg(args[0]);
      const len = size ? Number("k" in size ? this.eval(size).v : this.constArg(size)) : undefined;
      return { k: "arr", elem, len, name: `${name}<${typeName(elem, this.sem)}${len === undefined ? "" : `, ${len}`}>` };
    }
    if (MAPS.has(name)) return { k: "map", key: this.arg(args[0]), val: this.arg(args[1]) };
    if (SETS.has(name)) return { k: "set", key: this.arg(args[0]), val: BOOL };
    if (POINTERS.has(name)) return { k: "ptr", to: this.arg(args[0]) };
    if (FUNCTIONS.has(name)) return FN;
    if (["ostream", "istream", "stringstream", "ostringstream"].includes(name)) return { k: "stream" };
    if (["pair", "tuple", "iterator", "const_iterator", "size_type", "value_type", "T", "Object", "Number", "exception"].includes(name) || this.sem.js) return ANY;
    if (VECTOR.test(name)) {
      this.addVector(name);
      return this.namedType(t);
    }
    if (this.src.family === "shader" && SAMPLER.test(name)) return ANY;
    throw new Unsupported(`unknown type ${name}`, [name]);
  }

  /** A template's number argument written as a name: `N` in `array<T, N>`. */
  private constArg(t: TypeRef): number {
    const bound = this.frame.types.get(t.name);
    if (bound && "t" in bound) return Number(bound.v);
    return Number(this.read(this.variable(t.name) ?? this.missing(t.name)).v);
  }

  private bindArgs(tparams: string[], args: (TypeRef | Expr)[]): Map<string, SimType | Val> | undefined {
    if (!tparams.length) return undefined;
    const out = new Map<string, SimType | Val>();
    tparams.forEach((p, i) => {
      const a = args[i];
      if (a) out.set(p, "k" in a ? this.eval(a) : this.program.globals.has(a.name) ? this.read(this.variable(a.name)!) : this.type(a));
      else out.set(p, ANY);
    });
    return out;
  }

  isType(name: string): boolean {
    return this.program.classes.has(name) || this.program.aliases.has(name) || this.program.enums.has(name) || this.frame.types.has(name) || LISTS.has(name) || MAPS.has(name) || SETS.has(name) || VECTOR.test(name) || !!basicType(name, this.src.family, this.src.longBits);
  }

  private missing(name: string, what = "unknown name"): never {
    throw new Unsupported(`${what} ${name}`, [name]);
  }

  // ---- Values ----

  num(v: number, t: SimType = INT): Val {
    return this.toNumber({ t: DOUBLE, v }, t, true);
  }
  size(n: number): Val {
    if (this.sem.js) return { t: { k: "float", name: "number", bits: 64 }, v: n };
    return this.sem.bounds === "undefined" ? { t: { k: "int", name: "size_t", bits: 64, signed: false }, v: BigInt(n) } : this.num(n, basicType("int", this.src.family, 64));
  }
  bool(v: boolean): Val {
    return { t: BOOL, v };
  }
  str(v: string): Val {
    return { t: STR, v };
  }
  arr(vals: Val[], elem: SimType = ANY): Val {
    return { t: { k: "arr", elem }, v: new Arr(vals.map((v) => new Cell(v, elem))) };
  }

  truthy(v: Val): boolean {
    if (v.t.k === "int") return Number(v.v) !== 0;
    if (v.t.k === "float") return !!v.v;
    if (v.t.k === "str") return this.sem.js ? v.v !== "" : true;
    if (v.t.k === "class" && v.v instanceof Obj) {
      const op = this.methods(v.t.cls, "operator()cast")[0];
      return op ? this.truthy(this.value(this.call(op, [], new Cell(v)))) : true;
    }
    return !!v.v;
  }

  /** The value in a cell. Reading one that was never set is undefined behaviour in C and C++. */
  read(c: Cell, name?: string): Val {
    if (!c.val && c.unknown) this.missing(c.unknown, "unknown type");
    if (c.val) return c.val;
    if (name) this.warn(`${name} is read before it's set (it holds garbage)`);
    return this.zero(c.t ?? ANY);
  }
  value(x: Val | Cell): Val {
    return x instanceof Cell ? this.read(x) : x;
  }
  cell(x: Val | Cell): Cell {
    return x instanceof Cell ? x : new Cell(x);
  }

  zero(t: SimType): Val {
    switch (t.k) {
      case "int": return { t, v: t.bits === 0 || t.bits > 32 ? 0n : 0 };
      case "float": return { t, v: 0 };
      case "bool": return { t, v: false };
      case "str": return this.sem.copies || this.sem.name === "Go" ? this.str("") : NULL;
      case "arr": return t.len !== undefined || this.sem.copies ? { t, v: new Arr(Array.from({ length: t.len ?? 0 }, () => new Cell(this.zero(t.elem), t.elem))) } : NULL;
      case "map": case "set": return { t, v: new Dict() };
      case "class": return this.sem.copies || t.cls?.kind === "struct" ? this.construct(t, [], true) : NULL;
      case "ptr": return { t, v: null };
      default: return this.sem.js ? { t: VOID, v: undefined } : NULL;
    }
  }

  private toNumber(v: Val, t: SimType, cast: boolean): Val {
    if (t.k === "float") {
      const n = v.t.k === "bool" ? Number(v.v) : Number(v.v);
      return { t, v: t.bits === 32 ? Math.fround(n) : n };
    }
    if (t.k !== "int") return v;
    let x: number | bigint = v.t.k === "bool" ? Number(v.v) : v.v;
    if (v.t.k === "float") {
      const n = Number(x);
      const cut = Math.trunc(n);
      if (!Number.isFinite(n)) {
        this.warn(`${shown(v, this.sem)} can't be a ${typeName(t, this.sem)}: ${this.sem.overflow === "undefined" ? "undefined behaviour" : "becomes 0"}`);
        x = 0;
      } else {
        if (cut !== n && !cast) this.warn(`${shown(v, this.sem)} loses its fraction as ${typeName(t, this.sem)}: ${cut}`);
        x = Math.abs(cut) > Number.MAX_SAFE_INTEGER ? BigInt(cut) : cut;
      }
    }
    const w = wrapInt(x, t);
    if (w.changed && !cast) this.warn(`${x} doesn't fit in ${typeName(t, this.sem)}: it becomes ${w.v}`);
    return { t, v: w.v };
  }

  /** `v` as a `t`: what storing it in a variable of that type does. `cast` is the explicit kind, with no surprises to report. */
  convert(v: Val, t: SimType | undefined, cast = false): Val {
    if (!t || t.k === "any") return v.t.k === "arr" && v.t.braces ? { t: { ...v.t, braces: false }, v: v.v } : copyVal(v, this.sem);
    if (v.t === t) return copyVal(v, this.sem);
    if (v.t.k === "arr" && v.t.braces && (isNum(t) || t.k === "bool" || t.k === "ptr" || t.k === "str")) {
      const only = (v.v as Arr).cells[0]; // int x{3};
      return only ? this.convert(this.read(only), t, cast) : this.zero(t);
    }
    switch (t.k) {
      case "int": case "float":
        if (isNum(v.t) || v.t.k === "bool") return this.toNumber(v, t, cast);
        if (v.t.k === "class") return this.fromObject(v, t);
        if (v.t.k === "str" && v.v.length === 1 && t.k === "int") return { t, v: v.v.codePointAt(0) };
        if (v.t.k === "null" || v.t.k === "void") return this.sem.js ? v : this.zero(t);
        break;
      case "bool": return this.bool(this.truthy(v));
      case "str":
        if (v.t.k === "str" || v.t.k === "null") return v;
        if (v.t.k === "int" && v.t.char) return this.str(plain(v, this.sem));
        if (v.t.k === "ptr" || v.t.k === "arr") return this.str(cString(v, this.sem) ?? "");
        break;
      case "class": {
        if (v.t.k === "null") return v;
        if (v.t.k === "ptr" && v.v) return this.convert(this.deref(v), t, cast);
        if (v.t.k === "class" && v.v instanceof Obj) {
          if (!v.v.cls && t.cls) {
            // {.x = 1}: a default object with those fields set.
            const o = this.construct(t, [], true);
            for (const [k, c] of v.v.fields) this.store(o.v.fields.get(k) ?? this.missing(`${t.cls.name}.${k}`, "no field"), this.read(c));
            return o;
          }
          if (v.v.cls === t.cls || this.inherits(v.v.cls, t.cls?.name)) return copyVal(v, this.sem);
          const op = this.methods(v.t.cls, "operator()cast").find((m) => m.ret?.name === t.cls?.name);
          if (op) return this.value(this.call(op, [], new Cell(v)));
        }
        if (v.t.k === "arr" && v.t.braces) return this.construct(t, (v.v as Arr).cells, true);
        return this.construct(t, [new Cell(v)]);
      }
      case "arr": {
        if (v.t.k === "null") return v;
        if (v.t.k === "str") return { t, v: new Arr([...v.v, "\0"].map((c: string) => new Cell(this.convert({ t: INT, v: c.codePointAt(0)! }, t.elem, true), t.elem))) };
        if (v.t.k !== "arr") break;
        if (!v.t.braces && !copied(v, this.sem) && !this.sem.copies) return v;
        const cells = (v.v as Arr).cells.map((c) => new Cell(this.convert(this.read(c), t.elem), t.elem));
        while (cells.length < (t.len ?? 0)) cells.push(new Cell(this.zero(t.elem), t.elem));
        return { t: t.elem.k === "any" ? { ...t, elem: v.t.elem } : t, v: new Arr(cells) };
      }
      case "map": case "set": {
        if (v.t.k !== "arr") return { t: v.t.k === "null" ? v.t : t, v: v.v };
        const d = new Dict();
        for (const c of (v.v as Arr).cells) {
          const item = this.read(c);
          const pair = t.k === "map" ? (item.v as Arr).cells.map((x) => this.read(x)) : [item, this.bool(true)];
          const key = this.convert(pair[0], t.key);
          d.entries.set(this.key(key), { key, cell: new Cell(this.convert(pair[1], t.val), t.val) });
        }
        return { t, v: d };
      }
      case "ptr":
        if (v.t.k === "arr") return { t: t.to.k === "any" ? { k: "ptr", to: v.t.elem } : t, v: { cells: (v.v as Arr).cells, i: 0 } };
        if (v.t.k === "null") return { t, v: null };
        if (v.t.k === "int") return Number(v.v) === 0 ? { t, v: null } : v;
        if (v.t.k === "ptr") return { t: t.to.k === "any" || t.to.k === "void" ? v.t : t, v: this.repoint(v, t.to) };
        if (v.t.k === "str") return t.to.k === "int" && t.to.char && this.sem.garbage ? { t, v: { cells: (this.convert(v, { k: "arr", elem: t.to }).v as Arr).cells, i: 0 } } : v;
        if (v.t.k === "class") return { t, v: { cells: [new Cell(v)], i: 0 } };
        break;
      default: return v;
    }
    if (this.sem.js) return v;
    throw new Unsupported(`can't turn ${typeName(v.t, this.sem) || v.t.k} into ${typeName(t, this.sem) || t.k}`);
  }

  private fromObject(v: Val, t: SimType): Val {
    const ops = this.methods(v.t.k === "class" ? v.t.cls : undefined, "operator()cast");
    const op = ops.find((m) => typeName(this.type(m.ret), this.sem) === typeName(t, this.sem)) ?? ops[0];
    if (!op) throw new Unsupported(`can't turn ${typeName(v.t, this.sem)} into ${typeName(t, this.sem)}`);
    return this.convert(this.value(this.call(op, [], new Cell(v))), t);
  }

  private readonly flattened = new WeakMap<Obj, Cell[]>();
  /** An object's memory: the cells of its fields, one after the other. */
  private flat(o: Obj): Cell[] {
    let cells = this.flattened.get(o);
    if (!cells) {
      cells = [...o.fields.values()].flatMap((c) => (c.val?.v instanceof Obj ? this.flat(c.val.v) : c.val?.v instanceof Arr && c.val.t.k === "arr" && !c.val.t.name ? c.val.v.cells : [c]));
      this.flattened.set(o, cells);
    }
    return cells;
  }

  /** `(float*)&v`: an object's fields, seen as a run of numbers. `(vec4*)&m.e00`: numbers, seen as an object. */
  private repoint(v: Val, to: SimType): Ptr | null {
    const p = v.v as Ptr | null;
    const target = p?.cells[p.i]?.val;
    if (!p) return p;
    if (isNum(to) && target?.v instanceof Obj) return { cells: this.flat(target.v), i: 0 };
    if (to.k !== "class" || !to.cls || !target || !isNum(target.t)) return p;
    let at = p.i;
    const view = (t: SimType): Cell => {
      if (t.k === "class" && t.cls) {
        const o = new Obj(t.cls, t.targs);
        for (const f of t.cls.fields) if (!f.isStatic) o.fields.set(f.name, view(this.type(f.type)));
        return new Cell({ t, v: o }, t);
      }
      if (t.k === "arr") return new Cell({ t, v: new Arr(Array.from({ length: t.len ?? 0 }, () => view(t.elem))) }, t);
      const c = p.cells[at++];
      if (!c) throw new Stop(`reads a ${typeName(to, this.sem)} past the end of the object: undefined behaviour`);
      return c;
    };
    return { cells: [view(to)], i: 0 };
  }

  /** What a map finds an entry by. */
  key(v: Val): string {
    return v.v instanceof Obj && !this.sem.js ? format(v, this.sem) : `${isNum(v.t) ? "n" : v.t.k}:${String(v.v)}`;
  }

  /** Assigns: converts to the cell's type. An object is written field by field, so references to it stay valid. */
  store(c: Cell, v: Val): Val {
    const t = c.t && c.t.k !== "any" ? c.t : this.sem.js || !c.val || c.val.t.k === "null" ? undefined : c.val.t;
    const next = this.convert(v, t);
    const old = c.val;
    if (old && old.v !== next.v && copied(next, this.sem)) {
      if (old.v instanceof Obj && next.v instanceof Obj && old.v.cls === next.v.cls) {
        for (const [k, from] of next.v.fields) {
          const to = old.v.fields.get(k);
          if (to && from.val) this.store(to, from.val);
        }
        return old;
      }
      if (old.v instanceof Arr && next.v instanceof Arr) {
        if (old.v.cells.length === next.v.cells.length) old.v.cells.forEach((to, i) => this.store(to, this.read(next.v.cells[i])));
        else old.v.cells = next.v.cells;
        return old;
      }
    }
    c.val = next;
    return next;
  }

  // ---- Pointers and indexes ----

  deref(v: Val): Val {
    return this.read(this.target(v));
  }

  target(v: Val): Cell {
    if (v.t.k === "arr" && v.v) return this.at(v, 0);
    if (v.t.k === "class" && v.v instanceof Obj) {
      const op = this.methods(v.t.cls, "operator*").find((m) => !m.params.length);
      return op ? this.cell(this.call(op, [], new Cell(v))) : new Cell(v);
    }
    if (v.t.k === "null" || (v.t.k === "ptr" && !v.v)) throw new Stop(this.nullError());
    if (v.t.k !== "ptr") return new Cell(v);
    const p = v.v as Ptr;
    const c = p.cells[p.i];
    if (!c) throw new Stop(p.i === p.cells.length ? `reads one past the end (index ${p.i} of ${p.cells.length}): ${this.sem.boundsError}` : `reads out of bounds (index ${p.i} of ${p.cells.length}): ${this.sem.boundsError}`);
    return c;
  }

  nullError() {
    return { "C#": "NullReferenceException", Java: "NullPointerException", Go: "panic: nil pointer dereference", Python: "'NoneType' object error" }[this.sem.name] ?? `uses ${this.sem.nil}: ${this.sem.bounds === "undefined" ? "undefined behaviour (a crash)" : "an error"}`;
  }

  /** Element `i` of an array. */
  at(a: Val, i: number): Cell {
    const { cells } = a.v as Arr;
    if (this.sem.negativeIndex && i < 0) i += cells.length;
    if (this.sem.js && !(i in cells)) {
      const c = new Cell(UNDEF);
      return c;
    }
    const c = cells[i];
    if (!c) throw new Stop(`index ${i} is out of bounds (length ${cells.length}): ${this.sem.boundsError}`);
    return c;
  }

  private index(x: Cell, e: Extract<Expr, { k: "index" }>): Cell {
    const base = this.read(x);
    const iv = this.eval(e.i);
    if (base.t.k === "class" && base.v instanceof Obj) {
      const ops = this.methods(base.t.cls, "operator[]");
      if (ops.length) return this.cell(this.call(this.pick(ops, [new Cell(iv)], "operator[]"), [new Cell(iv)], x));
      const name = iv.t.k === "str" ? iv.v : ["x", "y", "z", "w"][Number(iv.v)];
      return this.field(base.v, name) ?? (this.sem.js ? this.addField(base.v, String(plain(iv, this.sem))) : this.missing(`${typeName(base.t, this.sem)}[]`));
    }
    if (base.v instanceof Dict) {
      const k = this.key(base.t.k === "map" ? this.convert(iv, base.t.key) : iv);
      let entry = base.v.entries.get(k);
      if (!entry) {
        if (!this.sem.copies && !this.assigning && !this.sem.js) {
          if (this.sem.name === "Java") return new Cell(NULL);
          if (this.sem.name !== "Go") throw new Stop(`key ${shown(iv, this.sem)} isn't in the map${this.sem.name === "C#" ? ": KeyNotFoundException" : ""}`);
        }
        const val = base.t.k === "map" ? base.t.val : ANY;
        entry = { key: copyVal(iv, this.sem), cell: new Cell(this.zero(val), val) };
        base.v.entries.set(k, entry);
      }
      return entry.cell;
    }
    if (!isNum(iv.t) && iv.t.k !== "bool") {
      if (this.sem.js && iv.t.k === "str" && base.v instanceof Arr) return new Cell(callMethod(this, x, iv.v, []) as Val);
      throw new Unsupported(`index ${shown(iv, this.sem)}`);
    }
    const i = Number(iv.v);
    if (base.t.k === "str") {
      const ch = base.v[this.sem.negativeIndex && i < 0 ? i + base.v.length : i];
      if (ch === undefined && i !== base.v.length) {
        if (this.sem.js) return new Cell(UNDEF);
        throw new Stop(`index ${i} is out of bounds (length ${base.v.length}): ${this.sem.boundsError}`);
      }
      if (this.sem.js || this.sem.name === "Python") return new Cell(this.str(ch ?? ""));
      return new CharCell(x, i, { t: basicType("char", this.src.family, 64)!, v: ch === undefined ? 0 : ch.codePointAt(0)! });
    }
    if (base.t.k === "ptr") {
      if (!base.v) throw new Stop(this.nullError());
      return this.target({ t: base.t, v: { cells: base.v.cells, i: base.v.i + i } });
    }
    if (base.v instanceof Arr) {
      if (this.sem.js && this.assigning && i >= base.v.cells.length && i < 1e5) while (base.v.cells.length <= i) base.v.cells.push(new Cell(UNDEF));
      return this.at(base, i);
    }
    if (base.t.k === "null" || base.t.k === "void") throw new Stop(this.sem.js ? `TypeError: can't read ${i} of ${shown(base, this.sem)}` : this.nullError());
    throw new Unsupported(`can't index ${typeName(base.t, this.sem) || base.t.k}`);
  }

  /** The left side of an assignment is being worked out: maps and JavaScript arrays grow. */
  private assigning = false;

  private addField(o: Obj, name: string): Cell {
    const c = new Cell(this.sem.js ? UNDEF : undefined);
    // A read of a missing property doesn't create it.
    if (this.assigning) o.fields.set(name, c);
    return c;
  }

  // ---- Classes ----

  inherits(cls: ClassDecl | undefined, base: string | undefined): boolean {
    return !!cls && !!base && (cls.name === base || cls.bases.some((b) => this.inherits(this.program.classes.get(b), base)));
  }

  /** The methods called `name`, with bodies written outside the class too; a subclass's hide its bases'. */
  methods(cls: ClassDecl | undefined, name: string): FnDecl[] {
    if (!cls) return [];
    const own = [...cls.methods.filter((m) => m.name === name), ...(this.program.fns.get(name) ?? []).filter((f) => f.cls === cls.name)];
    if (own.length) return own;
    for (const b of cls.bases) {
      const found = this.methods(this.program.classes.get(b), name);
      if (found.length) return found;
    }
    return [];
  }

  /** Whether a call through `cls` runs a subclass's version. Everywhere but C++ and C#, always. */
  private virtual(cls: ClassDecl | undefined, name: string): boolean {
    if (this.src.family !== "cpp" && this.src.family !== "csharp") return true;
    return !!cls && (cls.methods.some((m) => m.name === name && m.virt) || cls.bases.some((b) => this.virtual(this.program.classes.get(b), name)));
  }

  /** A field of an object, or of a class (`static`). */
  field(o: Obj, name: string): Cell | undefined {
    return o.fields.get(name) ?? this.staticField(o.cls, name);
  }

  private staticField(cls: ClassDecl | undefined, name: string): Cell | undefined {
    if (!cls) return undefined;
    const f = cls.fields.find((x) => x.name === name && x.isStatic);
    if (f) {
      let c = this.statics.get(f);
      if (!c) {
        const outside = this.program.globals.get(`${cls.name}::${name}`);
        const def = outside ?? f;
        this.statics.set(f, (c = new Cell(undefined, this.type(f.type))));
        c.val = this.initial(c.t!, def.init, def.args) ?? this.zero(c.t!);
      }
      return c;
    }
    for (const b of cls.bases) {
      const found = this.staticField(this.program.classes.get(b), name);
      if (found) return found;
    }
    return undefined;
  }

  private addFields(o: Obj, cls: ClassDecl, zero: boolean, self: Cell) {
    // A base class nothing defines (an engine's) counts as empty, unless the repository turns out to have it.
    for (const b of cls.bases) if (!this.program.classes.has(b)) this.assumed.add(b);
    for (const b of cls.bases) {
      const base = this.program.classes.get(b);
      if (base) this.addFields(o, base, zero, self);
    }
    const frame = this.frame;
    const inner: Frame = { ...this.newFrame(cls.name, undefined), self, cls, types: new Map(o.targs ?? []), depth: frame.depth, stack: frame.stack };
    this.frame = inner;
    try {
      for (const f of cls.fields) {
        if (f.isStatic) continue;
        let t: SimType;
        try {
          t = this.type(f.type);
        } catch (e) {
          if (!(e instanceof Unsupported) || !e.missing.length) throw e;
          o.fields.set(f.name, new Cell(undefined, ANY, e.missing[0]));
          continue;
        }
        const val = this.initial(t, f.init, f.args) ?? (zero || !this.sem.garbage || !this.plainData(t) ? this.zero(t) : undefined);
        o.fields.set(f.name, new Cell(val, t));
      }
    } finally {
      this.frame = frame;
    }
  }

  /** A type whose variables hold garbage in C and C++ until they're set. */
  private plainData(t: SimType): boolean {
    return isNum(t) || t.k === "bool" || t.k === "ptr" || (t.k === "arr" && !t.name);
  }

  construct(t: SimType, args: Cell[], zero = false): Val {
    if (t.k !== "class" || !t.cls) return args[0] ? this.read(args[0]) : this.zero(t);
    const { cls } = t;
    if (args.length === 1 && args[0].val?.v instanceof Obj && this.inherits(args[0].val.v.cls, cls.name) && this.sem.copies) return copyVal(args[0].val, this.sem);
    const o = new Obj(cls, t.targs);
    const self = new Cell({ t, v: o });
    this.addFields(o, cls, zero, self);
    if (this.src.family === "shader" && args.length && cls.src.path === "") {
      const own = [...o.fields.values()];
      if (VECTOR.test(cls.name)) return build(this, t, args, own, own[0].t!), { t, v: o };
      if (MATRIX.test(cls.name)) {
        const cells = own.map((c) => [...(this.zeroed(c).v as Obj).fields.values()]).flat();
        return build(this, t, args, cells, cells[0].t!), { t, v: o };
      }
    }
    this.runConstructor(cls, args, self);
    return { t, v: o };
  }

  /** A cell's value, set to zero if it has none. */
  private zeroed(c: Cell): Val {
    return (c.val ??= this.zero(c.t!));
  }

  private runConstructor(cls: ClassDecl, args: Cell[], self: Cell): void {
    const own = [...cls.methods.filter((m) => m.name === "constructor"), ...(this.program.fns.get("constructor") ?? []).filter((f) => f.cls === cls.name)];
    if (own.some((c) => c.params.length || c.body || c.inits)) {
      const ctors = own.filter((c) => c.body || c.inits);
      if (!args.length && !ctors.some((c) => c.params.filter((p) => !p.def).length === 0)) return;
      return void this.call(this.pick(ctors.length ? ctors : own, args, `${cls.name}(…)`), args, self);
    }
    if (!args.length) return;
    const base = this.program.classes.get(cls.bases[0] ?? "");
    const o = self.val!.v as Obj;
    if (base && !cls.fields.length) return this.runConstructor(base, args, self);
    // No constructor: {1, 2} sets the fields in order.
    const fields = [...o.fields.values()];
    if (args.length > fields.length) throw new Unsupported(`${cls.name} has no constructor for ${args.length} values`, [cls.name]);
    args.forEach((a, i) => this.store(fields[i], this.read(a)));
  }

  // ---- Names ----

  /** A variable, field, constant or enum value by name. */
  variable(name: string, scope?: string): Cell | undefined {
    if (!scope) {
      const local = this.frame.scope.find(name);
      if (local) return local;
      const o = this.frame.self?.val?.v;
      const own = o instanceof Obj ? this.field(o, name) : this.staticField(this.frame.cls, name);
      if (own) return own;
      const getter = this.methods(this.frame.cls, name).find((m) => m.getter);
      if (getter && this.frame.self) return this.cell(this.call(getter, [], this.frame.self));
      const bound = this.frame.types.get(name);
      if (bound && "t" in bound) return new Cell(bound);
    } else {
      const e = this.program.enums.get(scope);
      if (e) return this.enumValue(e.name, name);
      const st = this.staticField(this.program.classes.get(scope) ?? this.boundClass(scope), name);
      if (st) return st;
    }
    const g = this.program.globals.get(name);
    if (g) {
      let c = this.globals.get(name);
      if (!c) {
        this.globals.set(name, (c = new Cell(undefined, this.type(g.type))));
        c.val = this.initial(c.t!, g.init, g.args) ?? this.zero(c.t!);
      }
      return c;
    }
    for (const e of this.program.enums.values()) if (e.items.some((i) => i.name === name)) return this.enumValue(e.name, name);
    if (name === "discard" && this.src.family === "shader") throw discarded();
    const k = constant(this, name, scope);
    if (k) return new Cell(k);
    const fns = this.program.fns.get(name);
    if (fns && !scope) return new Cell({ t: FN, v: { decl: fns[0] } satisfies Fn });
    return undefined;
  }

  private boundClass(name: string): ClassDecl | undefined {
    const b = this.frame.types.get(name);
    return b && !("t" in b) && b.k === "class" ? b.cls : undefined;
  }

  enumValue(en: string, name: string): Cell | undefined {
    const e = this.program.enums.get(en)!;
    let n = -1;
    for (const item of e.items) {
      if (item.v) {
        const v = this.eval(item.v);
        if (v.t.k === "str") {
          if (item.name === name) return new Cell(v);
          continue;
        }
        n = Number(v.v);
      } else n++;
      if (item.name === name) return new Cell({ t: { ...INT, enumOf: en, name: en } as SimType, v: n });
    }
    return undefined;
  }

  // ---- Calls ----

  /** The overload whose parameters fit the arguments best. */
  pick(fns: FnDecl[], args: Cell[], what: string): FnDecl {
    const fits = fns.filter((f) => {
      const need = f.params.filter((p) => !p.def && !p.rest).length;
      return this.sem.js || (args.length >= need && (args.length <= f.params.length || f.params.some((p) => p.rest)));
    });
    const withBody = fits.filter((f) => f.body || f.inits);
    if (!withBody.length) {
      const name = what.replace(/\(…\)$/, "");
      throw new Unsupported(fits.length || fns.length ? `${name} has no body here for ${args.length} argument(s)` : `unknown function ${name}`, [name]);
    }
    if (withBody.length === 1) return withBody[0];
    const score = (f: FnDecl) =>
      f.params.reduce((sum, p, i) => {
        const a = args[i]?.val;
        if (!a || !p.type) return sum;
        if (f.tparams.includes(p.type.name)) return sum + (p.type.ptr && a.t.k !== "ptr" && a.t.k !== "arr" ? -9 : 1);
        let t: SimType;
        try {
          t = this.type(p.type);
        } catch {
          return sum - 5;
        }
        if (typeName(t, this.sem) === typeName(a.t, this.sem)) return sum + 4;
        if (t.k === a.t.k) return sum + (t.k === "class" ? (this.inherits((a.t as { cls?: ClassDecl }).cls, t.cls?.name) ? 3 : -9) : 2);
        if (isNum(t) && (isNum(a.t) || a.t.k === "bool")) return sum + 1;
        if (t.k === "ptr" && (a.t.k === "arr" || a.t.k === "null" || a.t.k === "str")) return sum + 2;
        if (t.k === "arr" && a.t.k === "arr") return sum + 2;
        return sum - 9;
      }, 0);
    return withBody.map((f) => ({ f, s: score(f) })).sort((a, b) => b.s - a.s)[0].f;
  }

  /** Works out template parameters from an argument's type: T in `T*` from `int*`. */
  private infer(p: TypeRef, t: SimType, tparams: string[], into: Map<string, SimType | Val>) {
    if (tparams.includes(p.name)) {
      let u = t;
      for (let i = 0; i < p.ptr + p.dims.length; i++) u = u.k === "ptr" ? u.to : u.k === "arr" ? u.elem : ANY;
      if (!into.has(p.name) || (into.get(p.name) as SimType).k === "any") into.set(p.name, u);
      return;
    }
    if (p.args.length && t.k === "arr") return void (!("k" in p.args[0]) && this.infer(p.args[0], t.elem, tparams, into));
    if (p.args.length && t.k === "class" && t.targs) [...t.targs.values()].forEach((v, i) => {
      const a = p.args[i];
      if (a && !("k" in a) && !("t" in v)) this.infer(a, v, tparams, into);
      else if (a && "name" in a && "t" in v) into.set(String(a.name), v);
    });
  }

  call(fn: FnDecl, args: Cell[], self?: Cell, env?: Scope, targs?: (TypeRef | Expr)[]): Val | Cell {
    this.tick();
    const caller = this.frame;
    if (caller.depth > MAX_DEPTH) throw new Stop(`stack overflow: ${fn.name} keeps calling itself`);
    if (!fn.body && !fn.inits) this.missing(fn.name, "no body for");
    const f = this.newFrame(fn.name === "constructor" ? (fn.cls ?? (self?.val?.v as Obj)?.cls?.name ?? "constructor") : fn.name || "(lambda)", env);
    f.self = self;
    const o = self?.val?.v;
    f.cls = fn.cls ? this.program.classes.get(fn.cls) : env ? caller.cls : o instanceof Obj ? (this.ownerOf(o.cls, fn) ?? o.cls) : this.classOf(fn);
    f.types = new Map([...(env ? caller.types : []), ...((o instanceof Obj && o.targs) || [])]);
    f.stack = this.tracedFn(fn) ? [...caller.stack, f.name] : caller.stack;
    f.ret = fn.ret;
    // Template arguments: the ones written, then the ones the arguments tell.
    fn.tparams.forEach((p, i) => {
      const a = targs?.[i];
      if (a) f.types.set(p, "k" in a ? this.eval(a) : this.type(a));
    });
    if (fn.tparams.length) fn.params.forEach((p, i) => p.type && args[i]?.val && this.infer(p.type, this.settle(args[i].val!.t), fn.tparams, f.types));
    this.frame = f;
    try {
      this.bindParams(fn, args, f.scope);
      if (fn.inits) this.runInits(fn, self!);
      if (!fn.body) return UNDEF;
      const body = Parser.body(fn, this.sem.js, this.typeNames);
      if (fn.body.expr) {
        this.begin(body as Expr, body.line, true);
        const v = this.eval(body as Expr);
        this.note(`returns ${this.worked(body as Expr, v)}`);
        return this.returned(v, fn);
      }
      const signal = this.block(body as Extract<Stmt, { k: "block" }>, f.scope);
      if (signal?.k === "return") return signal.v;
      // The closing brace: where a function that returns nothing shows its last state.
      const b = body as Extract<Stmt, { k: "block" }>;
      if (b.body.length) {
        this.begin(b, b.end, true);
        this.note(fn.name === "constructor" ? "constructed" : "returns");
      }
      if (fn.ret && this.sem.garbage && fn.ret.name !== "void" && fn.ret.name !== "auto" && b.body.length) {
        this.warn(`${f.name} ends without returning a value: undefined behaviour`);
        return new Cell(undefined, this.type(fn.ret));
      }
      return UNDEF;
    } finally {
      this.frame = caller;
    }
  }

  private settle(t: SimType): SimType {
    return t.k === "arr" && t.elem.k === "any" ? { ...t, elem: ANY } : t;
  }

  private tracedFn(fn: FnDecl): boolean {
    if (fn.src.path) return true;
    // A translated function: its first body line carries the studied file.
    return !!fn.body && fn.toks[fn.body.from]?.src.path !== "";
  }

  private ownerOf(cls: ClassDecl | undefined, fn: FnDecl): ClassDecl | undefined {
    if (!cls) return undefined;
    if (cls.methods.includes(fn)) return cls;
    for (const b of cls.bases) {
      const found = this.ownerOf(this.program.classes.get(b), fn);
      if (found) return found;
    }
    return undefined;
  }

  /** The class a static method belongs to. */
  private classOf(fn: FnDecl): ClassDecl | undefined {
    if (!fn.isStatic) return undefined;
    for (const c of this.program.classes.values()) if (c.methods.includes(fn)) return c;
    return undefined;
  }

  private bindParams(fn: FnDecl, args: Cell[], scope: Scope) {
    fn.params.forEach((p: Param, i) => {
      const given = args[i];
      let c: Cell;
      if (p.rest) c = new Cell({ t: { k: "arr", elem: ANY }, v: new Arr(args.slice(i)) });
      else if (!given || (this.sem.js && p.def && given.val?.t.k === "void")) c = new Cell(p.def ? this.convert(this.eval(p.def), this.type(p.type)) : this.sem.js ? UNDEF : undefined, this.sem.js ? undefined : this.type(p.type));
      else if (this.sem.js) c = new Cell(this.read(given));
      else if (p.byRef) c = given;
      else {
        const t = this.type(p.type);
        // A reference shares the argument; `const T&` of another type binds to a converted copy.
        const same = given.val && (t.k === "any" || typeName(given.val.t, this.sem) === typeName(t, this.sem) || (t.k === "class" && given.val.v instanceof Obj && this.inherits(given.val.v.cls, t.cls?.name)) || (t.k === "arr" && given.val.t.k === "arr" && !given.val.t.braces));
        if (p.type?.ref && (same || !given.val)) c = given;
        else c = new Cell(this.convert(this.read(given, p.name), t), t);
      }
      if (p.pattern) this.unpack(p.pattern, this.read(c), scope);
      else if (p.name) scope.vars.set(p.name, c);
    });
  }

  private runInits(fn: FnDecl, self: Cell) {
    const o = self.val!.v as Obj;
    for (const init of fn.inits!) {
      const args = init.args.map((a) => this.argCell(a));
      const cls = ["base", "super"].includes(init.name) ? this.program.classes.get(this.frame.cls?.bases[0] ?? "") : init.name === "this" ? o.cls : this.program.classes.get(init.name);
      const field = o.fields.get(init.name);
      if (field) {
        const t = field.t ?? ANY;
        field.val = args.length === 1 && !this.isContainer(t) ? this.convert(this.read(args[0]), t) : t.k === "class" ? this.construct(t, args, true) : this.fill(t, args);
      } else if (cls) this.runConstructor(cls, args, self);
      else if (this.sem.js) o.fields.set(init.name, args[0]);
    }
  }

  private isContainer(t: SimType) {
    return t.k === "arr" || t.k === "map" || t.k === "set";
  }

  /** `vector<int> v(n, 0)`, `new int[n]`, `string(3, 'x')`. */
  private fill(t: SimType, args: Cell[]): Val {
    const vals = args.map((a) => this.read(a));
    if (t.k === "arr") {
      if (!vals.length) return { t, v: new Arr(Array.from({ length: t.len ?? 0 }, () => new Cell(this.zero(t.elem), t.elem))) };
      if (vals[0].t.k === "ptr" && vals[1]?.t.k === "ptr") {
        const [a, b] = [vals[0].v as Ptr, vals[1].v as Ptr];
        return { t, v: new Arr(a.cells.slice(a.i, b.i).map((c) => new Cell(this.convert(this.read(c), t.elem), t.elem))) };
      }
      if (vals[0].t.k === "arr") return this.convert({ t: { ...vals[0].t, braces: true }, v: vals[0].v }, t);
      const n = Number(vals[0].v);
      if (!(n >= 0 && n <= 100_000)) throw new Stop(`can't make an array of ${n} elements`);
      const sized = this.sem.js || this.sem.copies || t.len !== undefined;
      return { t, v: new Arr(Array.from({ length: sized ? n : 0 }, () => new Cell(vals[1] ? this.convert(vals[1], t.elem) : this.zero(t.elem), t.elem))) };
    }
    if (t.k === "str") return vals.length === 2 && isNum(vals[0].t) ? this.str(plain(vals[1], this.sem).repeat(Number(vals[0].v))) : vals[0] ? this.convert(vals[0], t) : this.str("");
    if (t.k === "map" || t.k === "set") return vals[0]?.t.k === "arr" ? this.convert(vals[0], t) : { t, v: vals[0]?.v instanceof Dict ? copyVal(vals[0], SEMANTICS.cpp).v : new Dict() };
    return vals[0] ? this.convert(vals[0], t, true) : this.zero(t);
  }

  /** Calls a function value: a lambda, a functor, a function passed by name. */
  callValue(f: Val, args: Cell[]): Val | Cell {
    if (f.t.k === "fn") {
      const fn = f.v as Fn;
      if (fn.native) return fn.native(args);
      const decl = fn.env ? fn.decl! : this.pick(this.program.fns.get(fn.decl!.name) ?? [fn.decl!], args, fn.decl!.name);
      return this.call(decl, args, fn.self, fn.env);
    }
    if (f.t.k === "ptr" && f.v) return this.callValue(this.deref(f), args);
    if (f.v instanceof Obj) return this.call(this.pick(this.methods(f.v.cls, "operator()"), args, "operator()"), args, new Cell(f));
    if (f.t.k === "null" || f.t.k === "void") throw new Stop(this.sem.js ? "TypeError: not a function" : this.nullError());
    throw new Unsupported(`${shown(f, this.sem)} isn't a function`);
  }

  private args(list: Expr[]): Cell[] {
    return list.flatMap((a) => (a.k === "spread" ? (this.eval(a.x).v as Arr).cells.map((c) => new Cell(c.val)) : [this.argCell(a)]));
  }

  /** An argument: the variable itself, so references work, or a temporary. */
  private argCell(a: Expr): Cell {
    return ["name", "index", "member", "un", "call", "cond"].includes(a.k) ? this.place(a) : new Cell(this.eval(a));
  }

  private callExpr(e: Extract<Expr, { k: "call" }>): Val | Cell {
    this.tick();
    const { fn } = e;
    if (fn.k === "member") return this.callMember(e, fn);
    if (fn.k !== "name") return this.callValue(this.eval(fn), this.args(e.args));
    const { name, scope } = fn;
    const given = this.suggested(e, name, this.program.fns.get(name));
    if (given) return given;
    if (!scope) {
      const local = this.frame.scope.find(name);
      if (local) return this.callValue(this.read(local), this.args(e.args));
      if ((name === "super" || name === "base") && this.frame.self) {
        const base = this.program.classes.get(this.frame.cls?.bases[0] ?? "");
        if (base) this.runConstructor(base, this.args(e.args), this.frame.self);
        else if (this.frame.cls?.bases.length && e.args[0]) (this.frame.self.val!.v as Obj).fields.set("message", this.argCell(e.args[0])); // extends Error
        return UNDEF;
      }
    }
    const scoped = scope ? (this.program.classes.get(scope) ?? this.boundClass(scope)) : this.frame.cls;
    let methods = this.methods(scoped, name);
    if (methods.length) {
      const own = this.frame.self?.val?.v;
      if (!scope && own instanceof Obj && own.cls !== scoped && this.virtual(scoped, name)) methods = this.methods(own.cls, name);
      const args = this.args(e.args);
      return this.call(this.pick(methods, args, name), args, this.frame.self, undefined, fn.targs);
    }
    const free = this.program.fns.get(name)?.filter((f) => !f.cls);
    const std = scope && /^(std|chrono|numeric_limits|Math|MathF|Mathf)$/.test(scope);
    const native = (this.src.family === "shader" ? SHADER[name] : undefined) ?? NATIVE[name] ?? (/f$/.test(name) ? NATIVE[name.slice(0, -1)] : undefined);
    if (free?.length && !(std && native)) {
      const args = this.args(e.args);
      const fits = free.filter((f) => args.length <= f.params.length || f.params.some((p) => p.rest));
      const pool = fits.length || !native ? free : undefined;
      if (pool) return this.call(this.pick(pool, args, name), args, undefined, undefined, fn.targs);
    }
    if (scope === "numeric_limits" || (scope && basicType(scope, this.src.family, 64))) {
      const k = constant(this, `${name}()`, scope, fn.targs?.[0] ?? this.limitsType(e));
      if (k) return k;
    }
    const own = this.variable(name, scope);
    if (own && own.val?.t.k === "fn") return this.callValue(own.val, this.args(e.args));
    if (own?.val?.v instanceof Obj && this.methods(own.val.v.cls, "operator()").length) return this.callValue(own.val, this.args(e.args));
    // any(…) is a shader's function, and a type elsewhere.
    if (this.isType(name) && !(this.src.family === "shader" && SHADER[name])) return this.make(this.type({ name, args: fn.targs ?? [], ptr: 0, ref: false, dims: [] }), this.args(e.args), !!e.brace);
    if (!native) return this.macro(name, e.args);
    if (scope && !std) this.assumed.add(`${scope}::${name}`);
    return this.native(name, native, this.args(e.args), fn.targs);
  }

  /** `MAX(a, b)`: its text, as an expression. A macro that's statements (logging, asserts) does nothing. */
  private macro(name: string, args: Expr[]): Val | Cell {
    const m = this.fnMacros.get(name);
    if (!m) this.missing(name, "unknown function");
    let body: Expr;
    try {
      const p = new Parser(tokenize({ path: "", text: m.text, firstLine: 1 }, undefined, this.fnMacros), this.sem.js, this.typeNames);
      body = p.expr();
      if (p.t.k !== "eof") p.fail("a statement");
    } catch {
      this.assumed.add(`${name}(…) skipped`);
      return UNDEF;
    }
    const outer = this.frame.scope;
    const scope = new Scope(outer);
    this.args(args).forEach((c, i) => scope.vars.set(m.params[i] ?? "", c));
    this.frame.scope = scope;
    try {
      return this.place(body);
    } finally {
      this.frame.scope = outer;
    }
  }

  /** `std::numeric_limits<float>::max()`: the type is written before the last `::`. */
  private limitsType(e: Expr): TypeRef | undefined {
    const m = /numeric_limits\s*<\s*([\w: ]+?)\s*>/.exec(e.src.text.slice(e.s, e.e));
    return m ? { name: m[1].replace(/^.*::/, ""), args: [], ptr: 0, ref: false, dims: [] } : undefined;
  }

  native(name: string, fn: Native, args: Cell[], targs?: (TypeRef | Expr)[]): Val | Cell {
    const vec = args.find((a) => a.val?.v instanceof Obj && a.val.v.cls && VECTOR.test(a.val.v.cls.name))?.val;
    if (vec && fn.each) {
      // Shader style: clamp(v, 0.0, 1.0) works on each component.
      const o = vec.v as Obj;
      const parts = [...o.fields.keys()].map((k) => new Cell(this.value(fn.run(this, args.map((a) => (a.val?.v instanceof Obj ? a.val.v.fields.get(k)! : a)), name))));
      return this.construct(vec.t, parts);
    }
    return fn.run(this, args, name, targs?.[0] ? this.arg(targs[0]) : undefined);
  }

  /** `float(x)`, `vec3(1, 2, 3)`, `vector<int>(n)`. */
  private make(t: SimType, args: Cell[], brace = false): Val {
    if (t.k === "class") return brace || !args.length || args.length > 1 || args[0].val?.v !== null ? this.construct(t, args, true) : NULL;
    if (brace && this.isContainer(t)) return this.convert({ t: { k: "arr", elem: ANY, braces: true }, v: new Arr(args) }, t);
    return this.fill(t, args);
  }

  private callMember(e: Extract<Expr, { k: "call" }>, m: Extract<Expr, { k: "member" }>): Val | Cell {
    const given = this.suggested(e, m.name, undefined);
    if (given) return given;
    // Type.method(…): a static method, or a library's (Math.max).
    if (m.x.k === "name" && !this.frame.scope.find(m.x.name) && !this.hasField(m.x.name)) {
      const owner = m.x.name;
      const cls = this.program.classes.get(owner) ?? this.boundClass(owner);
      if (owner === "base" || owner === "super") {
        const args = this.args(e.args);
        const base = this.program.classes.get(this.frame.cls?.bases[0] ?? "");
        return this.call(this.pick(this.methods(base, m.name), args, m.name), args, this.frame.self);
      }
      if (cls) {
        const args = this.args(e.args);
        const fns = this.methods(cls, m.name);
        if (!fns.length) this.missing(`${owner}.${m.name}`, "unknown function");
        return this.call(this.pick(fns, args, m.name), args, undefined, undefined, m.targs);
      }
      if (!this.program.globals.has(owner) && !this.program.enums.has(owner)) {
        const name = m.name[0].toLowerCase() + m.name.slice(1);
        const lib = /^(Math|MathF|Mathf|math|Console|console|System|String|string|Arrays|Array|Integer|Debug|Object|Number|Collections|Enumerable|float|double|int|Float|Double)$/.test(owner);
        const native = lib ? (NATIVE[`${owner}.${m.name}`] ?? NATIVE[name]) : undefined;
        if (native) return this.native(owner === "Mathf" || owner === "MathF" ? `${name}f` : name, native, this.args(e.args), m.targs);
        // A namespace written with dots, or a file's functions behind an object.
        const free = this.program.fns.get(m.name);
        if (free?.length && !this.variable(owner)) {
          const args = this.args(e.args);
          return this.call(this.pick(free, args, m.name), args);
        }
        if (!this.variable(owner)) throw new Unsupported(`unknown function ${owner}.${m.name}`, [owner]);
      }
    }
    let self = this.place(m.x);
    let v = this.read(self, m.x.k === "name" ? m.x.name : undefined);
    const through = v.t.k === "ptr" && v.t.to.k === "class" ? v.t.to.cls : self.t?.k === "class" ? self.t.cls : undefined;
    if (v.t.k === "ptr" && !(v.v && !m.arrow && ["get", "value", "reset", "has_value", "lock"].includes(m.name) && this.deref(v).t.k !== "class")) {
      if (["get", "lock", "value"].includes(m.name) && !m.arrow) return v;
      if (m.name === "has_value" && !m.arrow) return this.bool(!!v.v);
      self = this.target(v);
      v = this.read(self);
    }
    if (m.opt && (v.t.k === "null" || v.t.k === "void")) return this.sem.js ? UNDEF : NULL;
    if (v.t.k === "null" || v.t.k === "void") throw new Stop(this.sem.js ? `TypeError: can't read ${m.name} of ${shown(v, this.sem)}` : this.nullError());
    if (v.v instanceof Obj) {
      let fns = this.methods(v.v.cls, m.name);
      if (through && through !== v.v.cls && !this.virtual(through, m.name)) {
        const fixed = this.methods(through, m.name);
        if (fixed.length && fixed[0] !== fns[0]) {
          this.warn(`${m.name} isn't virtual: ${through.name}'s runs, not ${v.v.cls?.name}'s`);
          fns = fixed;
        }
      }
      const args = this.args(e.args);
      if (fns.length && !fns[0].getter) return this.call(this.pick(fns, args, `${v.v.cls!.name}::${m.name}`), args, self, undefined, m.targs);
      const f = this.field(v.v, m.name) ?? (fns[0]?.getter ? this.cell(this.call(fns[0], [], self)) : undefined);
      if (f) return this.callObjField(f, args, self);
      const native = callMethod(this, self, m.name, args);
      if (native) return native;
      // C# and Kotlin extension methods, C++ free functions of the same name aren't methods.
      const ext = this.sem.copies ? undefined : this.program.fns.get(m.name) ?? [...this.program.classes.values()].flatMap((c) => c.methods.filter((x) => x.name === m.name && x.isStatic));
      if (ext?.length) return this.call(this.pick(ext, [self, ...args], m.name), [self, ...args]);
      this.missing(`${v.v.cls?.name ?? "object"}::${m.name}`, "unknown method");
    }
    const r = callMethod(this, self, m.name, this.args(e.args));
    if (!r) this.missing(m.name, `no method on ${typeName(v.t, this.sem) || v.t.k}:`);
    return r;
  }

  private callObjField(f: Cell, args: Cell[], self: Cell): Val | Cell {
    const v = this.read(f);
    if (this.sem.js && v.t.k === "fn" && (v.v as Fn).decl && !(v.v as Fn).decl!.arrow) return this.call((v.v as Fn).decl!, args, self, (v.v as Fn).env);
    return this.callValue(v, args);
  }

  private hasField(name: string): boolean {
    const o = this.frame.self?.val?.v;
    return (o instanceof Obj && !!this.field(o, name)) || !!this.staticField(this.frame.cls, name);
  }

  // ---- Expressions ----

  /** Remembers a simple value an expression read, for the step's note. */
  private saw(e: Expr, v: Val | undefined) {
    if (this.frame.step && v && (isNum(v.t) || v.t.k === "bool" || v.t.k === "str" || (v.t.k === "null" && this.src.family !== "shader"))) this.frame.seen.set(e, shown(v, this.sem));
  }

  /** Where an expression's value lives; a temporary when it isn't a variable. */
  place(e: Expr): Cell {
    switch (e.k) {
      case "name": {
        const c = this.variable(e.name, e.scope) ?? this.missing(e.scope ? `${e.scope}::${e.name}` : e.name);
        this.saw(e, c.val);
        return c;
      }
      case "index": {
        const c = this.index(this.inner(e.x), e);
        this.saw(e, c.val);
        return c;
      }
      case "member": {
        const c = this.member(e);
        this.saw(e, c.val);
        return c;
      }
      case "un":
        if (e.op === "*") {
          const c = this.target(this.eval(e.x));
          this.saw(e, c.val);
          return c;
        }
        if (e.op === "++" || e.op === "--") return this.bump(e.x, e.op);
        return new Cell(this.eval(e));
      case "assign":
        return this.assign(e);
      case "call":
        return this.cell(this.callExpr(e));
      case "cond":
        return this.place(this.truthy(this.eval(e.c)) ? e.a : e.b);
      case "this":
        return this.sem.copies && this.src.family !== "swift" && this.src.family !== "rust" ? new Cell(this.eval(e)) : (this.frame.self ?? this.missing("this"));
      case "cast": {
        // (vec3&)x and static_cast<T&&>(x) name the same variable.
        if (e.type.ref) return this.place(e.x);
        return new Cell(this.eval(e));
      }
      default:
        return new Cell(this.eval(e));
    }
  }

  /** The array or object inside `a[i]` and `a.b`: read, not assigned, even on an assignment's left. */
  private inner(e: Expr): Cell {
    return this.place(e);
  }

  private member(e: Extract<Expr, { k: "member" }>): Cell {
    if (e.x.k === "name" && !this.frame.scope.find(e.x.name) && !this.hasField(e.x.name)) {
      const owner = e.x.name;
      if (this.program.enums.has(owner)) return this.enumValue(owner, e.name) ?? this.missing(`${owner}.${e.name}`);
      const cls = this.program.classes.get(owner);
      if (cls && !this.program.globals.has(owner)) {
        const st = this.staticField(cls, e.name);
        if (st) return st;
        const getter = this.methods(cls, e.name)[0];
        if (getter?.getter) return this.cell(this.call(getter, []));
        if (getter) return new Cell({ t: FN, v: { decl: getter, env: new Scope() } satisfies Fn });
        this.missing(`${owner}.${e.name}`);
      }
      const k = constant(this, e.name, owner);
      if (k) return new Cell(k);
    }
    let self = this.inner(e.x);
    let v = this.read(self);
    if (v.t.k === "ptr") {
      self = this.target(v);
      v = this.read(self);
    }
    if (v.t.k === "null" || v.t.k === "void") {
      if (e.opt) return new Cell(this.sem.js ? UNDEF : NULL);
      throw new Stop(this.sem.js ? `TypeError: can't read ${e.name} of ${shown(v, this.sem)}` : this.nullError());
    }
    if (v.v instanceof Obj) {
      const f = this.field(v.v, e.name);
      if (f) return f;
      const m = this.methods(v.v.cls, e.name);
      if (m[0]?.getter) return this.cell(this.call(m.find((x) => x.getter)!, [], self));
      if (m.length) return new Cell({ t: FN, v: { decl: m[0], env: new Scope(), self } satisfies Fn });
      const swizzle = this.swizzle(v, e.name);
      if (swizzle) return swizzle;
      if (this.sem.js) return this.addField(v.v, e.name);
      const native = callMethod(this, self, e.name, []);
      if (native) return this.cell(native);
      this.missing(`${v.v.cls?.name ?? "object"}::${e.name}`, "no field");
    }
    const r = callMethod(this, self, e.name, []);
    if (!r) this.missing(e.name, `no member on ${typeName(v.t, this.sem) || v.t.k}:`);
    return this.cell(r);
  }

  /** `v.xy`, `color.rgb`. */
  private swizzle(v: Val, name: string): Cell | undefined {
    const cells = this.components(v, name);
    if (!cells || cells.length === 1) return cells?.[0];
    const t = (v.v as Obj).cls!.name.replace(/\d$/, String(cells.length));
    this.addVector(t);
    return new Cell(this.construct({ k: "class", cls: this.program.classes.get(t) }, cells));
  }

  /** The components `v.xy` or `color.rgb` names. */
  private components(v: Val, name: string): Cell[] | undefined {
    if (!(v.v instanceof Obj)) return undefined;
    const cls = (v.v as Obj).cls;
    const m = cls && VECTOR.exec(cls.name);
    if (!m || !/^([xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/.test(name)) return undefined;
    const cells = [...name].map((c) => (v.v as Obj).fields.get("xyzw"["xyzwrgbastpq".indexOf(c) % 4]));
    return cells.some((c) => !c) ? undefined : (cells as Cell[]);
  }

  eval(e: Expr): Val {
    this.tick();
    switch (e.k) {
      case "num": return this.literal(e.text);
      case "str": return this.str(e.v);
      case "chr": return { t: basicType("char", this.src.family, 64)!, v: e.v.codePointAt(0) ?? 0 };
      case "bool": return this.bool(e.v);
      case "null": return e.undef ? UNDEF : NULL;
      case "tpl": return this.str(e.parts.map((p) => (typeof p === "string" ? p : plain(this.eval(p), this.sem))).join(""));
      case "this": {
        const self = this.frame.self ?? this.missing("this");
        return this.sem.bounds === "undefined" ? { t: { k: "ptr", to: self.val!.t }, v: { cells: [self], i: 0 } } : this.read(self);
      }
      case "name": case "index": case "member": {
        const c = this.place(e);
        const v = this.read(c, e.k === "name" ? e.name : e.k === "member" ? e.name : "it");
        this.saw(e, v);
        return v;
      }
      case "assign": case "cond": case "call": return this.read(this.place(e));
      case "un": return this.unary(e);
      case "post": {
        const c = this.place(e.x);
        const old = copyVal(this.read(c), this.sem);
        this.bump(e.x, e.op);
        return old;
      }
      case "bin": return this.binary(e);
      case "cast": {
        const t = this.type(e.type);
        const c = this.place(e.x);
        return e.type.ref ? this.read(c) : this.convert(this.read(c), t, true);
      }
      case "list": {
        const cells = this.args(e.items).map((c) => new Cell(c.val && (e.js ? c.val : copyVal(c.val, this.sem))));
        const t: SimType = { k: "arr", elem: e.js && !this.sem.js && cells[0]?.val ? cells[0].val.t : ANY, braces: !e.js };
        return { t, v: new Arr(cells) };
      }
      case "object": {
        const o = new Obj();
        for (const i of e.items) {
          if (i.v.k === "spread") for (const [k, c] of ((this.eval(i.v.x).v as Obj | null)?.fields ?? [])) o.fields.set(k, new Cell(c.val));
          else o.fields.set(i.computed ? plain(this.eval(i.computed), this.sem) : i.key!, new Cell(this.eval(i.v)));
        }
        return { t: { k: "class" }, v: o };
      }
      case "lambda": {
        let env = this.frame.scope;
        if (e.fn.byCopy) {
          // [=] keeps the values from now.
          const copy = new Scope();
          for (let s: Scope | undefined = env; s; s = s.parent) for (const [k, c] of s.vars) if (!copy.vars.has(k)) copy.vars.set(k, new Cell(c.val && copyVal(c.val, this.sem), c.t));
          env = copy;
        }
        return { t: FN, v: { decl: e.fn, env, self: e.fn.arrow ? this.frame.self : undefined } satisfies Fn };
      }
      case "new": return this.evalNew(e);
      case "sizeof": return this.size(this.sizeOf(e.type ? this.type(e.type) : this.eval(e.x!).t, e.type ? undefined : this.eval(e.x!)));
      case "is": {
        const v = this.eval(e.x);
        const t = e.type.name;
        const is = v.v instanceof Obj ? this.inherits(v.v.cls, t) : v.v instanceof Arr ? LISTS.has(t) : !this.sem.js && typeName(v.t, this.sem) === typeName(basicType(t, this.src.family, 64), this.sem);
        if (is && e.name) this.frame.scope.vars.set(e.name, new Cell(v));
        return this.bool(is);
      }
      case "seq": return e.items.map((i) => this.eval(i))[e.items.length - 1];
      case "spread": throw new Unsupported("a spread here");
    }
  }

  private evalNew(e: Extract<Expr, { k: "new" }>): Val {
    const { name } = e.type;
    if (this.sem.js && !this.program.classes.has(name)) {
      const args = this.args(e.args);
      if (name === "Array") return this.fill({ k: "arr", elem: ANY }, args.length === 1 ? [args[0], new Cell(UNDEF)] : [new Cell({ t: { k: "arr", elem: ANY }, v: new Arr(args) })]);
      if (/Array$/.test(name)) return this.fill({ k: "arr", elem: name.startsWith("Float32") ? FLOAT : (basicType(`${name.replace(/(Clamped)?Array$/, "").toLowerCase()}_t`, "cpp", 64) ?? DOUBLE) }, args);
      if (MAPS.has(name) || SETS.has(name)) return this.fill({ k: MAPS.has(name) ? "map" : "set", key: ANY, val: ANY }, args);
      if (/Error$/.test(name)) return this.error(name, args[0]?.val);
      this.missing(name, "unknown class");
    }
    if (/(Exception|Error)$/.test(name) && !this.program.classes.has(name)) return this.error(name, this.args(e.args)[0]?.val);
    const t = this.type(e.type);
    if (t.k === "arr" && e.type.dims.length) {
      const arr = e.init ? this.convert(this.eval(e.init), t) : t.len === undefined ? this.fill(t, []) : { t, v: new Arr(Array.from({ length: t.len }, () => new Cell(this.plainData(t.elem) && this.sem.garbage ? undefined : this.zero(t.elem), t.elem))) };
      return this.sem.bounds === "undefined" ? this.convert(arr, { k: "ptr", to: t.elem }) : arr;
    }
    const made = this.make(t, this.args(e.args));
    if (e.init?.k === "object" && made.v instanceof Obj) for (const i of e.init.items) this.store(this.field(made.v, i.key!) ?? this.missing(`${name}.${i.key}`), this.eval(i.v));
    else if (e.init) return this.convert(this.eval(e.init), t);
    return this.sem.bounds === "undefined" ? { t: { k: "ptr", to: t }, v: { cells: [new Cell(made, t)], i: 0 } } : made;
  }

  /** A library exception: just its name and message. */
  error(name: string, message?: Val): Val {
    const cls: ClassDecl = { name, kind: "class", tparams: [], bases: [], fields: [], methods: [], src: { path: "", text: "", firstLine: 1 } };
    const o = new Obj(cls);
    o.fields.set("message", new Cell(message ?? this.str("")));
    return { t: { k: "class", cls }, v: o };
  }

  private sizeOf(t: SimType, v?: Val): number {
    switch (t.k) {
      case "int": case "float": return (t.bits || 64) / 8;
      case "bool": return 1;
      case "ptr": case "fn": return 8;
      case "arr": return t.name && t.len === undefined ? 24 : ((v?.v as Arr)?.cells.length ?? t.len ?? 0) * this.sizeOf(t.elem);
      case "class": {
        const sizes = (t.cls?.fields ?? []).filter((f) => !f.isStatic).map((f) => ({ n: this.sizeOf(this.type(f.type)), t: this.type(f.type) }));
        let at = 0;
        let align = 1;
        for (const s of sizes) {
          const a = s.t.k === "class" ? 4 : s.t.k === "arr" ? this.sizeOf(s.t.elem) : s.n;
          align = Math.max(align, a);
          at = Math.ceil(at / a) * a + s.n;
        }
        return Math.max(1, Math.ceil(at / align) * align);
      }
      default: return 8;
    }
  }

  private literals = new Map<string, Val>();
  private literal(text: string): Val {
    let v = this.literals.get(text);
    if (!v) this.literals.set(text, (v = this.readLiteral(text)));
    return v;
  }
  private readLiteral(text: string): Val {
    const { family } = this.src;
    if (/^0[xXbB]/.test(text)) {
      const body = text.replace(/[uUlLn]+$/, "");
      const n = BigInt(body);
      if (this.sem.js) return { t: /n$/.test(text) ? basicType("bigint", "js", 64)! : basicType("number", "js", 64)!, v: /n$/.test(text) ? n : Number(n) };
      const t = /[uU]/.test(text.slice(body.length)) || (n > 0x7fffffffn && n <= 0xffffffffn) ? basicType("uint32_t", family, 64)! : n > 0xffffffffn || /[lL]/.test(text) ? basicType("int64_t", family, 64)! : basicType("int", family, 64)!;
      return this.toNumber({ t: { k: "int", name: "", bits: 0, signed: true }, v: n }, t, true);
    }
    if (this.sem.js) return /n$/.test(text) ? { t: basicType("bigint", "js", 64)!, v: BigInt(text.slice(0, -1)) } : { t: basicType("number", "js", 64)!, v: Number(text) };
    const suffix = /[a-zA-Z]*$/.exec(text)![0].toLowerCase();
    const digits = text.slice(0, text.length - suffix.length);
    if (/[.eE]/.test(digits) || /^[fdmh]/.test(suffix)) {
      const single = suffix.startsWith("f") || suffix.startsWith("h") || (family === "shader" && suffix !== "lf");
      return this.toNumber({ t: DOUBLE, v: Number(digits) }, single ? FLOAT : DOUBLE, true);
    }
    const octal = /^0\d+$/.test(digits) && ["c", "cpp", "java", "go"].includes(family);
    const n = octal ? BigInt(`0o${digits.slice(1)}`) : BigInt(digits);
    const unsigned = suffix.includes("u");
    const wide = suffix.includes("ll") || (suffix.includes("l") && (this.src.longBits === 64 || !this.sem.garbage)) || n > (unsigned ? 0xffffffffn : 0x7fffffffn);
    const t = wide ? basicType(unsigned ? "uint64_t" : "int64_t", family, 64)! : unsigned ? basicType("unsigned int", family, 64)! : basicType("int", family, 64)!;
    return this.toNumber({ t: { k: "int", name: "", bits: 0, signed: true }, v: n }, family === "python" || family === "lua" ? basicType("pyint", family, 64)! : t, true);
  }

  private bump(x: Expr, op: string): Cell {
    const c = this.place(x);
    const v = this.read(c, x.k === "name" ? x.name : undefined);
    if (v.v instanceof Obj) {
      const m = this.methods(v.v.cls, `operator${op}`);
      if (m.length) {
        this.call(m.find((f) => !f.params.length) ?? m[0], m.some((f) => !f.params.length) ? [] : [new Cell(this.num(0))], c);
        return c;
      }
    }
    if (v.t.k === "ptr") c.val = { t: v.t, v: { cells: v.v.cells, i: v.v.i + (op === "++" ? 1 : -1) } };
    else {
      const one = this.toNumber({ t: INT, v: 1 }, isNum(v.t) ? v.t : INT, true);
      c.val = this.toNumber(this.arith(op[0], v, one), v.t, false);
    }
    this.frame.seen.delete(x);
    return c;
  }

  private assign(e: Extract<Expr, { k: "assign" }>): Cell {
    if (e.l.k === "list" || e.l.k === "object") {
      // [a, b] = [b, a]
      if (e.l.k !== "list") throw new Unsupported("assigning to a pattern");
      const from = (this.eval(e.r).v as Arr).cells.map((c) => c.val);
      e.l.items.forEach((t, i) => (this.place(t).val = from[i]));
      return new Cell(UNDEF);
    }
    const op = e.op.slice(0, -1);
    if (e.l.k === "member" && e.l.name.length > 1 && /^([xyzw]{2,4}|[rgba]{2,4}|[stpq]{2,4})$/.test(e.l.name)) {
      // v.xy = …: writes those components.
      const owner = this.read(this.inner(e.l.x));
      const own = owner.v instanceof Obj && this.field(owner.v, e.l.name);
      const cells = own ? undefined : this.components(owner, e.l.name);
      if (cells) {
        let r = this.eval(e.r);
        if (op) r = this.binop(op, this.read(this.swizzle(owner, e.l.name)!), r);
        const from = r.v instanceof Obj ? [...r.v.fields.values()].map((c) => this.read(c)) : cells.map(() => r);
        cells.forEach((c, i) => from[i] && this.store(c, from[i]));
        this.frame.seen.delete(e.l);
        return new Cell(r);
      }
    }
    const left = () => {
      const before = this.assigning;
      this.assigning = true;
      try {
        return this.place(e.l);
      } finally {
        this.assigning = before;
      }
    };
    if (["&&", "||", "??"].includes(op)) {
      const c = left();
      const v = this.read(c);
      const keep = op === "&&" ? !this.truthy(v) : op === "||" ? this.truthy(v) : v.t.k !== "null" && v.t.k !== "void";
      if (!keep) this.store(c, this.eval(e.r));
      return c;
    }
    if (!op) {
      const r = this.eval(e.r);
      const c = left();
      const old = c.val;
      const own = old?.v instanceof Obj ? this.methods(old.v.cls, "operator=").filter((m) => m.body && m.params.length === 1) : [];
      const other = r.v instanceof Obj && old?.v instanceof Obj && r.v.cls === old.v.cls;
      if (own.length && !other) this.call(this.pick(own, [new Cell(r)], "operator="), [new Cell(r)], c);
      else this.store(c, r);
      this.frame.seen.delete(e.l);
      return c;
    }
    const c = left();
    const l = this.read(c, e.l.k === "name" ? e.l.name : undefined);
    const r = this.eval(e.r);
    if (l.v instanceof Obj) {
      const ops = this.methods(l.v.cls, `operator${e.op}`);
      const matrix = r.v instanceof Obj && this.src.family === "shader" && MATRIX.test(r.v.cls?.name ?? "");
      if (ops.length && !matrix) {
        this.call(this.pick(ops, [new Cell(r)], `operator${e.op}`), [new Cell(r)], c);
        return c;
      }
    }
    const v = this.binop(op, l, r);
    // x += 1 on a narrow type converts back without comment, as the language does; a lost overflow is still reported.
    c.val = isNum(l.t) && isNum(v.t) && !this.sem.js ? this.toNumber(v, c.t && isNum(c.t) ? c.t : l.t, v.t.k === "float" || l.t.k === "float") : v.t.k === "ptr" || v.t.k === "str" || this.sem.js ? v : this.convert(v, c.t ?? l.t);
    this.frame.seen.delete(e.l);
    return c;
  }

  private unary(e: Extract<Expr, { k: "un" }>): Val {
    if (e.op === "*" || e.op === "++" || e.op === "--") return this.read(this.place(e));
    if (e.op === "&") {
      // &v[i] points into the array, so pointer arithmetic works on it.
      if (e.x.k === "index") {
        const base = this.read(this.place(e.x.x));
        const i = Number(this.eval(e.x.i).v);
        if (base.v instanceof Arr) return { t: { k: "ptr", to: base.t.k === "arr" ? base.t.elem : ANY }, v: { cells: base.v.cells, i } };
        if (base.t.k === "ptr" && base.v) return { t: base.t, v: { cells: base.v.cells, i: base.v.i + i } };
      }
      const c = this.place(e.x);
      if (c.val?.t.k === "fn") return c.val;
      // &m.e00 points into the object's memory: its next numbers follow.
      const owner = e.x.k === "member" ? this.read(this.place(e.x.x)) : e.x.k === "name" ? this.frame.self?.val : undefined;
      const o = owner?.t.k === "ptr" && owner.v ? this.deref(owner).v : owner?.v;
      if (o instanceof Obj && this.sem.garbage && c.t && isNum(c.t)) {
        const cells = this.flat(o);
        const i = cells.indexOf(c);
        if (i >= 0) return { t: { k: "ptr", to: c.t }, v: { cells, i } };
      }
      return { t: { k: "ptr", to: c.t && c.t.k !== "any" ? c.t : (c.val?.t ?? ANY) }, v: { cells: [c], i: 0 } };
    }
    if (e.op === "typeof") {
      const v = e.x.k === "name" && !this.variable(e.x.name) ? UNDEF : this.eval(e.x);
      return this.str(v.t.k === "float" ? "number" : v.t.k === "int" ? "bigint" : v.t.k === "str" ? "string" : v.t.k === "bool" ? "boolean" : v.t.k === "fn" ? "function" : v.t.k === "void" ? "undefined" : "object");
    }
    const v = this.eval(e.x);
    if (v.v instanceof Obj) {
      const c = new Cell(v);
      const m = this.methods(v.v.cls, `operator${e.op}`).find((f) => !f.params.length);
      if (m) return this.value(this.call(m, [], c));
      const free = [...(this.program.fns.get(`operator${e.op}`) ?? []), ...this.methods(v.v.cls, `operator${e.op}`)].find((f) => f.params.length === 1);
      if (free) return this.value(this.call(free, [c]));
    }
    if (e.op === "!") return this.bool(!this.truthy(v));
    const n = v.t.k === "bool" ? this.toNumber(v, INT, true) : v;
    if (!isNum(n.t)) throw new Unsupported(`${e.op} on ${typeName(v.t, this.sem) || v.t.k}`);
    if (e.op === "+") return this.promote(n);
    if (e.op === "-") {
      if (n.t.k === "float") return { t: n.t, v: -n.v };
      return this.arith("-", this.toNumber({ t: INT, v: 0 }, this.promote(n).t, true), n);
    }
    const p = this.promote(n);
    if (this.sem.js && p.t.k === "float") return { t: p.t, v: ~p.v };
    if (p.t.k !== "int") throw new Unsupported("~ on a float");
    return { t: p.t, v: wrapInt(~BigInt(p.v), p.t).v };
  }

  /** Small integers become int before arithmetic, in the languages that do that. */
  private promote(v: Val): Val {
    return this.sem.promotes && v.t.k === "int" && (v.t.bits === 8 || v.t.bits === 16 || v.t.enumOf) ? { t: INT, v: Number(v.v) } : v;
  }

  private binary(e: Extract<Expr, { k: "bin" }>): Val {
    const l = this.eval(e.l);
    if (e.op === "&&" || e.op === "||") {
      if (this.truthy(l) !== (e.op === "&&")) return this.sem.js ? l : this.bool(e.op === "||");
      const r = this.eval(e.r);
      return this.sem.js ? r : this.bool(this.truthy(r));
    }
    if (e.op === "??") return l.t.k === "null" || l.t.k === "void" || ((l.t.k === "ptr" || l.t.k === "str") && l.v === null) ? this.eval(e.r) : l;
    let r = this.eval(e.r);
    // Go, Rust, Swift, shaders: a plain number takes the other side's type.
    let left = l;
    if (this.sem.literalsAdapt && isNum(l.t) && isNum(r.t) && typeName(l.t, this.sem) !== typeName(r.t, this.sem)) {
      const bare = (x: Expr): boolean => x.k === "num" || (x.k === "un" && bare(x.x));
      if (bare(e.r) && !(l.t.k === "int" && r.t.k === "float")) r = this.toNumber(r, l.t, true);
      else if (bare(e.l) && !(r.t.k === "int" && l.t.k === "float")) left = this.toNumber(l, r.t, true);
    }
    return this.binop(e.op, left, r);
  }

  /** Any two values and an operator: overloads, pointers, strings, then numbers. */
  binop(op: string, l: Val, r: Val): Val {
    const eq = op === "==" || op === "===";
    const ne = op === "!=" || op === "!==";
    if (l.t.k === "stream" && op === "<<") {
      this.print(plain(r, this.sem));
      return l;
    }
    if (l.v instanceof Obj || r.v instanceof Obj) {
      const over = this.overload(op, l, r) ?? (ne ? this.negated(this.overload("==", l, r)) : undefined);
      if (over) return over;
      if (eq || ne) {
        if (l.v instanceof Obj && r.v instanceof Obj && copied(l, this.sem)) throw new Unsupported(`${typeName(l.t, this.sem)} has no operator==`, [`${typeName(l.t, this.sem)}::operator==`]);
        return this.bool((l.v === r.v) === eq);
      }
      if (!(op === "+" && (l.t.k === "str" || r.t.k === "str"))) throw new Unsupported(`no operator${op} for ${typeName(l.t, this.sem) || l.t.k} and ${typeName(r.t, this.sem) || r.t.k}`, [`operator${op}`]);
    }
    if (l.t.k === "str" || r.t.k === "str") {
      const text = (v: Val) => (cString(v, this.sem) !== undefined ? this.str(cString(v, this.sem)!) : v);
      return this.strings(op, text(l), text(r));
    }
    if (["ptr", "arr", "null", "void", "map", "set", "fn"].some((k) => k === l.t.k || k === r.t.k)) return this.pointers(op, l, r);
    const a = l.t.k === "bool" ? this.toNumber(l, this.sem.js ? DOUBLE : INT, true) : l;
    const b = r.t.k === "bool" ? this.toNumber(r, this.sem.js ? DOUBLE : INT, true) : r;
    if (l.t.k === "bool" && r.t.k === "bool" && ["&", "|", "^"].includes(op)) return this.bool(op === "&" ? l.v && r.v : op === "|" ? l.v || r.v : l.v !== r.v);
    if (this.sem.js && (op === "===" || op === "!==") && l.t.k !== r.t.k) return this.bool(op === "!==");
    if (isNum(a.t) && isNum(b.t)) return this.arith(op, a, b);
    throw new Unsupported(`${op} on ${l.t.k} and ${r.t.k}`);
  }

  private negated(v: Val | undefined): Val | undefined {
    return v && this.bool(!this.truthy(v));
  }

  private overload(op: string, l: Val, r: Val): Val | undefined {
    const name = `operator${op}`;
    const [a, b] = [new Cell(l), new Cell(r)];
    const can = (f: FnDecl, n: number) => f.params.length === n && (f.body || f.inits);
    const inClass = l.v instanceof Obj ? this.methods(l.v.cls, name) : [];
    const one = inClass.filter((f) => can(f, 1));
    const two = [...(this.program.fns.get(name) ?? []), ...inClass, ...(r.v instanceof Obj ? this.methods(r.v.cls, name) : [])].filter((f) => can(f, 2));
    const fits = (f: FnDecl, args: Val[]) =>
      f.params.every((p, i) => {
        const t = p.type && !f.tparams.includes(p.type.name) ? this.program.classes.get(p.type.name)?.name : undefined;
        const v = args[i].v;
        // vec *= mat isn't vec *= float.
        if (v instanceof Obj && this.src.family === "shader" && p.type && basicType(p.type.name, "shader", 32)) return false;
        return v instanceof Obj ? !t || this.inherits(v.cls, t) : !t || one.length + two.length === 1 || !!this.methods(this.program.classes.get(t), "constructor").some((c) => c.params.filter((x) => !x.def).length === 1);
      });
    const free = two.filter((f) => fits(f, [l, r]));
    const own = one.filter((f) => fits(f, [r]));
    if (own.length) return this.value(this.call(this.pick(own, [b], name), [b], a));
    if (free.length) return this.value(this.call(this.pick(free, [a, b], name), [a, b]));
    return undefined;
  }

  private sameContents(l: Val, r: Val): boolean {
    const same = (a: Cell, b: Cell) => Boolean(this.binop("==", this.read(a), this.read(b)).v);
    if (l.v instanceof Arr && r.v instanceof Arr) {
      const { cells } = r.v;
      return l.v.cells.length === cells.length && l.v.cells.every((c, i) => same(c, cells[i]));
    }
    if (!(l.v instanceof Dict && r.v instanceof Dict)) return false;
    const other = r.v.entries;
    return l.v.entries.size === other.size && [...l.v.entries].every(([k, e]) => other.has(k) && (l.t.k === "set" || same(e.cell, other.get(k)!.cell)));
  }

  private strings(op: string, l: Val, r: Val): Val {
    if (op === "+") {
      if (this.src.family === "cpp" && isNum(l.t) !== isNum(r.t) && !((isNum(l.t) ? l : r).t as { char?: boolean }).char) throw new Unsupported("a string literal plus a number is pointer arithmetic");
      return this.str(plain(l, this.sem) + plain(r, this.sem));
    }
    if (op === "*" && this.sem.name === "Python") return this.str((l.t.k === "str" ? l : r).v.repeat(Math.max(0, Number((l.t.k === "str" ? r : l).v))));
    const same = l.t.k === "str" && r.t.k === "str";
    if (this.sem.js && ((["-", "*", "/", "%", "**"].includes(op)) || (!same && ["<", ">", "<=", ">=", "==", "!="].includes(op)))) {
      const n = (v: Val): Val => ({ t: basicType("number", "js", 64)!, v: Number(v.v) });
      this.warn(`${shown(l.t.k === "str" ? l : r, this.sem)} is turned into a number`);
      return this.arith(op, n(l), n(r));
    }
    if (op === "==" || op === "===") return this.bool(same ? l.v === r.v : !!(l.t.k === "null" && r.v === null));
    if (op === "!=" || op === "!==") return this.bool(same ? l.v !== r.v : !(l.t.k === "null" && r.v === null));
    if (!same) throw new Unsupported(`${op} on a string and ${typeName(l.t.k === "str" ? r.t : l.t, this.sem)}`);
    if (!["<", ">", "<=", ">="].includes(op)) throw new Unsupported(`${op} on strings`);
    return this.bool(op === "<" ? l.v < r.v : op === ">" ? l.v > r.v : op === "<=" ? l.v <= r.v : l.v >= r.v);
  }

  private pointers(op: string, l: Val, r: Val): Val {
    const eq = ["==", "==="].includes(op);
    const ne = ["!=", "!=="].includes(op);
    // std::vector, std::map and Python's lists compare what's in them; plain arrays, and Java's or C#'s, whether they're the same one.
    const holds = (v: Val) => ((v.t.k === "arr" && (v.t.name || !this.sem.garbage)) || v.t.k === "map" || v.t.k === "set") && v.v;
    if ((eq || ne) && (this.sem.garbage || this.sem.name === "Python") && holds(l) && holds(r)) return this.bool(this.sameContents(l, r) === eq);
    const asPtr = (v: Val): Val => (v.t.k === "arr" && v.v && this.sem.garbage ? { t: { k: "ptr", to: v.t.elem }, v: { cells: v.v.cells, i: 0 } } : v);
    const [a, b] = [asPtr(l), asPtr(r)];
    const [p, q] = [a.v, b.v];
    if (eq || ne) {
      const nil = (v: Val) => v.t.k === "null" || v.t.k === "void" || v.v === null || (v.t.k === "int" && Number(v.v) === 0);
      const strict = op.length === 3;
      const same = nil(a) || nil(b) ? nil(a) && nil(b) && (!strict || a.t.k === b.t.k) : a.t.k === "ptr" && b.t.k === "ptr" ? p.cells[p.i] === q.cells[q.i] && (p.cells === q.cells ? p.i === q.i : p.i < p.cells.length) : p === q;
      return this.bool(same === eq);
    }
    if (a.t.k === "ptr" && p && isNum(b.t) && (op === "+" || op === "-")) {
      const i = p.i + (op === "+" ? 1 : -1) * Number(b.v);
      if (i < 0 || i > p.cells.length) this.warn(`the pointer leaves the array (index ${i} of ${p.cells.length}): undefined behaviour`);
      return { t: a.t, v: { cells: p.cells, i } };
    }
    if (b.t.k === "ptr" && op === "+") return this.pointers(op, b, a);
    if (a.t.k === "ptr" && b.t.k === "ptr" && p && q) {
      if (p.cells !== q.cells) throw new Stop(`${op} on pointers into different arrays: undefined behaviour`);
      if (op === "-") return this.num(p.i - q.i, basicType("ptrdiff_t", "cpp", 64));
      return this.arith(op, this.num(p.i), this.num(q.i));
    }
    if (a.t.k === "arr" && b.t.k === "arr" && op === "+") return { t: a.t, v: new Arr([...p.cells, ...q.cells].map((c: Cell) => new Cell(c.val, c.t))) };
    if (this.sem.js && (a.t.k === "void" || b.t.k === "void")) return ["<", ">", "<=", ">="].includes(op) ? this.bool(false) : { t: DOUBLE, v: NaN };
    if (this.sem.js) return this.arith(op, this.toNumber({ t: BOOL, v: 0 }, DOUBLE, true), isNum(b.t) ? b : this.toNumber({ t: BOOL, v: 0 }, DOUBLE, true));
    if (!p || !q) throw new Stop(this.nullError());
    throw new Unsupported(`${op} on ${typeName(l.t, this.sem) || l.t.k} and ${typeName(r.t, this.sem) || r.t.k}`);
  }

  /** The type both sides are converted to: C's "usual arithmetic conversions", and the others' versions. */
  common(a: SimType, b: SimType): Extract<SimType, { k: "int" | "float" }> {
    if (!isNum(a) || !isNum(b)) return DOUBLE as Extract<SimType, { k: "float" }>;
    if (a.k === "float" || b.k === "float") {
      if (a.k === "float" && b.k === "float") return a.bits >= b.bits ? a : b;
      return (a.k === "float" ? a : b) as Extract<SimType, { k: "float" }>;
    }
    if (a.bits === 0 || b.bits === 0) return a.bits === 0 ? a : b;
    if (a.bits !== b.bits) return a.bits > b.bits ? a : b;
    if (a.signed === b.signed) return a;
    if (this.sem.name === "C#" && a.bits === 32) return { k: "int", name: "long", bits: 64, signed: true };
    return a.signed ? b : a;
  }

  arith(op: string, l: Val, r: Val): Val {
    const a = this.promote(l);
    const b = this.promote(r);
    if (op === "<<" || op === ">>" || op === ">>>") return this.shift(op, a, b);
    const t = this.common(a.t, b.t);
    const compare = ["<", ">", "<=", ">=", "==", "!=", "===", "!=="].includes(op);
    if (compare && t.k === "int" && !t.signed)
      for (const v of [a, b])
        if (v.t.k === "int" && v.t.signed && v.v < 0) this.warn(`${v.v} is compared as ${t.name}: it counts as ${wrapInt(v.v, t).v}`);
    const x = this.toNumber(a, t, true).v;
    const y = this.toNumber(b, t, true).v;
    switch (op) {
      case "<": return this.bool(x < y);
      case ">": return this.bool(x > y);
      case "<=": return this.bool(x <= y);
      case ">=": return this.bool(x >= y);
      case "==": case "===": return this.bool(x === y);
      case "!=": case "!==": return this.bool(x !== y);
    }
    if (t.k === "float") {
      if (this.sem.js && ["&", "|", "^"].includes(op)) return { t, v: op === "&" ? x & y : op === "|" ? x | y : x ^ y };
      const f: Record<string, () => number> = {
        "+": () => x + y, "-": () => x - y, "*": () => x * y, "/": () => x / y, "**": () => x ** y,
        "%": () => (this.sem.floorMod && y ? ((x % y) + y) % y : x % y),
      };
      if (!f[op]) throw new Unsupported(`${op} on ${t.name}`);
      if (op === "/" && y === 0 && !this.sem.js) {
        if (this.sem.name === "Python") throw new Stop("ZeroDivisionError");
        this.warn(`divides by zero: gives ${shown({ t, v: x / y }, this.sem)}`);
      }
      const v = f[op]();
      return { t, v: t.bits === 32 ? Math.fround(v) : v };
    }
    if ((op === "/" || op === "%") && Number(y) === 0) throw new Stop(`division by zero${{ "C++": ": undefined behaviour (usually a crash)", C: ": undefined behaviour (usually a crash)", "C#": ": DivideByZeroException", Java: ": ArithmeticException", Python: ": ZeroDivisionError", Go: ": panic" }[this.sem.name] ?? ""}`);
    if (op === "/" && this.sem.realDivision && !this.sem.js) return { t: { k: "float", name: "float", bits: 64 }, v: Number(x) / Number(y) };
    if (op === "**") return this.whole(BigInt(x) ** BigInt(y), t, l, r, op);
    let v: number | bigint;
    if (typeof x === "bigint" || op === "*") {
      const [p, q] = [BigInt(x), BigInt(y)];
      v = op === "+" ? p + q : op === "-" ? p - q : op === "*" ? p * q : op === "/" ? p / q : op === "%" ? (this.sem.floorMod ? ((p % q) + q) % q : p % q) : op === "&" ? p & q : op === "|" ? p | q : op === "^" ? p ^ q : this.noOp(op);
    } else v = op === "+" ? x + y : op === "-" ? x - y : op === "/" ? Math.trunc(x / y) : op === "%" ? (this.sem.floorMod ? ((x % y) + y) % y : x % y) : op === "&" ? x & y : op === "|" ? x | y : op === "^" ? x ^ y : this.noOp(op);
    return this.whole(v, t, l, r, op);
  }

  private noOp(op: string): never {
    throw new Unsupported(`the operator ${op}`);
  }

  /** An integer result in its type, with what the language does when it doesn't fit. */
  private whole(v: number | bigint, t: Extract<SimType, { k: "int" }>, l: Val, r: Val, op: string): Val {
    const w = wrapInt(v, t);
    if (w.changed && !["&", "|", "^"].includes(op)) {
      if (this.sem.overflow === "panics") throw new Stop(`${l.v} ${op} ${r.v} overflows ${t.name}: panic`);
      const how = this.sem.overflow === "undefined" && t.signed ? ` (undefined behaviour in ${this.sem.name})` : "";
      this.warn(`${l.v} ${op} ${r.v} doesn't fit in ${t.name}: wraps to ${w.v}${how}`);
    }
    return { t: t.enumOf ? INT : t, v: w.v };
  }

  private shift(op: string, a: Val, b: Val): Val {
    const n = Number(b.v);
    if (this.sem.js && a.t.k === "float") return { t: a.t, v: op === "<<" ? a.v << n : op === ">>" ? a.v >> n : a.v >>> n };
    if (a.t.k !== "int") throw new Unsupported(`${op} on ${typeName(a.t, this.sem)}`);
    const { bits } = a.t;
    if (bits && (n < 0 || n >= bits)) {
      if (this.sem.overflow === "panics") throw new Stop(`shifts ${bits} bits by ${n}: panic`);
      this.warn(`shifts a ${bits}-bit value by ${n}${this.sem.overflow === "undefined" ? ": undefined behaviour" : ` (counts as ${n & (bits - 1)})`}`);
    }
    const by = BigInt(bits ? n & (bits - 1) : n);
    const x = op === ">>>" && bits ? BigInt.asUintN(bits, BigInt(a.v)) : BigInt(a.v);
    return { t: a.t, v: wrapInt(op === "<<" ? x << by : x >> by, a.t).v };
  }

  print(text: string) {
    if (this.output.length < 4000) this.output += text;
  }

  // ---- Statements ----

  /** A variable's first value, or undefined when it has none. */
  private initial(t: SimType, init?: Expr, args?: Expr[]): Val | undefined {
    if (args) return t.k === "any" ? this.eval(args[0]) : this.make(t, this.args(args));
    if (!init) return undefined;
    return this.convert(this.eval(init), t);
  }

  private unpack(p: Pattern, v: Val, scope: Scope, share = false) {
    p.items.forEach((item, i) => {
      if (!item.name && !item.sub) return;
      let c: Cell | undefined;
      if (item.rest) {
        if (v.v instanceof Arr) c = new Cell({ t: v.t, v: new Arr(v.v.cells.slice(i).map((x) => new Cell(x.val, x.t))) });
        else if (v.v instanceof Obj) {
          const o = new Obj();
          for (const [k, x] of v.v.fields) if (!p.items.some((other) => other.key === k)) o.fields.set(k, new Cell(x.val));
          c = new Cell({ t: { k: "class" }, v: o });
        }
        if (c) scope.vars.set(item.name, c);
        return;
      }
      if (p.kind === "object" && v.v instanceof Obj) c = v.v.fields.get(item.key);
      else if (v.v instanceof Arr) c = v.v.cells[i];
      else if (v.v instanceof Obj) c = [...v.v.fields.values()][i];
      if ((!c || c.val?.t.k === "void") && item.def) c = new Cell(this.eval(item.def));
      if (item.sub) {
        if (!c?.val || c.val.t.k === "void" || c.val.t.k === "null") throw new Stop(`TypeError: can't take ${item.key || "an item"} apart: it's ${shown(c?.val ?? UNDEF, this.sem)}`);
        return this.unpack(item.sub, c.val, scope, share);
      }
      scope.vars.set(item.name, share && c ? c : new Cell(c?.val && copyVal(c.val, this.sem)));
    });
  }

  private block(s: Extract<Stmt, { k: "block" }>, scope = new Scope(this.frame.scope)): Signal {
    const outer = this.frame.scope;
    this.frame.scope = scope;
    try {
      return this.run(s.body);
    } finally {
      this.frame.scope = outer;
    }
  }

  private run(body: Stmt[]): Signal {
    // JavaScript functions can be called before they're written.
    if (this.sem.js) for (const s of body) if (s.k === "fn") this.frame.scope.vars.set(s.fn.name, new Cell({ t: FN, v: { decl: s.fn, env: this.frame.scope } satisfies Fn }));
    for (const s of body) {
      const signal = this.exec(s);
      if (signal) return signal;
    }
    return undefined;
  }

  private returned(v: Val | Cell, fn: FnDecl | { ret?: TypeRef }): Val | Cell {
    if (this.sem.js || !fn.ret) return v;
    if (fn.ret.ref && v instanceof Cell) return v;
    return this.convert(this.value(v), this.type(fn.ret));
  }

  private exec(s: Stmt): Signal {
    this.tick();
    switch (s.k) {
      case "block": return this.block(s);
      case "empty": case "fn": return undefined;
      case "types":
        for (const [k, c] of s.program.classes) this.program.classes.set(k, c);
        for (const [k, e] of s.program.enums) this.program.enums.set(k, e);
        return undefined;
      case "decl": return this.declare(s);
      case "expr": {
        if (s.x.k === "name" && s.x.name === "SELECTED") return this.runSelected();
        this.begin(s);
        this.run1(s.x);
        return undefined;
      }
      case "return": {
        this.begin(s);
        if (!s.x) {
          this.note("returns");
          return { k: "return", v: UNDEF };
        }
        const raw = this.frame.ret?.ref ? this.place(s.x) : this.eval(s.x);
        const v = this.returned(raw, this.frame);
        this.note(`returns ${this.worked(s.x, this.value(v))}`);
        return { k: "return", v };
      }
      case "if": {
        this.begin(s);
        const outer = this.frame.scope;
        this.frame.scope = new Scope(outer);
        try {
          if (s.init?.k === "decl") this.declare(s.init, false);
          const c = this.eval(s.c);
          this.note(this.condition(s.c, c));
          const branch = this.truthy(c) ? s.a : s.b;
          return branch && this.exec(branch);
        } finally {
          this.frame.scope = outer;
        }
      }
      case "for": case "while": case "do": case "each": return this.loop(s);
      case "label": return s.body.k === "for" || s.body.k === "while" || s.body.k === "do" || s.body.k === "each" ? this.loop(s.body, s.name) : this.exec(s.body);
      case "jump": {
        this.begin(s);
        this.note(s.to);
        return { k: s.to, label: s.label };
      }
      case "switch": return this.switchOn(s);
      case "throw": {
        this.begin(s);
        const v = s.x ? this.eval(s.x) : this.caught;
        if (!v) throw new Stop("rethrows with no exception");
        this.note(`throws ${this.describeThrown(v)}`);
        throw new Thrown(v);
      }
      case "try": return this.tryCatch(s);
    }
  }

  private caught: Val | undefined;

  /** An expression used as a statement, with a note on what it did. */
  private run1(x: Expr) {
    if (!this.frame.step) return void this.read(this.place(x));
    if (x.k === "assign") {
      const c = this.assign(x);
      const v = c.val;
      if (!v || v.t.k === "void") return this.note(this.explain(x));
      const r = x.op === "=" ? this.worked(x.r, v) : `${this.explain(x.r)} → ${this.say(v)}`;
      return this.note(`${this.leftText(x.l)} ${x.op} ${r}`);
    }
    if (x.k === "post" || (x.k === "un" && (x.op === "++" || x.op === "--"))) {
      const c = this.bump(x.x, x.op);
      return this.note(`${this.leftText(x.x)} = ${this.say(c.val)}`);
    }
    const v = this.value(this.place(x));
    this.note(v.t.k === "void" || v.t.k === "stream" ? this.explain(x) : this.worked(x, v));
  }

  /** What's assigned to, with its indexes worked out: `arr[2]` for `arr[j + 1]`. */
  private leftText(e: Expr): string {
    if (e.k === "index") return `${this.leftText(e.x)}[${this.frame.seen.get(e.i) ?? this.indexText(e.i)}]`;
    if (e.k === "member") return `${this.leftText(e.x)}${e.arrow ? "->" : "."}${e.name}`;
    return e.src.text.slice(e.s, e.e).replace(/\s+/g, " ");
  }

  private indexText(e: Expr): string {
    const text = this.explain(e);
    // Only sums and differences of what was read: never runs the code again.
    const m = /^\(?(-?\d+)\)? ?([-+]) ?(\d+)$/.exec(text);
    return m ? String(m[2] === "+" ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3])) : text;
  }

  private condition(e: Expr, v: Val): string {
    return this.worked(e, this.bool(this.truthy(v)));
  }

  private declare(s: Extract<Stmt, { k: "decl" }>, own = true): Signal {
    if (own && s.items.some((i) => i.init || i.args)) this.begin(s);
    for (const d of s.items) {
      const { scope } = this.frame;
      if (d.pattern) {
        this.unpack(d.pattern, this.eval(d.init!), scope, !!d.type?.ref);
        this.note(this.explain(d.init!));
        continue;
      }
      if (s.isStatic) {
        // A static local keeps its value between calls.
        let c = this.statics.get(d);
        if (!c) {
          this.statics.set(d, (c = new Cell(undefined, this.type(d.type))));
          c.val = this.initial(c.t!, d.init, d.args) ?? this.zero(c.t!);
        }
        scope.vars.set(d.name, c);
        continue;
      }
      if (d.type?.ref && (d.init || d.args)) {
        // A reference is another name for the same variable.
        const c = this.place(d.init ?? d.args![0]);
        scope.vars.set(d.name, c);
        const value = this.say(c.val);
        this.note(`${d.name} refers to ${this.leftText(d.init ?? d.args![0])}${value.length > 80 ? "" : ` (${value})`}`); // a big one is in the variables
        continue;
      }
      const t = this.sem.js ? ANY : this.type(d.type);
      let val = this.initial(t, d.init, d.args);
      if (!val && !this.sem.js && (!this.sem.garbage || !this.plainData(t))) val = this.sem.copies || t.k === "class" && t.cls?.kind === "struct" ? this.zero(t) : undefined;
      if (!val && t.k === "arr" && t.len !== undefined) val = { t, v: new Arr(Array.from({ length: t.len }, () => new Cell(undefined, t.elem))) };
      if (!val && this.sem.js) val = UNDEF;
      // auto and var take the value's type for good.
      scope.vars.set(d.name, new Cell(val, t.k === "any" ? (this.sem.js ? undefined : val?.t) : t.k === "arr" && val ? val.t : t));
      if (val && d.init) this.note(`${d.name} = ${this.worked(d.init, val)}`);
      else if (val && d.args) this.note(`${d.name} = ${this.say(val)}`);
    }
    return undefined;
  }

  private loop(s: Extract<Stmt, { k: "for" | "while" | "do" | "each" }>, label?: string): Signal {
    const outer = this.frame.scope;
    this.frame.scope = new Scope(outer);
    /** Undefined: next round. */
    const body = (): { out: Signal } | undefined => {
      const signal = this.exec(s.body);
      if (!signal) return undefined;
      const mine = signal.k !== "return" && (!signal.label || signal.label === label);
      if (signal.k === "return" || !mine) return { out: signal };
      return signal.k === "break" ? { out: undefined } : undefined;
    };
    const test = (c: Expr) => {
      const v = this.eval(c);
      this.note(this.condition(c, v));
      return this.truthy(v);
    };
    try {
      if (s.k === "each") return this.each(s, body);
      if (s.k === "for") {
        this.begin(s, s.line, true);
        if (s.init?.k === "decl") this.declare(s.init, false);
        else if (s.init?.k === "expr") this.run1(s.init.x);
        for (;;) {
          if (s.c && !test(s.c)) return undefined;
          const r = body();
          if (r) return r.out;
          // JavaScript's let, and nothing else, gives each round its own variable: closures keep it.
          if (this.sem.js) {
            const round = this.frame.scope;
            this.frame.scope = new Scope(outer);
            for (const [k, c] of round.vars) this.frame.scope.vars.set(k, new Cell(c.val, c.t));
          }
          this.begin(s, s.line, true);
          if (s.inc) for (const x of s.inc.k === "seq" ? s.inc.items : [s.inc]) this.run1(x);
        }
      }
      if (s.k === "while") {
        for (;;) {
          this.begin(s, s.line, true);
          if (!test(s.c)) return undefined;
          const r = body();
          if (r) return r.out;
        }
      }
      for (;;) {
        const r = body();
        if (r) return r.out;
        this.begin(s.c, s.c.line, true);
        if (!test(s.c)) return undefined;
      }
    } finally {
      this.frame.scope = outer;
    }
  }

  private each(s: Extract<Stmt, { k: "each" }>, body: () => { out: Signal } | undefined): Signal {
    this.begin(s, s.line, true);
    const over = this.place(s.x);
    let v = this.read(over);
    if (v.t.k === "ptr" && v.v) v = this.deref(v);
    const cells = this.iterate(v, s.keys);
    const outer = this.frame.scope;
    for (let i = 0; i < cells.length; i++) {
      // A variable of its own each round: closures made in the loop keep theirs.
      const scope = (this.frame.scope = new Scope(outer));
      if (i) this.begin(s, s.line, true);
      const c = cells[i];
      if (s.item.pattern) this.unpack(s.item.pattern, this.read(c), scope, !!s.item.type?.ref);
      else {
        const t = this.sem.js ? ANY : this.type(s.item.type);
        scope.vars.set(s.item.name, s.item.type?.ref ? c : new Cell(this.convert(this.read(c), t), t.k === "any" ? undefined : t));
      }
      this.note(`${s.item.name || "item"} = ${this.say(c.val)}${this.sem.js ? "" : ` (${i + 1} of ${cells.length})`}`);
      const r = body();
      if (r) return r.out;
    }
    return undefined;
  }

  /** What a for-each goes through. */
  iterate(v: Val, keys = false): Cell[] {
    if (keys) return (v.v instanceof Obj ? [...v.v.fields.keys()] : v.v instanceof Arr ? v.v.cells.map((_, i) => String(i)) : []).map((k) => new Cell(this.str(k)));
    if (v.v instanceof Arr) return v.v.cells;
    if (v.t.k === "str") return [...v.v].map((c: string) => new Cell(this.sem.js || this.sem.name === "Python" ? this.str(c) : { t: basicType("char", this.src.family, 64)!, v: c.codePointAt(0)! }));
    if (v.v instanceof Dict) return [...v.v.entries.values()].map((e) => (v.t.k === "set" ? new Cell(e.key) : new Cell(this.pair(e.key, e.cell))));
    if (v.v instanceof Obj) {
      const [b, e] = ["begin", "end"].map((n) => this.methods((v.v as Obj).cls, n)[0]);
      if (b && e) {
        const [p, q] = [b, e].map((m) => this.value(this.call(m, [], new Cell(v))).v as Ptr);
        return p.cells.slice(p.i, q.i);
      }
    }
    if (v.t.k === "null") throw new Stop(this.nullError());
    throw new Unsupported(`can't loop over ${typeName(v.t, this.sem) || v.t.k}`);
  }

  pair(a: Val, b: Cell): Val {
    if (this.sem.js) return { t: { k: "arr", elem: ANY }, v: new Arr([new Cell(a), b]) };
    const o = new Obj();
    const names = this.sem.name === "C#" ? ["Key", "Value"] : this.sem.name === "Java" ? ["key", "value"] : ["first", "second"];
    o.fields.set(names[0], new Cell(a));
    o.fields.set(names[1], b);
    return { t: { k: "class" }, v: o };
  }

  private switchOn(s: Extract<Stmt, { k: "switch" }>): Signal {
    this.begin(s);
    const v = this.eval(s.x);
    this.note(this.worked(s.x, v));
    const outer = this.frame.scope;
    this.frame.scope = new Scope(outer);
    try {
      let at = s.cases.findIndex((c) => c.test && this.truthy(this.binop(this.sem.js ? "===" : "==", v, this.caseValue(c.test))));
      if (at < 0) at = s.cases.findIndex((c) => !c.test);
      for (let i = at; i >= 0 && i < s.cases.length; i++) {
        const signal = this.run(s.cases[i].body);
        if (signal?.k === "break" && !signal.label) return undefined;
        if (signal) return signal;
      }
      return undefined;
    } finally {
      this.frame.scope = outer;
    }
  }

  /** Java's `case RED:` names the enum's value without the enum. */
  private caseValue(e: Expr): Val {
    return this.eval(e);
  }

  private tryCatch(s: Extract<Stmt, { k: "try" }>): Signal {
    const { frame } = this;
    const { scope } = frame;
    const guarded = (): Signal => {
      try {
        return this.exec(s.body);
      } catch (e) {
        // Where errors are exceptions (not C++'s undefined behaviour), the code can catch them.
        if (e instanceof Stop && !this.sem.garbage && !/^stopped|^stack overflow/.test(e.message)) {
          const name = /\w*(?:Exception|Error)\b/.exec(e.message)?.[0] ?? (this.sem.js ? "Error" : "Exception");
          e = new Thrown(this.error(name, this.str(e.message.replace(`${name}: `, ""))));
        }
        if (!(e instanceof Thrown)) throw e;
        this.frame = frame;
        frame.scope = scope;
        const cls = e.val.v instanceof Obj ? e.val.v.cls : undefined;
        const fits = (t: TypeRef | undefined) =>
          !t || ["Exception", "Throwable", "exception"].includes(t.name) || (cls ? this.inherits(cls, t.name) || (t.name === "runtime_error" && /_error$/.test(cls.name)) : typeName(this.type(t), this.sem) === typeName(e.val.t, this.sem));
        const c = s.catches.find((x) => fits(x.type));
        if (!c) throw e;
        const inner = new Scope(scope);
        if (c.name) inner.vars.set(c.name, new Cell(e.val));
        frame.scope = inner;
        const before = this.caught;
        this.caught = e.val;
        try {
          return this.exec(c.body);
        } finally {
          this.caught = before;
          frame.scope = scope;
        }
      }
    };
    if (!s.fin) return guarded();
    let signal: Signal;
    try {
      signal = guarded();
    } catch (e) {
      const over = e instanceof Thrown ? this.exec(s.fin) : undefined;
      if (over) return over;
      throw e;
    }
    return this.exec(s.fin) ?? signal;
  }

  /** `SELECTED;` in the setup: the selected statements, in its scope. */
  private runSelected(): Signal {
    if (!this.selectedToks) throw new Unsupported("SELECTED: the code is whole functions; call them instead", ["SELECTED"]);
    this.selected ??= new Parser(this.selectedToks, this.sem.js, this.typeNames).stmts(this.selectedToks.length - 1);
    this.frame.stack = ["(selection)"];
    const signal = this.run(this.selected);
    this.frame.step = undefined;
    this.frame.stack = [];
    return signal?.k === "return" ? signal : undefined;
  }
}

/** One character of a string: setting it changes the string. */
class CharCell extends Cell {
  constructor(
    private readonly owner: Cell,
    private readonly i: number,
    val: Val,
  ) {
    super(undefined, val.t);
    Object.defineProperty(this, "val", {
      get: () => {
        const s = this.owner.val?.v as string;
        return { t: val.t, v: s.codePointAt(this.i) ?? 0 };
      },
      set: (v: Val) => {
        if (!v || !this.owner) return;
        const s = this.owner.val!.v as string;
        this.owner.val = { t: STR, v: s.slice(0, this.i) + String.fromCodePoint(Number(v.v)) + s.slice(this.i + 1) };
      },
    });
  }
}

export { SimSyntaxError };
