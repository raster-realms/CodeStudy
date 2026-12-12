/** Splits C-family source (C, C++, C#, Java, JavaScript, TypeScript, shaders) into tokens. No VS Code imports. */

/** A piece of code the simulator runs: a file of the repository, or the setup written around it. */
export interface Source {
  /** Repository-relative path; "" for the setup. */
  path: string;
  text: string;
  /** Line number of the text's first line. */
  firstLine: number;
}

export interface Token {
  k: "id" | "num" | "str" | "chr" | "tpl" | "op" | "eof";
  v: string;
  /** Offsets in the source's text. */
  s: number;
  e: number;
  line: number;
  /** A line break comes before it. */
  nl: boolean;
  src: Source;
}

export class SimSyntaxError extends Error {
  constructor(message: string, readonly line: number, readonly path = "") {
    super(message);
  }
}

// `>` is always a token of its own, so `vector<vector<int>>` closes twice; the parser joins `>>` where it's a shift.
const OPS = [
  "<<=", "===", "!==", "**=", "...", "&&=", "||=", "??=", "<=>",
  "->", "=>", "++", "--", "<<", "<=", ">=", "==", "!=", "&&", "||", "??", "?.", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "::", "**",
];
const ID = /[A-Za-z_$@ -￿]/;
const ID_REST = /[\w$ -￿]/;
const NUM = /0[xX][\da-fA-F'_]+[uUlLn]*|0[bB][01'_]+[uUlLn]*|(?:\d[\d'_]*)?\.?\d[\d'_]*\.?(?:[eE][+-]?\d+)?[fFdDmMuUlLhHn]*/y;

/** Whether an `#if` branch is taken. `0` and names nothing defines aren't; other conditions are assumed true. */
function holds(kind: string, what: string, macros: Map<string, unknown>, fnMacros: FnMacros): boolean {
  if (kind === "ifndef") return true; // an include guard
  const name = /^(!?)\s*(?:defined\s*\(?\s*)?(\w+)\s*\)?\s*(?:\/[/*].*)?$/.exec(what.trim());
  if (!name) return true;
  const set = name[2] === "__cplusplus" || name[2] === "1" || macros.has(name[2]) || fnMacros.has(name[2]);
  return set !== (name[1] === "!");
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b" };
export const unescape = (s: string) =>
  s.replace(/\\(?:u\{?([\da-fA-F]{4,6})\}?|x([\da-fA-F]{1,2})|([\s\S]))/g, (_, u, x, c) => (u || x ? String.fromCodePoint(parseInt(u ?? x, 16)) : (ESCAPES[c] ?? c)));

/** `#define MAX(a, b) …`: parameters and text. */
export type FnMacros = Map<string, { params: string[]; text: string }>;

/**
 * The tokens of a source, with its `#define NAME value` macros applied. `#if` takes one branch: the first, unless it
 * tests a name nothing defines. Includes and other preprocessor lines are skipped.
 */
export function tokenize(src: Source, macros = new Map<string, Token[]>(), fnMacros: FnMacros = new Map()): Token[] {
  const { text } = src;
  const out: Token[] = [];
  let i = 0;
  let line = src.firstLine;
  let nl = true;
  const push = (k: Token["k"], v: string, s: number) => {
    const t: Token = { k, v, s, e: i, line, nl, src };
    nl = false;
    const macro = k === "id" ? macros.get(v) : undefined;
    if (macro) for (const m of macro) out.push({ ...m, s, e: i, line, nl: t.nl, src });
    else out.push(t);
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "\n") { line++; i++; nl = true; continue; }
    if (/\s/.test(c) || c === "\\" || c === "﻿") { i++; continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      for (; i < stop; i++) if (text[i] === "\n") { line++; nl = true; }
      continue;
    }
    // A template's include: {-{ ./common/noise.frag }-}
    if (c === "{" && text.startsWith("{-{", i)) {
      const end = text.indexOf("}-}", i);
      if (end > 0) { i = end + 3; continue; }
    }
    if (c === "#" && nl) {
      const start = i;
      while (i < text.length && !(text[i] === "\n" && !/\\\r?$/.test(text.slice(Math.max(start, i - 2), i)))) { if (text[i] === "\n") line++; i++; }
      const directive = text.slice(start, i);
      const cond = /^#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)/.exec(directive);
      if (cond) {
        const [, kind, what] = cond;
        // An #elif or #else reached while running ends the branch taken.
        if (kind === "elif" || kind === "else" || (kind !== "endif" && !holds(kind, what, macros, fnMacros))) {
          // Skip to the branch to take, or past the #endif.
          const taken = kind === "elif" || kind === "else";
          let depth = 0;
          while (i < text.length) {
            i++;
            line++;
            const eol = text.indexOf("\n", i);
            const l = text.slice(i, eol < 0 ? text.length : eol);
            const c = /^\s*#\s*(if|elif|else|endif)\w*\b\s*(.*)/.exec(l);
            i = eol < 0 ? text.length : eol;
            if (!c) continue;
            if (c[1] === "if") depth++;
            else if (c[1] === "endif" && depth-- === 0) break;
            else if (depth === 0 && !taken && (c[1] === "else" || (c[1] === "elif" && holds("if", c[2], macros, fnMacros)))) break;
          }
        }
        continue;
      }
      const fn = /^#\s*define\s+([A-Za-z_]\w*)\(([^)]*)\)([\s\S]*)$/.exec(directive);
      if (fn) fnMacros.set(fn[1], { params: fn[2].split(",").map((p) => p.trim()), text: fn[3].replace(/\\\r?\n/g, " ").trim() });
      const def = /^#\s*define\s+([A-Za-z_]\w*)[ \t]+([^\r\n]+?)\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/.exec(directive);
      const flag = /^#\s*(define|undef)\s+(\w+)\s*(?:\/[/*].*)?$/.exec(directive);
      if (flag) flag[1] === "define" ? macros.set(flag[2], []) : macros.delete(flag[2]);
      if (def) {
        try {
          macros.set(def[1], tokenize({ ...src, text: def[2], firstLine: line }, new Map(macros)).slice(0, -1));
        } catch { /* a macro the simulator can't read; its uses are reported instead */ }
      }
      continue;
    }
    const s = i;
    // Regular, verbatim/interpolated (C#) and raw (C++) strings.
    const pre = /^(?:\$@|@\$|[$@]|u8|[uUL])?"/.exec(text.slice(i, i + 4));
    const raw = /^R"([^\s()\\]{0,16})\(/.exec(text.slice(i, i + 20));
    if (raw) {
      const close = `)${raw[1]}"`;
      const end = text.indexOf(close, i);
      if (end < 0) throw new SimSyntaxError("unclosed raw string", line, src.path);
      const body = text.slice(i + raw[0].length, end);
      i = end + close.length;
      push("str", body, s);
      line += body.split("\n").length - 1;
      continue;
    }
    if (pre || c === "'") {
      const q = pre ? '"' : "'";
      const flags = pre ? pre[0].slice(0, -1) : "";
      i += flags.length + 1;
      const from = i;
      while (i < text.length && text[i] !== q) {
        if (text[i] === "\n" && !flags.includes("@")) throw new SimSyntaxError("unclosed string", line, src.path);
        i += text[i] === "\\" && !flags.includes("@") ? 2 : 1;
      }
      const body = text.slice(from, i);
      i++;
      if (flags.includes("$")) push("tpl", body.replace(/(^|[^{])\{(?!\{)/g, "$1${"), s);
      else push(q === "'" ? "chr" : "str", flags.includes("@") ? body : unescape(body), s);
      continue;
    }
    if (c === "`") {
      i++;
      let depth = 0;
      const from = i;
      while (i < text.length && (depth || text[i] !== "`")) {
        if (text[i] === "\\") i++;
        else if (text[i] === "$" && text[i + 1] === "{") depth++, i++;
        else if (text[i] === "}" && depth) depth--;
        i++;
      }
      const body = text.slice(from, i);
      i++;
      push("tpl", body, s);
      line += body.split("\n").length - 1;
      continue;
    }
    if (/\d/.test(c) || (c === "." && /\d/.test(text[i + 1] ?? ""))) {
      NUM.lastIndex = i;
      const m = NUM.exec(text);
      i += m ? m[0].length : 1;
      push("num", text.slice(s, i).replace(/['_]/g, ""), s);
      continue;
    }
    if (ID.test(c)) {
      i++;
      while (i < text.length && ID_REST.test(text[i])) i++;
      push("id", text.slice(s, i).replace(/^@/, ""), s);
      continue;
    }
    const op = OPS.find((o) => text.startsWith(o, i)) ?? c;
    i += op.length;
    push("op", op, s);
  }
  out.push({ k: "eof", v: "", s: i, e: i, line, nl: true, src });
  return out;
}
