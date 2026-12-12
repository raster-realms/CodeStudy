/** The syntax tree the simulator runs (parser.ts makes it, interp.ts runs it). No VS Code imports. */
import type { Source, Token } from "./lexer.js";

/** Where a node is in its source: offsets and the line it starts on. */
export interface Pos { s: number; e: number; line: number; src: Source }

/** A written type: `const std::vector<float>&` is { name: "vector", args: [float], ref: true }. */
export interface TypeRef {
  name: string;
  args: (TypeRef | Expr)[];
  ptr: number;
  ref: boolean;
  /** `T[]`, `T[4]`: one entry per dimension. */
  dims: (Expr | undefined)[];
  isConst?: boolean;
}

export interface Param { name: string; type?: TypeRef; def?: Expr; rest?: boolean; byRef?: boolean; pattern?: Pattern }
/** `[a, b]` or `{a, b: c}` on the left of a declaration. */
export interface Pattern { kind: "list" | "object"; items: { key: string; name: string; def?: Expr; sub?: Pattern; rest?: boolean }[] }

export type Expr = Pos & (
  | { k: "num"; text: string }
  | { k: "str"; v: string }
  | { k: "chr"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "null"; undef?: boolean }
  | { k: "this" }
  | { k: "name"; name: string; /** "math" in math::swap */ scope?: string; targs?: (TypeRef | Expr)[] }
  | { k: "un"; op: string; x: Expr }
  | { k: "post"; op: string; x: Expr }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  | { k: "assign"; op: string; l: Expr; r: Expr }
  | { k: "cond"; c: Expr; a: Expr; b: Expr }
  | { k: "call"; fn: Expr; args: Expr[]; brace?: boolean }
  | { k: "index"; x: Expr; i: Expr }
  | { k: "member"; x: Expr; name: string; opt?: boolean; arrow?: boolean; targs?: (TypeRef | Expr)[] }
  | { k: "new"; type: TypeRef; args: Expr[]; init?: Expr }
  | { k: "cast"; type: TypeRef; x: Expr }
  | { k: "list"; items: Expr[]; js?: boolean }
  | { k: "object"; items: { key?: string; computed?: Expr; v: Expr }[] }
  | { k: "lambda"; fn: FnDecl }
  | { k: "tpl"; parts: (string | Expr)[] }
  | { k: "spread"; x: Expr }
  | { k: "sizeof"; type?: TypeRef; x?: Expr }
  | { k: "is"; x: Expr; type: TypeRef; name?: string }
  | { k: "seq"; items: Expr[] }
);

export interface Declarator { name: string; type?: TypeRef; init?: Expr; args?: Expr[]; pattern?: Pattern }

export type Stmt = Pos & (
  | { k: "block"; body: Stmt[]; end: number }
  | { k: "decl"; items: (Declarator & Pos)[]; isStatic?: boolean }
  | { k: "expr"; x: Expr }
  | { k: "if"; init?: Stmt; c: Expr; a: Stmt; b?: Stmt }
  | { k: "for"; init?: Stmt; c?: Expr; inc?: Expr; body: Stmt }
  | { k: "each"; item: Declarator; x: Expr; keys?: boolean; body: Stmt }
  | { k: "while"; c: Expr; body: Stmt }
  | { k: "do"; c: Expr; body: Stmt }
  | { k: "return"; x?: Expr }
  | { k: "jump"; to: "break" | "continue"; label?: string }
  | { k: "switch"; x: Expr; cases: { test?: Expr; body: Stmt[]; line: number }[] }
  | { k: "throw"; x?: Expr }
  | { k: "try"; body: Stmt; catches: { name?: string; type?: TypeRef; body: Stmt }[]; fin?: Stmt }
  | { k: "fn"; fn: FnDecl }
  /** A class or enum declared inside a function. */
  | { k: "types"; program: Program }
  | { k: "label"; name: string; body: Stmt }
  | { k: "empty" }
);

export interface FnDecl {
  name: string;
  /** The class it's a method of: `Car` in `void Car::update()`. */
  cls?: string;
  params: Param[];
  ret?: TypeRef;
  /** Template parameters that are types. */
  tparams: string[];
  /** Constructor initialisers: `: x(x), y(y)`. */
  inits?: { name: string; args: Expr[] }[];
  /** Body tokens, parsed at the first call: code that's never called needn't be readable. */
  body?: { from: number; to: number; expr?: boolean };
  parsed?: Stmt | Expr;
  isStatic?: boolean;
  /** A method's lines, when nothing else is on them: pruning can drop it. */
  lines?: { from: number; to: number };
  /** Declared `virtual` (or `override`): a subclass's version runs. */
  virt?: boolean;
  getter?: boolean;
  setter?: boolean;
  arrow?: boolean;
  /** `[&]`: shares the variables around it. C++ `[=]` copies them. */
  byCopy?: boolean;
  src: Source;
  line: number;
  toks: Token[];
}

export interface ClassDecl {
  /** Types named inside the class: `using T = …`, `typedef int (*Fn)(int)`. */
  aliases?: Map<string, TypeRef>;
  name: string;
  kind: "class" | "struct" | "interface" | "union";
  tparams: string[];
  bases: string[];
  fields: { name: string; type?: TypeRef; init?: Expr; args?: Expr[]; isStatic?: boolean; pos: Pos }[];
  methods: FnDecl[];
  src: Source;
}

export interface EnumDecl { name: string; items: { name: string; v?: Expr }[] }

/** One top-level declaration, and the tokens it spans (what pruning keeps or drops). */
export interface TopDecl { from: number; to: number; names: string[]; toks: Token[]; start: number; end: number }

export interface Program {
  fns: Map<string, FnDecl[]>;
  classes: Map<string, ClassDecl>;
  enums: Map<string, EnumDecl>;
  /** Global variables and constants. */
  globals: Map<string, { type?: TypeRef; init?: Expr; args?: Expr[]; pos: Pos }>;
  aliases: Map<string, TypeRef>;
  decls: TopDecl[];
  /** Declarations that couldn't be read, by name. */
  skipped: { names: string[]; error: string; line: number; path: string }[];
}
