/** Reads C-family tokens into declarations, and (when a function is first called) its body. No VS Code imports. */
import type { ClassDecl, Declarator, EnumDecl, Expr, FnDecl, Param, Pattern, Pos, Program, Stmt, TypeRef } from "./ast.js";
import { SimSyntaxError, tokenize, unescape, type Token } from "./lexer.js";

const words = (s: string) => new Set(s.split(" "));
/** Type names made of several words ("unsigned long long"). */
const WORDS = words("unsigned signed long short int char double float bool void wchar_t");
export const BUILTIN_TYPES = words(
  "int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t size_t ssize_t ptrdiff_t intptr_t uintptr_t char8_t char16_t char32_t " +
    "byte sbyte ushort uint ulong nint nuint decimal string boolean object dynamic var auto " +
    "i8 i16 i32 i64 u8 u16 u32 u64 isize usize f32 f64 pyint half real String Integer Long Float Double Boolean Short Byte Character number bigint",
);
const QUALS = words(
  "const constexpr consteval constinit static inline extern mutable volatile register typename final readonly public private protected internal " +
    "virtual override abstract sealed partial unsafe friend explicit synchronized transient native async export default declare thread_local " +
    "uniform varying highp mediump lowp groupshared required __forceinline __inline FORCEINLINE",
);
/** What a shader's inputs and outputs are declared with. */
const IO = words("in out inout flat smooth noperspective centroid attribute buffer patch invariant");
const ASSIGN = words("= += -= *= /= %= &= |= ^= <<= >>= >>>= &&= ||= ??= **=");
const PREC: Record<string, number> = {
  "??": 1, "||": 2, "&&": 3, "|": 4, "^": 5, "&": 6, "==": 7, "!=": 7, "===": 7, "!==": 7, "<": 8, ">": 8, "<=": 8, ">=": 8,
  "<<": 9, ">>": 9, ">>>": 9, "+": 10, "-": 10, "*": 11, "/": 11, "%": 11, "**": 12,
};
/** Words that never start a type or name a variable. */
const RESERVED = words("return if else for while do switch case break continue throw try catch new delete goto using namespace foreach in of instanceof is as typeof sizeof this operator");

type Fields = ClassDecl["fields"];

export class Parser {
  p = 0;
  constructor(
    readonly toks: Token[],
    /** JavaScript or TypeScript: types come after names, and are ignored. */
    readonly js: boolean,
    /** Names declared as types anywhere: what makes `(x) - 1` a cast or a subtraction. */
    readonly types: Set<string>,
  ) {}

  /** The first definition of a name stays: the setup's, then the studied file's. */
  private define<T>(map: Map<string, T>, name: string, v: T) {
    if (!map.has(name)) map.set(name, v);
  }

  // ---- Token helpers ----

  get t() {
    return this.toks[this.p];
  }
  private get ended(): boolean {
    return this.t.k === "eof";
  }
  peek(n = 1) {
    return this.toks[Math.min(this.p + n, this.toks.length - 1)];
  }
  is(v: string, n = 0) {
    const t = this.peek(n);
    return t.v === v && (t.k === "op" || t.k === "id");
  }
  eat(v: string) {
    if (!this.is(v)) return false;
    this.p++;
    return true;
  }
  fail(message: string): never {
    throw new SimSyntaxError(message, this.t.line, this.t.src.path);
  }
  private get found() {
    return `found "${this.t.v || "the end"}"`;
  }
  need(v: string) {
    if (!this.eat(v)) this.fail(`expected "${v}", ${this.found}`);
  }
  id() {
    if (this.t.k !== "id") this.fail(`expected a name, ${this.found}`);
    return this.toks[this.p++].v;
  }
  pos(from: Token): Pos {
    return { s: from.s, e: this.toks[Math.max(0, this.p - 1)].e, line: from.line, src: from.src };
  }
  /** Tries to read something; goes back to where it was if that fails. */
  attempt<T>(f: () => T | undefined): T | undefined {
    const p = this.p;
    try {
      const r = f();
      if (r !== undefined) return r;
    } catch (e) {
      if (!(e instanceof SimSyntaxError)) throw e;
    }
    this.p = p;
    return undefined;
  }
  /** Skips a balanced (…), […] or {…}; returns the token range inside. */
  balanced(): { from: number; to: number } {
    const from = this.p + 1;
    let depth = 0;
    for (; this.t.k !== "eof"; this.p++) {
      if (this.t.k !== "op") continue;
      if ("([{".includes(this.t.v)) depth++;
      else if (")]}".includes(this.t.v) && --depth === 0) return { from, to: this.p++ };
    }
    return this.fail("unbalanced brackets");
  }

  // ---- Types ----

  quals(): Set<string> {
    const seen = new Set<string>();
    for (;;) {
      if (this.t.k === "id" && QUALS.has(this.t.v) && !(this.js && this.is("const"))) seen.add(this.toks[this.p++].v);
      else if (this.is("[") && this.is("[", 1)) this.balanced();
      else if (["alignas", "__declspec", "__attribute__", "layout"].some((w) => this.is(w)) && (this.is("(", 1))) {
        this.p++;
        this.balanced();
      } else return seen;
    }
  }

  /** `<int, 3>` after a name, or undefined when `<` is a comparison. */
  targs(): (TypeRef | Expr)[] | undefined {
    if (!this.is("<")) return undefined;
    return this.attempt(() => {
      this.p++;
      const args: (TypeRef | Expr)[] = [];
      while (!this.is(">")) {
        const type = this.attempt(() => {
          const t = this.type();
          return this.is(",") || this.is(">") ? t : undefined;
        });
        args.push(type ?? this.binary(9));
        if (!this.eat(",") && !this.is(">")) return undefined;
      }
      this.p++;
      return args;
    });
  }

  type(): TypeRef {
    const q = this.quals();
    for (const w of ["struct", "class", "enum", "union"]) if (this.is(w) && this.peek().k === "id") this.p++;
    let name: string;
    let args: (TypeRef | Expr)[] = [];
    if (this.t.k === "id" && WORDS.has(this.t.v)) {
      const parts: string[] = [];
      while (this.t.k === "id" && (WORDS.has(this.t.v) || this.t.v === "const")) parts.push(this.toks[this.p++].v);
      name = parts.filter((w) => w !== "const").join(" ");
    } else {
      this.eat("::");
      if (this.t.k !== "id" || RESERVED.has(this.t.v)) this.fail(`expected a type, ${this.found}`);
      name = this.id();
      args = this.targs() ?? [];
      while ((this.is("::") || (this.is(".") && !this.js)) && this.peek().k === "id" && !this.is("operator", 1)) {
        this.p++;
        name = this.id();
        args = this.targs() ?? [];
      }
    }
    if (name === "decltype" && this.is("(")) {
      this.balanced();
      name = "auto";
    }
    const type: TypeRef = { name, args, ptr: 0, ref: false, dims: [], isConst: q.has("const") || q.has("constexpr") };
    for (;;) {
      if (this.eat("*")) type.ptr++;
      else if (!this.js && this.eat("**")) type.ptr += 2;
      else if (this.eat("&") || this.eat("&&")) type.ref = true;
      else if (this.eat("const") || this.eat("restrict") || this.eat("__restrict")) continue;
      else if (this.is("?") && !this.js && (this.peek().k === "id" || [")", ">", "["].some((v) => this.is(v, 1)))) this.p++;
      else if (this.is("[") && this.is("]", 1)) {
        this.p += 2;
        type.dims.push(undefined);
      } else if (this.is("[") && this.is(",", 1)) this.fail("[,] arrays aren't simulated");
      else return type;
    }
  }

  /** A TypeScript type: only simple names and arrays matter, the rest is skipped. */
  jsType(): TypeRef | undefined {
    const from = this.p;
    const joins = (v: string) => ["|", "&", ":"].includes(v);
    let depth = 0;
    for (; this.t.k !== "eof"; this.p++) {
      const { v, k, nl } = this.t;
      const before = this.p > from ? this.toks[this.p - 1].v : ":";
      const opens = k === "op" && "([{<".includes(v);
      if (opens && !(v === "{" && depth === 0 && !joins(before))) depth++;
      else if (k === "op" && ")]}>".includes(v) && depth > 0) depth--;
      else if (depth > 0) continue;
      else if (["=", ",", ")", ";", "{", "}", "]", ">"].includes(v) || (v === "=>" && before !== ")")) break;
      else if (nl && this.p > from && !joins(v) && !joins(before)) break;
    }
    const text = this.toks.slice(from, this.p).map((t) => t.v);
    if (!text[0] || !/^[\w$]+$/.test(text[0])) return undefined;
    return { name: text[0], args: [], ptr: 0, ref: false, dims: text.slice(-2).join("") === "[]" ? [undefined] : [] };
  }

  // ---- Top level ----

  program(into: Program) {
    while (this.t.k !== "eof") {
      const from = this.p;
      const names: string[] = [];
      try {
        this.top(into, names);
      } catch (e) {
        if (!(e instanceof SimSyntaxError)) throw e;
        // Skip this declaration: up to its ";" or the end of its "{…}".
        this.p = from;
        this.skipDecl();
        const ids = this.toks.slice(from, this.p).filter((t) => t.k === "id" && !QUALS.has(t.v) && !WORDS.has(t.v)).map((t) => t.v);
        into.skipped.push({ names: [...new Set(ids.slice(0, 12))], error: e.message, line: e.line, path: e.path });
      }
      if (this.p === from) this.p++;
      if (names.length) {
        const end = this.toks[this.p - 1];
        into.decls.push({ from, to: this.p, names, toks: this.toks, start: this.toks[from].line, end: end.line });
      }
    }
  }

  private skipDecl() {
    while (this.t.k !== "eof") {
      if (this.eat(";") || this.eat("}")) return;
      if (this.is("{")) {
        try {
          this.balanced();
        } catch {
          this.p = this.toks.length - 1;
        }
        this.eat(";");
        return;
      }
      this.p++;
    }
  }

  private skipTo(v: string) {
    while (this.t.k !== "eof" && !this.eat(v)) this.is("{") ? this.balanced() : this.p++;
  }

  /**
   * A shader's declarations: `layout(…) flat in vec3 uv;` continues as a plain variable; `uniform Block { … };` is
   * read here (its members are variables of their own). Returns whether the declaration is done.
   */
  private shaderIo(into: Program, names: string[]): boolean {
    if (this.is("precision") && this.peek().k === "id") return this.skipTo(";"), true;
    const from = this.p;
    let io = false;
    for (;;) {
      const q = this.quals();
      if (q.has("uniform")) io = true;
      if (IO.has(this.t.v) && this.t.k === "id" && (this.peek().k === "id" || this.is(";", 1))) io = !!++this.p;
      else if (!q.size) break;
    }
    if (!io) return (this.p = from), false;
    if (this.eat(";")) return true; // layout(local_size_x = 8) in;
    if (this.t.k !== "id" || !this.is("{", 1)) return false;
    const block = this.id();
    const body = this.classBody(block, "struct", []);
    names.push(block);
    if (this.t.k === "id") {
      this.define(into.classes, block, body);
      const name = this.id();
      const dims: undefined[] = [];
      while (this.is("[")) this.balanced(), dims.push(undefined);
      this.define(into.globals, name, { type: { name: block, args: [], ptr: 0, ref: false, dims }, pos: body.fields[0]?.pos });
      names.push(name);
    } else
      for (const f of body.fields) {
        this.define(into.globals, f.name, f);
        names.push(f.name);
      }
    this.eat(";");
    return true;
  }

  private top(into: Program, names: string[]) {
    if (!this.js && this.shaderIo(into, names)) return;
    if (this.eat(";") || this.eat("}")) return;
    if (this.is("namespace") || (this.is("inline") && this.is("namespace", 1))) {
      // Namespaces are flattened: names are looked up by their last part.
      while (!this.is("{") && !this.is(";") && this.t.k !== "eof") this.p++;
      this.p++;
      return;
    }
    if (this.is("extern") && this.peek().k === "str") {
      this.p += 2;
      this.eat("{");
      return;
    }
    if (this.is("import") || this.is("package") || (this.is("export") && (this.is("{", 1) || this.is("*", 1)))) {
      this.eat("export");
      if (this.is("{")) this.balanced();
      while (this.t.k !== "eof" && !this.eat(";") && !this.t.nl) this.is("{") ? this.balanced() : this.p++;
      return;
    }
    if (this.is("using") && (this.is("namespace", 1) || !this.is("=", 2))) return this.skipTo(";");
    let tparams: string[] = [];
    while (this.eat("template")) tparams = [...tparams, ...this.templateParams()];
    if (this.eat("using")) {
      const name = this.id();
      this.need("=");
      this.define(into.aliases, name, this.type());
      names.push(name);
      this.eat(";");
      return;
    }
    if (this.eat("typedef")) return this.typedef(into, names);
    if (this.js) return this.jsTop(into, names);

    const from = this.p;
    const q = this.quals();
    if (this.eat("enum")) {
      if (this.is("class") || this.is("struct")) this.p++;
      const name = this.t.k === "id" ? this.id() : `enum@${this.t.line}`;
      if (this.eat(";")) return;
      this.addEnum(into, names, name);
      return;
    }
    if (["class", "struct", "interface", "union", "record"].some((w) => this.is(w)) && this.peek().k === "id") {
      const kind = this.is("record") ? "class" : (this.t.v as ClassDecl["kind"]);
      this.p++;
      if (this.is("struct") || this.is("class")) this.p++; // record struct
      this.quals();
      // An export macro before the name: class ENGINE_API Car {…}
      if (this.peek().k === "id" && !["final", "extends", "implements", "sealed"].some((w) => this.is(w, 1))) {
        const after = this.peek(2).v;
        if (["{", ":", "final"].includes(after)) this.p++;
      }
      const name = this.id();
      if (this.eat(";")) return;
      if (["{", ":", "final", "<", "extends", "implements", "("].some((v) => this.is(v))) {
        this.define(into.classes, name, this.classBody(name, kind, tparams));
        names.push(name);
        this.eat(";");
        return;
      }
    }
    this.p = from; // also: struct Car car = …
    const m = this.member(undefined, tparams);
    if (m.fn) {
      into.fns.set(m.fn.name, [...(into.fns.get(m.fn.name) ?? []), m.fn]);
      names.push(m.fn.name);
      if (m.fn.cls) names.push(m.fn.cls);
      return;
    }
    if (q.has("extern")) return;
    for (const f of m.fields ?? []) {
      this.define(into.globals, f.name, f);
      names.push(f.name);
    }
  }

  private addEnum(into: Program, names: string[], name: string) {
    const e = this.enumBody(name);
    this.define(into.enums, name, e);
    names.push(name, ...e.items.map((i) => i.name));
    this.eat(";");
  }

  private typedef(into: Program, names: string[]) {
    if (["struct", "enum", "union"].some((w) => this.is(w)) && (this.is("{", 1) || this.is("{", 2))) {
      // typedef struct {…} Name;
      const isEnum = this.is("enum");
      const at = (this.p += this.is("{", 1) ? 1 : 2);
      this.balanced();
      const name = this.id();
      const end = this.p;
      this.p = at;
      if (isEnum) this.addEnum(into, names, name);
      else {
        this.define(into.classes, name, this.classBody(name, "struct", []));
        names.push(name);
      }
      this.p = end;
    } else {
      const [name, type] = this.typedefName();
      this.define(into.aliases, name, type);
      names.push(name);
    }
    this.eat(";");
  }

  /** From after `typedef`: `int name`, `int name[3]` or a function pointer, `int (*name)(int)`. */
  private typedefName(): [string, TypeRef] {
    const type = this.type();
    if (!this.is("(")) {
      const name = this.id();
      while (this.eat("[")) {
        type.dims.push(this.is("]") ? undefined : this.assign());
        this.need("]");
      }
      return [name, type];
    }
    this.p++;
    while (this.eat("*") || this.is("::", 1) || this.is("::")) if (this.is("::", 1)) this.p += 2;
    const name = this.id();
    this.need(")");
    if (this.is("(")) this.balanced();
    return [name, { name: "function", args: [], ptr: 0, ref: false, dims: [] }];
  }

  private templateParams(): string[] {
    const out: string[] = [];
    this.need("<");
    for (let depth = 1; depth > 0 && this.t.k !== "eof"; this.p++) {
      if (this.is("<")) depth++;
      else if (this.is(">")) depth--;
      else if (depth === 1 && this.t.k === "id" && [",", ">", "="].some((v) => this.is(v, 1))) out.push(this.t.v);
    }
    return out;
  }

  private enumBody(name: string): EnumDecl {
    while (!this.is("{")) {
      if (this.t.k === "eof" || this.is(";")) this.fail("expected the enum's values");
      this.p++;
    }
    const items: EnumDecl["items"] = [];
    this.need("{");
    while (!this.is("}") && !this.is(";")) {
      const item = this.t.k === "str" ? this.toks[this.p++].v : this.id();
      if (this.is("(")) this.balanced();
      items.push({ name: item, v: this.eat("=") ? this.assign() : undefined });
      if (!this.eat(",")) break;
    }
    if (this.eat(";")) while (!this.is("}") && this.t.k !== "eof") this.is("{") ? this.balanced() : this.p++; // a Java enum's members
    this.need("}");
    return { name, items };
  }

  /** From after the class's name (template parameters, bases) through its closing brace. */
  private classBody(name: string, kind: ClassDecl["kind"], tparams: string[]): ClassDecl {
    const start = this.t;
    const cls: ClassDecl = { name, kind, tparams: [...tparams], bases: [], fields: [], methods: [], src: start.src };
    if (this.is("<")) cls.tparams.push(...this.templateParams());
    if (this.is("(")) {
      // A C# record or primary constructor: its parameters are fields, set by the constructor.
      const params = this.params();
      const pos = this.pos(start);
      cls.fields = params.map((p) => ({ name: p.name, type: p.type, pos }));
      const inits = params.map((p) => ({ name: p.name, args: [{ k: "name" as const, name: p.name, ...pos }] }));
      cls.methods.push({ name: "constructor", params, tparams: [], inits, src: start.src, line: start.line, toks: this.toks });
      if (this.eat(";")) return cls;
    }
    while (!this.is("{")) {
      if (this.t.k === "eof" || this.is(";")) this.fail("expected the class's body");
      if (this.t.k === "id" && !QUALS.has(this.t.v) && !["extends", "implements", "where", "class", "struct", "new"].includes(this.t.v)) {
        let base = this.id();
        while (this.eat("::") || this.eat(".")) base = this.id();
        cls.bases.push(base);
        if (this.is("<")) this.targs();
      } else this.p++;
    }
    this.need("{");
    while (!this.is("}")) {
      if (this.t.k === "eof") this.fail(`"${name}" isn't closed`);
      const from = this.p;
      const had = cls.methods.length;
      try {
        this.classMember(cls);
        const [first, last] = [this.toks[from].line, this.toks[this.p - 1].line];
        if (cls.methods.length === had + 1 && this.toks[from - 1].line < first && this.t.line > last) cls.methods[had].lines = { from: first, to: last };
      } catch (e) {
        if (!(e instanceof SimSyntaxError)) throw e;
        // A member the simulator can't read is skipped: it only matters if something uses it.
        this.p = from;
        while (!this.ended && !["{", "}", ";"].some((v) => this.is(v))) this.p++;
        if (this.is("{")) this.balanced();
        this.eat(";");
        if (this.p === from) this.p++;
      }
    }
    this.p++;
    return cls;
  }

  private classMember(cls: ClassDecl) {
    if (this.eat(";")) return;
    if (["public", "private", "protected"].some((w) => this.is(w)) && this.is(":", 1)) return void (this.p += 2);
    while (this.is("@") || (this.is("[") && !this.js)) this.is("[") ? this.balanced() : this.p++;
    if (this.is("typedef") && !this.js && !this.is("struct", 1) && !this.is("enum", 1) && !this.is("union", 1)) {
      this.p++;
      const [name, type] = this.typedefName();
      (cls.aliases ??= new Map()).set(name, type);
      return void this.eat(";");
    }
    if (this.is("using") && this.is("=", 2)) {
      this.p++;
      const name = this.id();
      this.p++;
      (cls.aliases ??= new Map()).set(name, this.type());
      return this.skipTo(";");
    }
    if (["using", "typedef", "friend", "static_assert"].some((w) => this.is(w))) return this.skipTo(";");
    let tparams: string[] = [];
    if (this.eat("template")) tparams = this.templateParams();
    if (this.js) return this.jsMember(cls);
    if (this.is("~")) this.fail("a destructor");
    const m = this.member(cls.name, tparams);
    if (m.fn) cls.methods.push(m.fn);
    else cls.fields.push(...(m.fields ?? []));
  }

  /** A function, constructor, operator, or variables: at the top level or (with `cls`) in a class. */
  private member(cls: string | undefined, tparams: string[]): { fn?: FnDecl; fields?: Fields } {
    const start = this.t;
    const q = this.quals();
    if (this.is("<")) {
      tparams = [...tparams, ...this.templateParams()]; // Java: <T> T first(…)
      this.quals();
    }
    const isStatic = q.has("static");
    const blank = (name: string, ret?: TypeRef): FnDecl => ({ name, params: [], ret, tparams, isStatic, virt: q.has("virtual") || q.has("override") || q.has("abstract"), src: start.src, line: start.line, toks: this.toks });
    const fn = (name: string, ret?: TypeRef, owner?: string): { fn: FnDecl } => {
      const decl: FnDecl = { ...blank(name, ret), cls: owner, params: this.params() };
      this.fnRest(decl);
      return { fn: decl };
    };
    // Constructors: Car(…) in class Car, or Car::Car(…).
    if (cls && this.is(cls) && this.is("(", 1)) {
      this.p++;
      return fn("constructor");
    }
    const outside = this.attempt(() => {
      const c = this.id();
      this.targs();
      return this.eat("::") && this.t.k === "id" && this.id() === c && this.is("(") ? c : undefined;
    });
    if (outside) return fn("constructor", undefined, outside);
    if (this.eat("operator")) return fn("operator()cast", this.type()); // operator float()

    const type = this.type();
    this.quals();
    let owner: string | undefined;
    let name = "";
    if (this.is("this") && this.is("[", 1)) {
      this.p++;
      name = "operator[]";
    } else if (!this.is("operator")) {
      name = this.id();
      if (this.is("<")) this.targs();
      while (this.eat("::")) {
        owner = name;
        if (this.is("operator")) break;
        if (this.is("~")) this.fail("a destructor");
        name = this.id();
        if (this.is("<")) this.targs();
      }
    }
    if (this.eat("operator")) name = this.operatorName();
    if (this.is("<")) tparams = [...tparams, ...this.templateParams()]; // C#: T Max<T>(…)
    if (name === "operator[]" && this.is("[")) {
      // C# indexer: public T this[int i] { get {…} }
      const decl = { ...blank(name, type), params: this.params("[", "]") };
      this.property(decl);
      return { fn: decl };
    }
    if (this.is("(") && (cls || owner || !this.holdsValues())) return fn(name, type, owner);
    // C# properties: `float Speed { get; set; }` is a field; with a body it's computed.
    if (this.is("=>") || (this.is("{") && ["get", "set", "private", "protected", "internal", "init"].some((w) => this.is(w, 1)))) {
      const decl: FnDecl = { ...blank(name, type), getter: true };
      if (this.property(decl)) return { fn: decl };
      const init = this.eat("=") ? this.expr() : undefined;
      this.eat(";");
      return { fields: [{ name, type, init, isStatic, pos: this.pos(start) }] };
    }
    const fields: Fields = [];
    for (;;) {
      const d = this.declarator(name, type, start);
      fields.push({ name: owner ? `${owner}::${d.name}` : d.name, type: d.type, init: d.init, args: d.args, isStatic, pos: this.pos(start) });
      if (!this.eat(",")) break;
      name = this.nextName();
    }
    this.need(";");
    return { fields };
  }

  private operatorName(): string {
    for (const [a, b] of [["(", ")"], ["[", "]"]])
      if (this.is(a) && this.is(b, 1)) {
        this.p += 2;
        return `operator${a}${b}`;
      }
    let name = "operator";
    while (!this.is("(")) {
      if (this.t.k === "eof") this.fail("expected an operator");
      name += this.toks[this.p++].v;
    }
    return name;
  }

  /** `, *b`: the name of a following declarator. */
  private nextName() {
    while (this.eat("*") || this.eat("&"));
    return this.id();
  }

  /** At the top level, `vec3 up(0, 1, 0);` declares a variable: its parentheses hold values, not parameters. */
  private holdsValues(): boolean {
    const t = this.peek();
    return t.k === "num" || t.k === "str" || (t.k === "op" && t.v === "-");
  }

  /** `{ get {…} set {…} }` or `=> x;`: keeps how the value is computed. False when it's automatic (a plain field). */
  private property(decl: FnDecl): boolean {
    if (this.eat("=>")) {
      this.exprBody(decl);
      this.eat(";");
      return true;
    }
    this.need("{");
    let found = false;
    while (!this.is("}")) {
      this.quals();
      const which = this.id();
      if (this.is("{")) {
        const body = this.balanced();
        if (which === "get") found = !!(decl.body = body);
      } else if (this.eat("=>")) {
        if (which === "get") {
          this.exprBody(decl);
          found = true;
        } else this.expr();
        this.need(";");
      } else this.need(";");
    }
    this.p++;
    return found;
  }

  private exprBody(decl: FnDecl) {
    const from = this.p;
    this.assign();
    decl.body = { from, to: this.p, expr: true };
  }

  /** After the parameters: const, noexcept, override, -> type, : initialisers, and the body (or ";"). */
  private fnRest(decl: FnDecl) {
    for (;;) {
      if (this.is("{")) {
        decl.body = this.balanced();
        this.eat(";");
        return;
      }
      if (this.eat(";")) return;
      if (this.eat("=>")) {
        this.exprBody(decl);
        this.eat(";");
        return;
      }
      if (this.eat("=")) {
        this.p++; // = default, = 0, = delete
        this.eat(";");
        return;
      }
      if (this.t.k === "eof") this.fail("expected the function's body");
      if (this.eat("->")) decl.ret = this.type();
      else if (decl.name === "constructor" && this.eat(":")) {
        decl.inits = [];
        do {
          const { name } = this.type();
          decl.inits.push({ name, args: this.is("{") ? this.list("{", "}") : this.list("(", ")") });
        } while (this.eat(","));
      } else if (this.is("(")) this.balanced();
      else this.p++;
    }
  }

  params(open = "(", close = ")"): Param[] {
    const out: Param[] = [];
    this.need(open);
    while (!this.is(close)) {
      if (this.js) out.push(this.jsParam());
      else {
        const p = this.param();
        if (p) out.push(p);
      }
      if (!this.eat(",")) break;
    }
    this.need(close);
    return out;
  }

  private param(): Param | undefined {
    while (this.is("[")) this.balanced(); // attributes
    if (this.eat("...")) return undefined;
    this.eat("this"); // C# extension methods
    if (this.is("const") && this.is("in", 1)) this.p++;
    const byRef = this.eat("ref") || this.eat("out") || this.eat("inout");
    if (this.is("in") && this.peek().k === "id") this.p++;
    this.eat("params");
    const type = this.type();
    const rest = this.eat("...");
    if (this.is("(") && (this.is("*", 1) || this.is("&", 1))) {
      // A function pointer: float (*f)(float)
      this.p += 2;
      const name = this.id();
      this.need(")");
      this.balanced();
      return { name };
    }
    const name = this.t.k === "id" ? this.id() : "";
    while (this.eat("[")) {
      type.dims.push(this.is("]") ? undefined : this.expr());
      this.need("]");
    }
    if (this.is(":") && this.peek().k === "id") this.p += 2; // a shader semantic
    if (type.name === "void" && !type.ptr && !name) return undefined;
    return { name, type, rest, byRef, def: this.eat("=") ? (this.is("{") ? this.braces() : this.assign()) : undefined };
  }

  // ---- JavaScript and TypeScript declarations ----

  private jsTop(into: Program, names: string[]) {
    const start = this.t;
    this.quals();
    if (this.is("interface") || (this.is("type") && this.peek().k === "id")) {
      this.p += 2;
      if (this.is("<")) this.templateParams();
      if (this.eat("=")) this.jsType();
      else {
        while (!this.is("{") && this.t.k !== "eof") this.p++;
        this.balanced();
      }
      this.eat(";");
      return;
    }
    if (this.is("enum") || (this.is("const") && this.is("enum", 1))) {
      this.eat("const");
      this.p++;
      return this.addEnum(into, names, this.id());
    }
    if (this.eat("class")) {
      const name = this.id();
      this.define(into.classes, name, this.classBody(name, "class", []));
      names.push(name);
      return;
    }
    if (this.is("function")) {
      const fn = this.jsFunction();
      this.define(into.fns, fn.name, [fn]);
      names.push(fn.name);
      return;
    }
    if (this.eat("const") || this.eat("let") || this.eat("var")) {
      do {
        const d = this.declarator("", undefined, start);
        this.define(into.globals, d.name, { init: d.init, type: d.type, pos: this.pos(start) });
        names.push(d.name);
      } while (this.eat(","));
      this.eat(";");
      return;
    }
    // A method copied out of its class.
    const cls: ClassDecl = { name: "", kind: "class", tparams: [], bases: [], fields: [], methods: [], src: start.src };
    if (this.t.k === "id") {
      this.jsMember(cls);
      for (const m of cls.methods.filter((m) => m.body)) {
        this.define(into.fns, m.name, [m]);
        names.push(m.name);
      }
      if (names.length) return;
    }
    this.fail(`"${start.v}" isn't a declaration`);
  }

  jsFunction(): FnDecl {
    const start = this.t;
    this.quals();
    this.need("function");
    if (this.is("*")) this.fail("generators aren't simulated");
    return this.jsFnRest(this.t.k === "id" ? this.id() : "", start);
  }

  private jsFnRest(name: string, start: Token): FnDecl {
    if (this.is("<")) this.templateParams();
    const params = this.params();
    if (this.eat(":")) this.jsType();
    const decl: FnDecl = { name, params, tparams: [], src: start.src, line: start.line, toks: this.toks };
    if (this.is("{")) decl.body = this.balanced();
    else this.eat(";");
    return decl;
  }

  private jsParam(): Param {
    this.quals();
    const rest = this.eat("...");
    const pattern = this.is("{") || this.is("[") ? this.pattern() : undefined;
    const name = pattern ? "" : this.id();
    this.eat("?");
    const type = this.eat(":") ? this.jsType() : undefined;
    return { name, type, rest, pattern, def: this.eat("=") ? this.assign() : undefined };
  }

  private jsMember(cls: ClassDecl) {
    const start = this.t;
    const at = this.p;
    const q = this.quals();
    this.eat("#");
    const accessor = (this.is("get") || this.is("set")) && this.peek().k === "id" ? this.toks[this.p++].v : "";
    const name = this.t.k === "str" ? this.toks[this.p++].v : this.id();
    if (this.is("(") || this.is("<")) {
      const fn = this.jsFnRest(name, start);
      if (name === "constructor") {
        // constructor(private x: number): the parameter is a field too.
        fn.inits = [];
        for (let i = at; i < (fn.body?.from ?? this.p); i++) {
          const field = this.toks[i + 1]?.v;
          if (!["public", "private", "protected", "readonly"].includes(this.toks[i].v) || !fn.params.some((p) => p.name === field)) continue;
          cls.fields.push({ name: field, pos: this.pos(start) });
          fn.inits.push({ name: field, args: [{ k: "name", name: field, ...this.pos(start) }] });
        }
      }
      cls.methods.push({ ...fn, isStatic: q.has("static"), getter: accessor === "get", setter: accessor === "set" });
      return;
    }
    this.eat("?");
    this.eat("!");
    const type = this.eat(":") ? this.jsType() : undefined;
    cls.fields.push({ name, type, init: this.eat("=") ? this.assign() : undefined, isStatic: q.has("static"), pos: this.pos(start) });
    this.eat(";");
  }

  private pattern(): Pattern {
    const kind = this.is("{") ? "object" : "list";
    const close = kind === "object" ? "}" : "]";
    this.p++;
    const items: Pattern["items"] = [];
    while (!this.is(close)) {
      const rest = this.eat("...");
      const nested = () => this.is("{") || this.is("[");
      const inList = kind === "list" && nested();
      const key = this.is(",") || inList ? "" : this.id();
      const renamed = kind === "object" && this.eat(":");
      const sub = inList || (renamed && nested()) ? this.pattern() : undefined;
      const name = sub ? "" : renamed ? this.id() : key;
      items.push({ key, name, sub, rest, def: this.eat("=") ? this.assign() : undefined });
      if (!this.eat(",")) break;
    }
    this.need(close);
    return { kind, items };
  }

  // ---- Statements ----

  /** The body of a function whose declaration was read earlier. */
  static body(decl: FnDecl, js: boolean, types: Set<string>): Stmt | Expr {
    if (decl.parsed) return decl.parsed;
    const { from, to, expr } = decl.body!;
    const p = new Parser(decl.toks, js, decl.tparams.length ? new Set([...types, ...decl.tparams]) : types);
    p.p = from;
    if (expr) return (decl.parsed = p.assign());
    const start = decl.toks[from - 1];
    const end = decl.toks[to];
    return (decl.parsed = { k: "block", body: p.stmts(to), end: end.line, s: start.s, e: end.e, line: start.line, src: start.src });
  }

  /** Statements up to token `to`. */
  stmts(to: number): Stmt[] {
    const body: Stmt[] = [];
    while (this.p < to) body.push(this.stmt());
    return body;
  }

  block(): Stmt {
    const start = this.t;
    this.need("{");
    const body: Stmt[] = [];
    while (!this.is("}")) {
      if (this.t.k === "eof") this.fail('expected "}"');
      body.push(this.stmt());
    }
    const end = this.t.line;
    this.p++;
    return { k: "block", body, end, ...this.pos(start) };
  }

  /** The end of a statement. JavaScript may leave the ";" out. */
  private semi() {
    if (this.eat(";")) return;
    if (this.js && (this.t.nl || this.is("}") || this.t.k === "eof")) return;
    this.fail(`expected ";", ${this.found}`);
  }

  stmt(): Stmt {
    const start = this.t;
    const done = <T extends object>(s: T) => ({ ...s, ...this.pos(start) }) as T & Pos;
    if (this.is("{")) return this.block();
    if (this.eat(";")) return done({ k: "empty" as const });
    if (start.k === "id" && this.is(":", 1) && !["default", "case", "public"].includes(start.v)) {
      this.p += 2;
      return done({ k: "label" as const, name: start.v, body: this.stmt() });
    }
    if ((this.is("class") || this.is("struct") || this.is("enum")) && this.peek().k === "id" && (this.js || ["{", ":", "final"].includes(this.peek(2).v) || this.is("enum"))) {
      const program: Program = { fns: new Map(), classes: new Map(), enums: new Map(), globals: new Map(), aliases: new Map(), decls: [], skipped: [] };
      this.top(program, []);
      return done({ k: "types" as const, program });
    }
    const special = start.k === "id" ? this.wordStmt(start, done) : undefined;
    if (special) return special;
    const d = this.attempt(() => {
      const s = this.decl();
      if (s) this.semi();
      return s;
    });
    if (d) return { ...d, ...this.pos(start) };
    const x = this.expr();
    this.semi();
    return done({ k: "expr" as const, x });
  }

  /** Statements that start with a word of their own: if, for, return… */
  private wordStmt(start: Token, done: <T extends object>(s: T) => T & Pos): Stmt | undefined {
    const inParens = () => {
      this.need("(");
      const x = this.expr();
      this.need(")");
      return x;
    };
    switch (start.v) {
      case "if": {
        this.p++;
        this.eat("constexpr");
        this.need("(");
        const init = this.attempt(() => {
          const d = this.decl();
          return d && this.eat(";") ? d : undefined;
        });
        // `if (auto* p = find())` declares and tests.
        const declared = init ? undefined : this.attempt(() => {
          const d = this.decl();
          return d?.k === "decl" && d.items[0].init && this.is(")") ? d : undefined;
        });
        const c: Expr = declared ? { k: "name", name: declared.items[0].name, ...this.pos(start) } : this.expr();
        this.need(")");
        const a = this.stmt();
        return done({ k: "if" as const, init: init ?? declared, c, a, b: this.eat("else") ? this.stmt() : undefined });
      }
      case "for":
      case "foreach":
        return this.forStmt();
      case "while":
        this.p++;
        return done({ k: "while" as const, c: inParens(), body: this.stmt() });
      case "do": {
        this.p++;
        const body = this.stmt();
        this.need("while");
        const c = inParens();
        this.eat(";");
        return done({ k: "do" as const, c, body });
      }
      case "return": {
        this.p++;
        const none = this.is(";") || this.is("}") || (this.js && this.t.nl);
        const x = none ? undefined : this.is("{") && !this.js ? this.braces() : this.expr();
        this.semi();
        return done({ k: "return" as const, x });
      }
      case "break":
      case "continue": {
        this.p++;
        const label = this.t.k === "id" && !this.t.nl ? this.id() : undefined;
        this.semi();
        return done({ k: "jump" as const, to: start.v, label });
      }
      case "switch":
        return this.switchStmt();
      case "throw": {
        this.p++;
        const x = this.is(";") ? undefined : this.expr();
        this.semi();
        return done({ k: "throw" as const, x });
      }
      case "try":
        return this.tryStmt(start);
      case "function":
        return done({ k: "fn" as const, fn: this.jsFunction() });
      case "goto":
        return this.fail("goto isn't simulated");
    }
    if (this.js) return undefined;
    switch (start.v) {
      case "delete":
      case "using":
      case "static_assert":
      case "precision":
        this.skipTo(";");
        return done({ k: "empty" as const });
      case "unchecked":
      case "checked":
      case "unsafe":
        if (!this.is("{", 1)) return undefined;
        this.p++;
        return this.block();
    }
    return undefined;
  }

  private tryStmt(start: Token): Stmt {
    this.p++;
    const body = this.block();
    const catches: Extract<Stmt, { k: "try" }>["catches"] = [];
    while (this.eat("catch")) {
      let name: string | undefined;
      let type: TypeRef | undefined;
      if (this.eat("(")) {
        if (this.js) {
          name = this.id();
          if (this.eat(":")) this.jsType();
        } else if (!this.eat("...")) {
          type = this.type();
          while (this.eat("|")) this.type();
          if (this.t.k === "id") name = this.id();
        }
        this.need(")");
      }
      catches.push({ name, type, body: this.block() });
    }
    const fin = this.eat("finally") ? this.block() : undefined;
    return { k: "try", body, catches, fin, ...this.pos(start) };
  }

  /** A local variable declaration without its ";", or undefined when this isn't one. */
  private decl(): Stmt | undefined {
    const start = this.t;
    const items: (Declarator & Pos)[] = [];
    if (this.js) {
      if (!this.eat("let") && !this.eat("const") && !this.eat("var")) return undefined;
      do items.push(this.declarator("", undefined, this.t));
      while (this.eat(","));
      return { k: "decl", items, ...this.pos(start) };
    }
    if ((start.k !== "id" && !this.is("[") && !this.is("::")) || RESERVED.has(start.v)) return undefined;
    const isStatic = this.quals().has("static");
    const type = this.type();
    if (this.is("[") && (type.name === "auto" || type.name === "var")) {
      const pattern = this.pattern();
      this.need("=");
      return { k: "decl", items: [{ name: "", type, pattern, init: this.assign(), ...this.pos(start) }], ...this.pos(start) };
    }
    if (this.t.k !== "id" || RESERVED.has(this.t.v)) return undefined;
    let first = this.t;
    let name = this.id();
    for (;;) {
      if (!["=", ";", ",", "(", "{", "["].some((v) => this.is(v))) return undefined;
      items.push(this.declarator(name, type, first));
      if (!this.eat(",")) break;
      first = this.t;
      name = this.nextName();
    }
    return { k: "decl", items, isStatic, ...this.pos(start) };
  }

  /** A variable after its name (JavaScript: from its name): array sizes and how it's initialised. */
  private declarator(name: string, base: TypeRef | undefined, start: Token): Declarator & Pos {
    let type = base;
    if (this.js) {
      const pattern = this.is("{") || this.is("[") ? this.pattern() : undefined;
      if (!pattern) name = this.id();
      this.eat("!");
      if (this.eat(":")) type = this.jsType();
      return { name, type, pattern, init: this.eat("=") ? this.assign() : undefined, ...this.pos(start) };
    }
    while (this.eat("[")) {
      type = { ...type!, dims: [...type!.dims, this.is("]") ? undefined : this.expr()] };
      this.need("]");
    }
    if (this.is(":") && (this.peek().k === "num" || /^[A-Z]/.test(this.peek().v))) this.p += 2; // a bit field, a shader semantic
    if (this.eat("=") || this.is("{")) return { name, type, init: this.is("{") ? this.braces() : this.assign(), ...this.pos(start) };
    if (this.is("(")) return { name, type, args: this.list("(", ")"), ...this.pos(start) };
    return { name, type, ...this.pos(start) };
  }

  private forStmt(): Stmt {
    const start = this.t;
    this.p++;
    this.need("(");
    const each = this.attempt(() => {
      let item: Declarator;
      if (this.js) {
        if (!this.eat("const") && !this.eat("let") && !this.eat("var")) return undefined;
        item = this.is("[") || this.is("{") ? { name: "", pattern: this.pattern() } : { name: this.id() };
      } else {
        const type = this.type();
        item = this.is("[") ? { name: "", type, pattern: this.pattern() } : { name: this.id(), type };
      }
      const keys = this.js && this.is("in");
      if (!this.eat(":") && !this.eat("of") && !this.eat("in")) return undefined;
      const x = this.is("{") ? this.braces() : this.expr();
      this.need(")");
      return { item, x, keys };
    });
    if (each) return { k: "each", ...each, body: this.stmt(), ...this.pos(start) };
    const from = this.t;
    const init = this.is(";") ? undefined : (this.attempt(() => this.decl()) ?? ({ k: "expr", x: this.expr(), ...this.pos(from) } as Stmt));
    this.need(";");
    const c = this.is(";") ? undefined : this.expr();
    this.need(";");
    const inc = this.is(")") ? undefined : this.expr();
    this.need(")");
    return { k: "for", init, c, inc, body: this.stmt(), ...this.pos(start) };
  }

  private switchStmt(): Stmt {
    const start = this.t;
    this.p++;
    this.need("(");
    const x = this.expr();
    this.need(")");
    this.need("{");
    const cases: Extract<Stmt, { k: "switch" }>["cases"] = [];
    while (!this.is("}")) {
      const at = this.t;
      const tests: (Expr | undefined)[] = [];
      if (this.eat("default")) tests.push(undefined);
      else {
        this.need("case");
        do tests.push(this.cond());
        while (this.eat(","));
      }
      for (const test of tests.slice(0, -1)) cases.push({ test, line: at.line, body: [] });
      const test = tests[tests.length - 1];
      if (this.eat("->")) {
        // Java's arrow cases don't fall through.
        cases.push({ test, line: at.line, body: [this.stmt(), { k: "jump", to: "break", ...this.pos(at) }] });
        continue;
      }
      this.need(":");
      const body: Stmt[] = [];
      while (!["case", "default", "}"].some((v) => this.is(v))) {
        if (this.t.k === "eof") this.fail('expected "}"');
        body.push(this.stmt());
      }
      cases.push({ test, body, line: at.line });
    }
    this.p++;
    return { k: "switch", x, cases, ...this.pos(start) };
  }

  // ---- Expressions ----

  list(open: string, close: string): Expr[] {
    this.need(open);
    const out: Expr[] = [];
    while (!this.is(close)) {
      const start = this.t;
      if (!this.js) {
        // C#: f(ref x, out y, name: value)
        if (["ref", "out", "in"].some((w) => this.is(w)) && this.peek().k === "id") this.p++;
        if (this.t.k === "id" && this.is(":", 1)) this.p += 2;
      }
      if (this.eat("...")) out.push({ k: "spread", x: this.assign(), ...this.pos(start) });
      else out.push(this.is("{") && !this.js ? this.braces() : this.assign());
      if (this.eat("...")) this.fail("parameter packs aren't simulated");
      if (!this.eat(",")) break;
    }
    this.need(close);
    return out;
  }

  /** `{1, 2, 3}`, C's `{.x = 1}` or C#'s `{ X = 1 }`. */
  braces(): Expr {
    const start = this.t;
    const named = this.is(".", 1) || (this.peek().k === "id" && this.is("=", 2));
    if (!named) return { k: "list", items: this.list("{", "}"), ...this.pos(start) };
    this.p++;
    const items: { key: string; v: Expr }[] = [];
    while (!this.is("}")) {
      this.eat(".");
      const key = this.id();
      if (!this.is("{")) this.need("=");
      items.push({ key, v: this.is("{") ? this.braces() : this.assign() });
      if (!this.eat(",")) break;
    }
    this.need("}");
    return { k: "object", items, ...this.pos(start) };
  }

  expr(): Expr {
    const start = this.t;
    const first = this.assign();
    if (!this.is(",")) return first;
    const items = [first];
    while (this.eat(",")) items.push(this.assign());
    return { k: "seq", items, ...this.pos(start) };
  }

  /** Whether the token `n` ahead touches the one before it: how `>` `>` becomes a shift. */
  private touches(n: number) {
    return this.peek(n).s === this.peek(n - 1).e;
  }

  assign(): Expr {
    const start = this.t;
    const arrow = this.arrow();
    if (arrow) return arrow;
    const l = this.cond();
    let op = this.t.k === "op" ? this.t.v : "";
    let n = 1;
    if (op === ">" && this.is(">=", 1) && this.touches(1)) [op, n] = [">>=", 2];
    else if (op === ">" && this.is(">", 1) && this.is(">=", 2) && this.touches(1) && this.touches(2)) [op, n] = [">>>=", 3];
    if (!ASSIGN.has(op)) return l;
    this.p += n;
    const r = this.is("{") && !this.js ? this.braces() : this.assign();
    return { k: "assign", op, l, r, ...this.pos(start) };
  }

  /** `(a, b) => …`, `x => …`, Java's `x -> …`. */
  private arrow(): Expr | undefined {
    const start = this.t;
    const at = this.p;
    if (this.js && this.is("async")) this.fail("async code isn't simulated");
    const java = /\.java$/.test(start.src.path);
    const isArrow = (n = 0) => this.is("=>", n) || (java && this.is("->", n));
    let params: Param[];
    if (start.k === "id" && isArrow(1)) {
      this.p++;
      params = [{ name: start.v }];
    } else if (this.is("(")) {
      const found = this.attempt(() => {
        // Find the arrow first: reading every "(" as parameters would be slow and wrong.
        this.balanced();
        if (this.js && this.eat(":")) this.jsType();
        if (!isArrow()) return undefined;
        const end = this.p;
        this.p = at;
        const untyped = this.js ? undefined : this.attempt(() => {
          const out: Param[] = [];
          this.need("(");
          while (!this.is(")")) {
            out.push({ name: this.id() });
            if (!this.eat(",")) break;
          }
          this.need(")");
          return out;
        });
        const list = untyped ?? this.params();
        this.p = end;
        return list;
      });
      if (!found) return undefined;
      params = found;
    } else return undefined;
    this.p++;
    const fn: FnDecl = { name: "", params, tparams: [], src: start.src, line: start.line, toks: this.toks, arrow: true };
    if (this.is("{")) fn.body = this.balanced();
    else this.exprBody(fn);
    return { k: "lambda", fn, ...this.pos(start) };
  }

  private cond(): Expr {
    const start = this.t;
    const c = this.binary(1);
    if (!this.eat("?")) return c;
    const a = this.assign();
    this.need(":");
    const b = this.assign();
    return { k: "cond", c, a, b, ...this.pos(start) };
  }

  /** The binary operator here and how many tokens it takes; `>>` and `>>>` are joined from touching `>`s. */
  private op(): [string, number] {
    if (!this.js && this.is("and")) return ["&&", 1];
    if (!this.js && this.is("or")) return ["||", 1];
    if (this.t.k !== "op") return ["", 0];
    if (!this.is(">") || !this.touches(1)) return [this.t.v, 1];
    if (this.is(">=", 1)) return ["", 0]; // >>=
    if (!this.is(">", 1)) return [">", 1];
    if (!this.touches(2)) return [">>", 2];
    if (this.is(">=", 2)) return ["", 0]; // >>>=
    return this.is(">", 2) ? [">>>", 3] : [">>", 2];
  }

  binary(min: number): Expr {
    const start = this.t;
    let l = this.unary();
    for (;;) {
      if ((this.is("is") && !this.js) || this.is("instanceof")) {
        this.p++;
        const not = this.eat("not");
        if (this.eat("null")) l = { k: "bin", op: not ? "!=" : "==", l, r: { k: "null", ...this.pos(start) }, ...this.pos(start) };
        else {
          const type = this.type();
          l = { k: "is", x: l, type, name: this.t.k === "id" && !["and", "or"].includes(this.t.v) ? this.id() : undefined, ...this.pos(start) };
        }
        continue;
      }
      if (this.is("as") && this.peek().k === "id") {
        this.p++;
        if (this.js) this.jsType();
        else l = { k: "cast", type: this.type(), x: l, ...this.pos(start) };
        continue;
      }
      const [op, n] = this.op();
      const prec = PREC[op];
      if (!prec || prec < min) return l;
      this.p += n;
      const r = this.binary(op === "**" ? prec : prec + 1);
      l = { k: "bin", op, l, r, ...this.pos(start) };
    }
  }

  private known(t: TypeRef) {
    return BUILTIN_TYPES.has(t.name) || WORDS.has(t.name.split(" ")[0]);
  }

  private unary(): Expr {
    const start = this.t;
    const done = <T extends object>(x: T) => ({ ...x, ...this.pos(start) }) as T & Pos;
    if (!this.js && this.eat("**")) return done({ k: "un" as const, op: "*", x: done({ k: "un" as const, op: "*", x: this.unary() }) });
    if (start.k === "op" && ["-", "+", "!", "~", "++", "--", "*", "&"].includes(start.v)) {
      this.p++;
      return done({ k: "un" as const, op: start.v, x: this.unary() });
    }
    if (this.is("(") && !this.js) {
      const cast = this.attempt(() => {
        this.p++;
        const type = this.type();
        if (!this.eat(")")) return undefined;
        const sure = type.ptr > 0 || type.dims.length > 0 || this.known(type);
        if (!sure && !this.types.has(type.name)) return undefined;
        const t = this.t;
        const starts = t.k !== "op" ? t.k !== "eof" && !["is", "as", "instanceof"].includes(t.v) : ["(", "~", "!", "::", "{"].includes(t.v) || (sure && ["-", "+", "*", "&", "++", "--"].includes(t.v));
        return starts ? { k: "cast" as const, type, x: this.is("{") ? this.braces() : this.unary() } : undefined;
      });
      if (cast) return done(cast);
    }
    if (start.k === "id") {
      if (this.eat("sizeof")) {
        const type = this.attempt(() => {
          this.need("(");
          const t = this.type();
          return (this.known(t) || this.types.has(t.name)) && this.eat(")") ? t : undefined;
        });
        return done({ k: "sizeof" as const, type, x: type ? undefined : this.unary() });
      }
      if (this.eat("typeof")) return done({ k: "un" as const, op: "typeof", x: this.unary() });
      if (!this.js && this.eat("not")) return done({ k: "un" as const, op: "!", x: this.unary() });
      if (this.js && (this.is("await") || this.is("yield"))) this.fail(`${start.v} isn't simulated`);
      if (/^(static|reinterpret|const|dynamic)_cast$/.test(start.v)) {
        this.p++;
        this.need("<");
        const type = this.type();
        this.need(">");
        this.need("(");
        const x = this.expr();
        this.need(")");
        return this.postfix(done({ k: "cast" as const, type, x }), start);
      }
    }
    return this.postfix(this.primary(), start);
  }

  private postfix(x: Expr, start: Token): Expr {
    const index = () => {
      this.need("[");
      const i = this.expr();
      this.need("]");
      return i;
    };
    for (;;) {
      if (this.is("(")) x = { k: "call", fn: x, args: this.list("(", ")"), ...this.pos(start) };
      else if (this.is("[") && !(this.js && this.t.nl)) x = { k: "index", x, i: index(), ...this.pos(start) };
      else if (this.is(".") || this.is("->") || this.is("?.")) {
        const opt = this.is("?.");
        const arrow = this.is("->");
        this.p++;
        if (opt && this.is("(")) continue;
        if (opt && this.is("[")) {
          x = { k: "index", x, i: index(), ...this.pos(start) };
          continue;
        }
        this.eat("#");
        this.eat("template");
        let name = this.eat("operator") ? this.operatorName() : this.id();
        while (this.eat("::")) name = this.id();
        const targs = this.is("<") ? this.callTargs() : undefined;
        x = { k: "member", x, name, opt, arrow, targs, ...this.pos(start) };
      } else if ((this.is("++") || this.is("--")) && !(this.js && this.t.nl)) {
        const op = this.toks[this.p++].v;
        x = { k: "post", op, x, ...this.pos(start) };
      } else if (this.js && this.is("!") && !this.t.nl) this.p++; // TypeScript's x!
      else return x;
    }
  }

  /** Template arguments in an expression: only when something a template name is used with follows. */
  private callTargs() {
    return this.attempt(() => {
      const a = this.targs();
      return a && ["(", "::", "{", "."].some((v) => this.is(v)) ? a : undefined;
    });
  }

  private primary(): Expr {
    const start = this.t;
    const done = <T extends object>(x: T) => ({ ...x, ...this.pos(start) }) as T & Pos;
    this.p++;
    if (start.k === "num") return done({ k: "num" as const, text: start.v });
    if (start.k === "str") {
      let v = start.v;
      while (this.t.k === "str" && !this.js) v += this.toks[this.p++].v;
      return done({ k: "str" as const, v });
    }
    if (start.k === "chr") return this.js ? done({ k: "str" as const, v: start.v }) : done({ k: "chr" as const, v: start.v });
    if (start.k === "tpl") return done({ k: "tpl" as const, parts: this.template(start) });
    if (start.k === "op") {
      if (start.v === "(") {
        const x = this.expr();
        this.need(")");
        return { ...x, ...this.pos(start) };
      }
      if (start.v === "::") {
        // ::sqrtf is the library's, not this namespace's.
        const x = this.primary();
        return x.k === "name" && !x.scope ? { ...x, scope: "std" } : x;
      }
      if (start.v === "{" && this.js) return done({ k: "object" as const, items: this.objectItems() });
      this.p--;
      if (start.v === "{") return this.braces();
      if (start.v === "[") return (!this.js && this.cppLambda()) || done({ k: "list" as const, items: this.list("[", "]"), js: true });
      this.fail(`unexpected "${start.v}"`);
    }
    if (start.k !== "id") {
      this.p--;
      this.fail("unexpected end");
    }
    switch (start.v) {
      case "true":
      case "false":
        return done({ k: "bool" as const, v: start.v === "true" });
      case "null":
      case "nullptr":
      case "NULL":
      case "None":
      case "nil":
        return done({ k: "null" as const });
      case "undefined":
        if (this.js) return done({ k: "null" as const, undef: true });
        break;
      case "this":
        return done({ k: "this" as const });
      case "function":
        this.p--;
        return done({ k: "lambda" as const, fn: this.jsFunction() });
      case "new":
        return done(this.newExpr());
    }
    if (RESERVED.has(start.v) && start.v !== "of") {
      this.p--;
      this.fail(`unexpected "${start.v}"`);
    }
    if (!this.js && this.is("[") && (WORDS.has(start.v) || this.types.has(start.v) || /^[a-z]+[234]$/.test(start.v))) {
      // A shader's array: float[](1.0, 2.0), vec2[4](…)
      const list = this.attempt(() => {
        this.balanced();
        return this.is("(") ? this.list("(", ")") : undefined;
      });
      if (list) return done({ k: "list" as const, items: list });
    }
    return this.nameExpr(start);
  }

  /** A name, maybe qualified and with template arguments: `std::max<float>`. */
  private nameExpr(start: Token): Expr {
    let name = start.v;
    if (WORDS.has(name) && !this.js) while (this.t.k === "id" && WORDS.has(this.t.v)) name += ` ${this.toks[this.p++].v}`;
    let scope: string | undefined;
    const targsHere = () => (this.is("<") && !this.js ? this.callTargs() : undefined);
    let targs = targsHere();
    while (this.is("::") && this.peek().k === "id") {
      this.p++;
      scope = name;
      name = this.eat("operator") ? this.operatorName() : this.id();
      targs = targsHere();
    }
    const node: Expr = { k: "name", name, scope, targs, ...this.pos(start) };
    // vec3{1, 2, 3}: only for names that are types, so the "{" after a condition stays a block.
    const isType = this.types.has(name) || BUILTIN_TYPES.has(name) || WORDS.has(name) || !!targs;
    if (this.is("{") && !this.js && isType) return { k: "call", fn: node, args: this.list("{", "}"), brace: true, ...this.pos(start) };
    return node;
  }

  /** After `new`. */
  private newExpr(): { k: "new"; type: TypeRef; args: Expr[]; init?: Expr } | { k: "list"; items: Expr[] } {
    if (this.js) {
      const name = this.id();
      if (this.is("<")) this.targs();
      return { k: "new", type: { name, args: [], ptr: 0, ref: false, dims: [] }, args: this.is("(") ? this.list("(", ")") : [] };
    }
    if (this.is("(")) return { k: "list", items: this.list("(", ")") }; // C#'s new(…)
    const type: TypeRef = this.is("[") ? { name: "auto", args: [], ptr: 0, ref: false, dims: [] } : this.type();
    while (this.eat("[")) {
      type.dims.push(this.is("]") ? undefined : this.expr());
      this.need("]");
    }
    const args = this.is("(") ? this.list("(", ")") : [];
    return { k: "new", type, args, init: this.is("{") ? this.braces() : undefined };
  }

  private objectItems(): Extract<Expr, { k: "object" }>["items"] {
    const items: Extract<Expr, { k: "object" }>["items"] = [];
    while (!this.is("}")) {
      const start = this.t;
      if (this.eat("...")) items.push({ v: { k: "spread", x: this.assign(), ...this.pos(start) } });
      else if (this.eat("[")) {
        const computed = this.assign();
        this.need("]");
        this.need(":");
        items.push({ computed, v: this.assign() });
      } else {
        this.p++;
        const key = start.v;
        if (this.is("(")) items.push({ key, v: { k: "lambda", fn: this.jsFnRest(key, start), ...this.pos(start) } });
        else items.push({ key, v: this.eat(":") ? this.assign() : { k: "name", name: key, ...this.pos(start) } });
      }
      if (!this.eat(",")) break;
    }
    this.need("}");
    return items;
  }

  private cppLambda(): Expr | undefined {
    const start = this.t;
    return this.attempt(() => {
      const { from, to } = this.balanced();
      const captures = this.toks.slice(from, to).map((t) => t.v);
      const params = this.is("(") ? this.params() : [];
      const byCopy = captures.length > 0 && !captures.includes("&") && captures[0] !== "this";
      const fn: FnDecl = { name: "", params, tparams: [], src: start.src, line: start.line, toks: this.toks, arrow: true, byCopy };
      this.eat("mutable");
      if (this.eat("->")) fn.ret = this.type();
      if (!this.is("{")) return undefined;
      fn.body = this.balanced();
      return { k: "lambda", fn, ...this.pos(start) } as Expr;
    });
  }

  /** `a ${x} b` as text and expressions. */
  private template(t: Token): (string | Expr)[] {
    const parts: (string | Expr)[] = [];
    let rest = t.v;
    for (;;) {
      const at = rest.indexOf("${");
      if (at < 0) return [...parts, unescape(rest)];
      parts.push(unescape(rest.slice(0, at)));
      let i = at + 2;
      for (let depth = 1; i < rest.length && depth; i++) depth += rest[i] === "{" ? 1 : rest[i] === "}" ? -1 : 0;
      let code = rest.slice(at + 2, i - 1);
      if (!this.js) code = code.replace(/:[\w.#]+$/, ""); // C#'s {x:F2}
      parts.push(new Parser(tokenize({ ...t.src, text: code, firstLine: t.line }), this.js, this.types).expr());
      rest = rest.slice(i);
    }
  }
}
