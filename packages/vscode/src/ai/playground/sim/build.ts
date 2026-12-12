/**
 * Puts a simulation together: loads the repository code the setup needs (found by name, so the AI needn't read or
 * retype it), runs every example, and says what's still missing. No VS Code imports.
 */
import { kinExtensions, languageOf } from "../../port/language.js";
import type { ClassDecl, FnDecl, Program, TypeRef } from "./ast.js";
import type { SimSource } from "./interp.js";
import type { Source } from "./lexer.js";
import { defines, openNames, prune, readProgram, simInputs, simulate, withLines, type Setup, type SimInputs, type SimRun } from "./simulate.js";

/** How definitions are looked up in the repository. */
export interface CodeFinder {
  /** Files with a line matching a POSIX extended regular expression. */
  grep(pattern: string, extensions: string[]): Promise<string[]>;
  read(path: string): Promise<string | undefined>;
}

/** The code being studied. */
export interface Studied {
  path: string;
  startLine: number;
  endLine: number;
  code: string;
  /** Its whole file, when it still holds the code at those lines. */
  file?: string;
}

export interface Simulation extends SimInputs {
  src: SimSource;
  runs: SimRun[];
  assumed: string[];
  /** Every example stops the same way: likely something the setup forgot to set. */
  suspect?: string;
}

const MAX_FILE = 400_000;
const MAX_ROUNDS = 40;

/** The studied code as sources: its file, plus the lines themselves when they're statements rather than functions. */
export function studiedSource(s: Studied, longBits: number): Omit<SimSource, "setup"> {
  const family = languageOf(s.path)?.family ?? "other";
  const own: Source = { path: s.path, text: s.code, firstLine: s.startLine };
  const inside = readProgram([own], family === "js").decls.length > 0;
  const file = s.file !== undefined && s.file.length < MAX_FILE ? [{ path: s.path, text: s.file.replace(/\r\n?/g, "\n"), firstLine: 1 }] : [];
  return { family, longBits, path: s.path, startLine: s.startLine, endLine: s.endLine, loose: !inside, sources: inside && file.length ? file : [own, ...file] };
}

/** Languages the interpreter reads as they are. The others are translated line by line in the setup. */
export const runsAsIs = (path: string) => ["c", "cpp", "csharp", "java", "shader", "js"].includes(languageOf(path)?.family ?? "other");

/** Finds the file that defines a name: `vec3`, `math::floor`, `Car::update`. Verified by reading it. */
export class Definitions {
  private programs = new Map<string, ReturnType<typeof readProgram>>();
  private found = new Map<string, Promise<Source | undefined>>();
  constructor(
    private readonly finder: CodeFinder,
    private readonly from: string,
  ) {}

  /** The file that defines `full`. Asking ahead of time is cheap: each name is looked up once. */
  find(full: string): Promise<Source | undefined> {
    let source = this.found.get(full);
    if (!source) this.found.set(full, (source = this.look(full).catch(() => undefined)));
    return source;
  }

  /** The files a shader includes. */
  includes(sources: Source[]): Promise<Source[]> {
    return includes(sources, this.finder);
  }

  private async look(full: string): Promise<Source | undefined> {
    const parts = full.split(/::|\./);
    const name = parts[parts.length - 1].replace(/\(.*$/, "");
    const owner = parts.length > 1 ? parts[parts.length - 2] : undefined;
    if (!/^\w{2,}$/.test(name) || name === "run") return undefined;
    const family = languageOf(this.from)?.family;
    const js = family === "js";
    const before = "^[[:space:]]*([A-Za-z_][A-Za-z0-9_:<>,*& ]*[ *&>])?";
    const pattern = js
      ? `(function|class|enum|const|let|var)[[:space:]]+${name}([^A-Za-z0-9_]|$)`
      : [
          `(class|struct|enum|union|interface|record)[[:space:]]+([A-Za-z_]+[[:space:]]+)?${name}([^A-Za-z0-9_;]|$)`,
          `(using[[:space:]]+${name}[[:space:]]*=|typedef.*[^A-Za-z0-9_]${name}[[:space:]]*;)`,
          `#[[:space:]]*define[[:space:]]+${name}([^A-Za-z0-9_]|$)`,
          `${before}${name}[[:space:]]*\\([^;]*$`,
          `${before}${name}[[:space:]]*\\(.*\\{`,
          `${before}${name}[[:space:]]*[={(]`,
          // Car cars[CAR_MAX];
          `^[[:space:]]*[A-Za-z_][A-Za-z0-9_:<>,*& ]*[ *&>]${name}[[:space:]]*(\\[[^]]*\\][[:space:]]*)*[;=]`,
          ...(owner ? [`${owner}(<[^>]*>)?::${name}`] : []),
        ].join("|");
    const near = (p: string) => {
      const [a, b] = [p.split("/"), this.from.split("/")];
      let same = 0;
      while (same < a.length - 1 && a[same] === b[same]) same++;
      return same + (owner && p.toLowerCase().includes(owner.toLowerCase()) ? 3 : 0);
    };
    const paths = (await this.finder.grep(pattern, kinExtensions(this.from))).sort((a, b) => near(b) - near(a));
    for (const path of paths.slice(0, 25)) {
      const text = (await this.finder.read(path))?.replace(/\r\n?/g, "\n");
      if (text === undefined || text.length > MAX_FILE) continue;
      const source: Source = { path, text, firstLine: 1 };
      let program = this.programs.get(path);
      if (!program) this.programs.set(path, (program = readProgram([source], js)));
      const cls = owner ? program.classes.get(owner) : undefined;
      const ok = defines(program, name) || cls?.methods.some((m) => m.name === name && (m.body || m.inits)) || program.fns.get(name)?.some((f) => f.cls === owner && f.body) || new RegExp(`^\\s*#\\s*define\\s+${name}[ (]`, "m").test(text);
      if (ok) return source;
    }
    return undefined;
  }
}

const typeText = (t: TypeRef | undefined): string =>
  t ? t.name + (t.args.length ? `<${t.args.map((a) => ("k" in a ? (a.k === "num" ? a.text : "…") : typeText(a))).join(", ")}>` : "") + "*".repeat(t.ptr) + t.dims.map(() => "[]").join("") : "";

/** A class in a line: `ray { vec3 o; vec3 d; ray(); ray(vec3 origin, vec3 dir) }`. Enough to make one and set it up. */
export function outline(cls: ClassDecl, program: Program): string {
  const fields = cls.fields.filter((f) => !f.isStatic);
  const params = (f: FnDecl) => `(${f.params.map((p) => `${typeText(p.type)} ${p.name}`.trim()).join(", ")})`;
  const ctors = [...cls.methods.filter((m) => m.name === "constructor"), ...(program.fns.get("constructor") ?? []).filter((f) => f.cls === cls.name)]
    .filter((f) => !(f.params.length === 1 && f.params[0].type?.name === cls.name) && f.params.length <= 8)
    .map(params);
  const parts = [...fields.slice(0, 12).map((f) => `${typeText(f.type)} ${f.name}`.trim()), ...(fields.length > 12 ? ["…"] : []), ...[...new Set(ctors)].sort((a, b) => a.length - b.length).slice(0, 4).map((c) => cls.name + c)];
  return `${cls.name}${cls.bases.length ? ` : ${cls.bases.join(", ")}` : ""} { ${parts.join("; ")} }`;
}

/** What the studied code uses, told to the AI instead of it searching: classes in outline, other names by file. */
export async function usedDefinitions(studied: Omit<SimSource, "setup">, defs: Definitions): Promise<{ classes: string[]; names: string[] }> {
  const js = studied.family === "js";
  const own = studied.sources.find((s) => s.path === studied.path)!;
  const lines = own.text.split("\n").slice(studied.startLine - own.firstLine, studied.endLine - own.firstLine + 1).join("\n");
  const shader = studied.family === "shader";
  const sources = shader ? [...studied.sources, ...(await defs.includes(studied.sources))] : studied.sources;
  const known = readProgram(sources, js);
  const classes = new Map<string, string>();
  // A shader's inputs, uniforms and outputs: the setup sets them.
  if (shader) {
    const said = new Set(lines.match(/[A-Za-z_]\w*/g));
    // What the functions it calls use counts too.
    for (const name of said) for (const f of known.fns.get(name) ?? []) if (f.body) for (const t of f.toks.slice(f.body.from, f.body.to)) if (t.k === "id") said.add(t.v);
    const all = sources.flatMap((s) => s.text.split("\n")).filter((l) => /^\s*(layout\b|uniform\b|(flat|smooth|in|out|varying|attribute)\s+\w)/.test(l) && l.match(/\w+/g)!.some((w) => said.has(w) && known.globals.has(w)));
    if (all.length) classes.set("", all.slice(0, 40).map((l) => l.replace(/\/\/.*/, "").trim()).join(" "));
  }
  const names: string[] = [];
  const add = async (name: string, depth: number): Promise<void> => {
    if (classes.has(name) || classes.size >= 10) return;
    const at = known.classes.has(name) ? undefined : await defs.find(name);
    const program = at ? readProgram([at], js) : known;
    const cls = program.classes.get(name);
    if (!cls) return void (at && names.push(name));
    classes.set(name, outline(cls, program));
    // Found while the AI writes the setup: the run will want them.
    for (const n of [...cls.bases, ...cls.fields.map((f) => f.type?.name ?? "")]) if (n && !known.classes.has(n)) void defs.find(n);
    if (depth < 3) for (const b of cls.bases) await add(b, depth + 1);
  };
  // The class the code belongs to first: run(…) has to make one.
  const inside = (f: FnDecl) => f.src.path === studied.path && f.line >= studied.startLine - 1 && f.line <= studied.endLine;
  for (const cls of known.classes.values()) if (cls.methods.some(inside) && !(cls.src.path === studied.path && own.text === lines)) await add(cls.name, 0);
  const open = openNames({ ...own, text: lines, firstLine: studied.startLine }, known, shader).slice(0, 20);
  for (const name of open) void defs.find(name);
  for (const name of open) await add(name, 1);
  return { classes: [...classes.values()], names };
}

/** The files a shader includes (`#include "noise.glsl"`, `{-{ ./common/noise.frag }-}`), and what those include. */
async function includes(from: Source[], finder: CodeFinder): Promise<Source[]> {
  const found: Source[] = [];
  const seen = new Set(from.map((s) => s.path));
  const visit = async (s: Source): Promise<void> => {
    for (const m of s.text.matchAll(/^\s*(?:#\s*include\s*["<]([^">]+)[">]|\{-\{\s*(\S+)\s*\}-\})/gm)) {
      const path = m[1] ?? m[2];
      // From its own folder, or any above it (a shader root).
      for (let dir = s.path.split("/").slice(0, -1); found.length < 40; dir = dir.slice(0, -1)) {
        const full = [...dir, ...path.split("/")].reduce<string[]>((p, x) => (x === ".." ? p.slice(0, -1) : x === "." || !x ? p : [...p, x]), []).join("/");
        const text = seen.has(full) ? "" : await finder.read(full);
        if (text) {
          const next = { path: full, text: text.replace(/\r\n?/g, "\n"), firstLine: 1 };
          seen.add(full);
          found.push(next);
          await visit(next);
        }
        if (text !== undefined || !dir.length) break;
      }
    }
  };
  for (const s of from) await visit(s);
  return found;
}

/** The program's own functions that set these globals and need no arguments: `build_angle_tables` for `sin_look`. */
function initialisers(sources: Source[], globals: string[], studied: Omit<SimSource, "setup">): string[] {
  const program = readProgram(sources, studied.family === "js");
  const sets = (f: FnDecl, name: string) => {
    for (let i = f.body!.from; i < f.body!.to; i++) if (f.toks[i].v === name && f.toks[i + 1].v === "=" && !["0", "NULL", "nullptr", "null"].includes(f.toks[i + 2].v)) return true;
    return false;
  };
  const all = [...program.fns.values()].flat().filter((f) => f.body && !f.cls && !f.params.length && f.name !== "main" && !(f.src.path === studied.path && f.line >= studied.startLine && f.line <= studied.endLine));
  return [...new Set(globals.flatMap((g) => all.find((f) => sets(f, g))?.name ?? []))];
}

/**
 * Runs the setup's examples, loading the repository's definition of each name that turns out to be missing. Ends with
 * a simulation that runs, or with what the AI has to add.
 */
export async function buildSimulation(studied: Omit<SimSource, "setup">, setup: Setup, defs: Definitions, finder: CodeFinder): Promise<{ sim: Simulation } | { error: string }> {
  let sources = studied.sources.map((s) => (s.path === studied.path ? withLines(s, setup.lines) : s));
  const has = (path: string) => sources.some((s) => s.path === path);
  if (studied.family === "shader") sources.push(...(await includes(sources, finder)));
  for (const path of setup.uses.slice(0, 12)) {
    const text = has(path) ? undefined : await finder.read(path);
    if (text !== undefined) sources.push({ path, text: text.replace(/\r\n?/g, "\n"), firstLine: 1 });
  }
  const tried = new Set<string>();
  /** Loads the first of `names` the repository defines in a file that isn't loaded yet. */
  const load = async (names: string[]): Promise<boolean> => {
    for (const name of names) {
      if (tried.has(name)) continue;
      tried.add(name);
      const at = await defs.find(name);
      if (at && !has(at.path)) {
        sources = [...sources, at];
        return true;
      }
    }
    return false;
  };
  let code = setup.code;
  let started: string[] | undefined;
  for (let round = 0; ; round++) {
    const src: SimSource = { ...studied, sources, setup: code, ...(Object.keys(setup.returns).length && { returns: setup.returns }) };
    const got = simInputs(src, setup);
    const runs = "inputs" in got ? got.examples.map((e) => simulate(src, e.values)) : [got];
    const failed = runs.find((r) => !r.ok) as Extract<SimRun, { ok: false }> | undefined;
    if (failed) {
      if (round < MAX_ROUNDS && (await load([...failed.missing, ...(failed.assumed ?? []).filter((a) => !a.includes(" "))]))) continue;
      // Running the program's startup code asked for more than there is: go on without it.
      if (code !== setup.code) {
        code = setup.code;
        continue;
      }
      const where = failed.line ? ` (at ${failed.path || "your block"}:${failed.line})` : "";
      const hidden = failed.missing.find((n) => new RegExp(`\\b${n}\\b`).test(sources.map((s) => (/^\s*#\s*if/m.test(s.text) ? s.text : "")).join("\n")));
      return { error: `${failed.error}${where}${hidden ? ". If it's under an #ifdef, add that #define to the block" : ""}` };
    }
    const ok = runs as Extract<SimRun, { ok: true }>[];
    const unset = ok.flatMap((r) => r.unset ?? []);
    if (unset.length && !started) {
      // A table the program fills when it starts (sin_look, by build_angle_tables()): fill it first.
      started = initialisers(sources, unset, studied);
      code = setup.code.replace(/(\brun\s*\([^)]*\)\s*\{)/, `$1 ${started.map((f) => `${f}();`).join(" ")}`);
      if (started.length) continue;
    }
    if (ok.every((r) => !r.steps.length && r.stopped)) return { error: `${ok[0].stopped} (at ${ok[0].stoppedAt}), before it reaches ${studied.path}:${studied.startLine}-${studied.endLine}` };
    if (ok.every((r) => !r.steps.length && !r.stopped)) return { error: `run(…) never reaches ${studied.path}:${studied.startLine}-${studied.endLine}` };
    const assumed = [...new Set(ok.flatMap((r) => r.assumed))];
    // A built-in stood in for math::floor: use the repository's own if it has one.
    if (round < MAX_ROUNDS && (await load(assumed.filter((a) => !a.includes(" "))))) continue;
    const small = prune(src);
    // Keep everything if leaving code out changed anything.
    const same = (got as SimInputs).examples.every((e, i) => JSON.stringify(simulate(small, e.values)) === JSON.stringify(ok[i]));
    const stops = new Set(ok.map((r) => r.stopped && `${r.stopped} (at ${r.stoppedAt})`));
    const suspect = ok.length > 1 && stops.size === 1 ? [...stops][0] : undefined;
    return { sim: { ...(got as SimInputs), src: same ? small : src, runs: ok, assumed, ...(suspect && { suspect }) } };
  }
}
