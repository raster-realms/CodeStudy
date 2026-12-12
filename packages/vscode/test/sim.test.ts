import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildSimulation, Definitions, studiedSource, usedDefinitions, type CodeFinder } from "../src/ai/playground/sim/build.js";
import { alwaysStops, rebuildPlayground } from "../src/ai/playground/rebuild.js";
import { simSpec } from "../src/ai/playground/spec.js";
import type { SimSource } from "../src/ai/playground/sim/interp.js";
import { prune, readSetup, simulate, simulateMany } from "../src/ai/playground/sim/simulate.js";

const source = (family: SimSource["family"], code: string, setup: string, path = "a.x"): SimSource => ({
  family,
  longBits: 32,
  sources: code ? [{ path, text: code, firstLine: 1 }] : [],
  setup,
  path,
  startLine: 1,
  endLine: code.split("\n").length,
});
const run = (src: SimSource, inputs = {}) => {
  const r = simulate(src, inputs);
  if (!r.ok) throw new Error(r.error);
  return r;
};
const result = (family: SimSource["family"], code: string, setup: string, inputs = {}) => {
  const r = run(source(family, code, setup), inputs);
  return r.stopped ?? r.results.map((x) => x.value).join(", ");
};

describe("the simulator runs C++ like a compiler does", () => {
  // What these print was recorded from the programs compiled with clang.
  const programs = JSON.parse(readFileSync(new URL("./fixtures/sim-cpp.json", import.meta.url), "utf8")) as { name: string; code: string; output: string }[];
  it.each(programs)("$name", ({ code, output }) => {
    const r = run(source("cpp", code, "int run() { return main(); }"));
    expect(r.stopped).toBeUndefined();
    expect(r.output).toBe(output);
  });

  it("stops where the behaviour is undefined, and says so", () => {
    expect(result("cpp", "int at(int* a, int i) { return a[i]; }", "int run() { int a[3] = {1, 2, 3}; return at(a, 5); }")).toMatch(/out of bounds/);
    expect(result("cpp", "struct N { int v; }; int f(N* n) { return n->v; }", "int run() { return f(nullptr); }")).toMatch(/null/);
  });

  it("sees objects as memory: (float*)&v and *(vec3*)&m.e00", () => {
    const code = "struct V { float x, y; }; struct M { float a, b, c, d; V& second() const { return *((V*)&c); } };\nvoid f(M& m) { ((float*)&m)[1] = 5; m.second().y = 7; }";
    expect(result("cpp", code, "float run() { M m; m.a = m.b = m.c = m.d = 0; f(m); return m.b * 10 + m.d; }")).toBe("57.0");
  });

  it("reads macros, virtual methods, and types named in classes", () => {
    const code = "#define SQ(x) ((x) * (x))\n#define ON\nstruct A { typedef int (*Fn)(int); Fn fn; virtual int id() { return 1; } int twice() { return id() * 2; } };\nstruct B : A { int id() override { return SQ(3); } };\nint f(A& a) {\n#ifdef ON\n  return a.twice();\n#else\n  return 0;\n#endif\n}";
    expect(result("cpp", code, "int run() { B b; return f(b); }")).toBe("18");
  });

  it("minds a field of an unknown type only when something reads it", () => {
    const code = "struct Car { Engine* engine; Sound horn; float speed = 3; };\nfloat f(Car& c) { return c.speed; }\nvoid g(Car& c) { c.horn.play(); }";
    expect(result("cpp", code, "float run() { Car c; return f(c); }")).toBe("3.0");
    expect(simulate(source("cpp", code, "float run() { Car c; g(c); return 0; }"), {})).toMatchObject({ ok: false, missing: ["Sound"] });
  });
});

describe("the simulator runs JavaScript like node does", () => {
  const programs: Record<string, string> = {
 basic: "function f(a,b){return a/b|0} let o={x:1,y:{z:2}}; const {x,y:{z}}=o; console.log(f(7,2), x+z, 7%3, -7%3, 1/3, `a${x}b`, [1,2,3].map(v=>v*2).join('-'), '5'*2, '5'+2); let s=0; for(const v of [1,2,3]) s+=v; for(const k in o) console.log(k); console.log(s, typeof s, null ?? 4, o?.q?.r); ",
 cls: "class A{ #n=1; static c=0; constructor(v=2){this.v=v; A.c++;} get dbl(){return this.v*2} inc(){this.#n++; return this.#n} } class B extends A{ constructor(){super(5); this.k=[...[1,2],3]} inc(){return super.inc()+100} } const b=new B(); console.log(b.dbl,b.inc(),A.c,b.k.length,b instanceof A); const m=new Map([['a',1]]); m.set('b',2); let t=''; for(const [k,v] of m) t+=k+v; console.log(t, m.size, [3,1,2].sort((a,b)=>a-b).join(), [10,9,1].sort().join()); const st=new Set([1,1,2]); console.log(st.size, [1,2,3,4].filter(x=>x%2).reduce((a,b)=>a+b,0));",
 clos: "const mk=()=>{let n=0; return ()=>++n}; const c=mk(); c(); c(); console.log(c()); let a=[5,2,4,1]; for(let i=1;i<a.length;i++){const k=a[i];let j=i-1;while(j>=0&&a[j]>k){a[j+1]=a[j];j--} a[j+1]=k} console.log(a.join(' ')); try{ null.x }catch(e){console.log('caught')} try{throw new Error('boo')}catch(e){console.log(e.message)} finally{console.log('fin')} [a[0],a[1]]=[a[1],a[0]]; console.log(a[0],a[1]); switch(3){case 1:console.log('no');case 3:console.log('three');case 4:console.log('fall');break;default:console.log('no')} console.log((1<<31)>>>0, ~5, 0.1+0.2, 5..toFixed(2), Math.max(1,7,3), parseInt('42px'), isNaN(NaN));",
};
  it.each(Object.entries(programs))("%s", (_, code) => {
    let want = "";
    new Function("console", code)({ log: (...a: unknown[]) => (want += `${a.map(String).join(" ")}\n`) });
    const r = run(source("js", "", `function run() { ${code} }`));
    expect(r.stopped).toBeUndefined();
    expect(r.output).toBe(want);
  });
});

describe("each language keeps its own rules", () => {
  it("divides, overflows and compares its own way", () => {
    expect(result("csharp", "class A { public static int F(int a, int b) { return a / b; } }", "int run() { return A.F(-7, 2); }")).toBe("-3");
    expect(result("csharp", "class A { public static int F(int a, int b) { return a / b; } }", "int run() { return A.F(1, 0); }")).toMatch(/zero/i);
    expect(result("java", "class A { static int f(int a) { return a + 1; } }", "int run() { return A.f(2147483647); }")).toBe("-2147483648");
    expect(result("js", "function f(a, b) { return a / b; }", "function run() { return f(-7, 2); }")).toBe("-3.5");
    expect(result("python", "", "float run() { return -7 / 2; }")).toBe("-3.5");
    expect(result("python", "", "int run() { return -7 % 3; }")).toBe("2");
  });

  it("copies a C# struct and shares a class", () => {
    const code = "struct P { public int x; } class Q { public int x; }\nclass A { public static int F() { P p = new P(); P q = p; q.x = 5; Q r = new Q(); Q s = r; s.x = 5; return p.x * 10 + r.x; } }";
    expect(result("csharp", code, "int run() { return A.F(); }")).toBe("5");
  });
});

describe("the steps", () => {
  const code = "int clampAdd(int a, int b) {\n  int s = a + b;\n  if (s > 10)\n    s = 10;\n  return s;\n}";
  it("are the lines that ran, with what each worked out and the variables before it", () => {
    const r = run(source("cpp", code, "int run(int a) { return clampAdd(a, 4); }"), { a: 9 });
    expect(r.steps.map((s) => [s.line, s.note])).toEqual([
      [2, "s = 9 + 4 → 13"],
      [3, "13 > 10 → true"],
      [4, "s = 10"],
      [5, "returns 10"],
    ]);
    expect(r.steps[1].vars.map((v) => `${v.name}=${v.value}`)).toEqual(["a=9", "b=4", "s=13"]);
  });

  it("warn about what the language does quietly", () => {
    const r = run(source("cpp", "int cut(float f) {\n  int i = f;\n  return i;\n}", "int run() { return cut(2.75f); }"));
    expect(r.steps[0].warn?.[0]).toMatch(/loses its fraction/);
  });

  it("show the reference bug that a JavaScript port would hide", () => {
    const sort = "template<typename T> void sort(T* arr, int n) {\n  for (int i = 1; i < n; i++) {\n    T& key = arr[i];\n    int j = i - 1;\n    while (j >= 0 && arr[j] > key) {\n      arr[j + 1] = arr[j];\n      j--;\n    }\n    arr[j + 1] = key;\n  }\n}";
    const setup = "vector<int> run(vector<int> items) { sort(items.data(), items.size()); return items; }";
    expect(run(source("cpp", sort, setup), { items: [5, 2, 4, 1] }).results[0].value).toBe("[5, 5, 5, 5]");
    expect(run(source("cpp", sort.replace("T& key", "T key"), setup), { items: [5, 2, 4, 1] }).results[0].value).toBe("[1, 2, 4, 5]");
  });

  it("stay short when a variable is a big object", () => {
    const fields = Array.from({ length: 60 }, (_, i) => `float field${i};`).join(" ");
    const r = run(source("cpp", `struct Car { ${fields} };\nfloat f(Car& c) {\n  c.field3 = 2;\n  return c.field3;\n}`, "float run() { Car c; return f(c); }"));
    expect(Math.max(...r.steps.flatMap((s) => s.vars.map((v) => v.value.length)))).toBeLessThan(400);
  });

  it("end a loop that never ends", () => {
    const r = simulate(source("cpp", "void f() {\n  while (true) {}\n}", "int run() { f(); return 0; }"), {}, 200);
    expect(r.ok && r.stopped).toMatch(/ran too long/);
  });

  it("aren't kept for a plot, which only wants the numbers", () => {
    const src = source("cpp", code, "int run(int a) { return clampAdd(a, 4); }");
    expect(simulateMany(src, [{ a: 1 }, { a: 2 }, { a: 50 }]).map((r) => r.out)).toEqual([{ result: 5 }, { result: 6 }, { result: 10 }]);
  });
});

describe("the AI's setup", () => {
  it("is code with a few comment lines", () => {
    const r = readSetup("```cpp\n// title: Grip\nfloat run(float v, bool wet) { return grip(v, wet); }\n// range: v 0..300 step 5 km/h\n// example: Wet | slides early | 120, true\n// plot: Grip against speed | drops off | v -> result | wet\n// note: no tyres\n```");
    if ("error" in r) throw new Error(r.error);
    expect(r.setup).toMatchObject({ title: "Grip", notes: ["no tyres"], plots: [{ title: "Grip against speed", why: "drops off", x: "v", ys: ["result"], compare: "wet" }] });
    expect(r.setup.code).toContain("float run(float v, bool wet)");
    expect(r.setup.examples).toHaveLength(1);
  });

  it("is refused without code", () => {
    expect(readSetup("This only sets a flag.")).toHaveProperty("error");
  });
});

describe("the repository's own definitions", () => {
  const files: Record<string, string> = {
    "src/car.cpp": "#include \"vec.h\"\nfloat speedOf(const Car& c) {\n  return c.v.length() * SCALE;\n}\n",
    "src/vec.h": "#pragma once\nstruct Vec {\n  float x, y;\n  Vec(float x, float y) : x(x), y(y) {}\n  float length() const { return sqrtf(x * x + y * y); }\n  float unused() const {\n    return somethingElse(x);\n  }\n};\n",
    "src/car.h": "struct Base { int id = 1; };\nstruct Car : Base {\n  Vec v;\n  Car(Vec v) : v(v) {}\n};\nstatic const float SCALE = 2.0f;\nstatic Car cars[4];\nvoid notNeeded() {}\n",
  };
  const finder: CodeFinder = {
    grep: async (pattern) => Object.keys(files).filter((p) => files[p].split("\n").some((l) => new RegExp(pattern.replace(/\[\[:space:\]\]/g, "\\s").replace(/\[:space:\]/g, "\\s")).test(l))),
    read: async (path) => files[path],
  };
  const selected = { path: "src/car.cpp", startLine: 2, endLine: 4, code: files["src/car.cpp"].split("\n").slice(1, 4).join("\n"), file: files["src/car.cpp"] };
  const setup = { title: "", code: "float run(float x) { Car c(Vec(x, 4)); return speedOf(c); }", uses: [], lines: new Map(), ranges: new Map(), examples: [], plots: [], notes: [] };

  it("are outlined for the AI, so it needn't look them up", async () => {
    const uses = await usedDefinitions(studiedSource(selected, 32), new Definitions(finder, selected.path));
    expect(uses.classes[0]).toBe("Car : Base { Vec v; Car(Vec v) }");
    expect(uses.names).toContain("SCALE");
  });

  it("are found and loaded by name, and only what's used is kept", async () => {
    const studied = studiedSource(selected, 32);
    const read = readSetup(`\`\`\`cpp\n${setup.code}\n// example: Three four five | a triangle | 3\n\`\`\``);
    if ("error" in read) throw new Error(read.error);
    const built = await buildSimulation(studied, read.setup, new Definitions(finder, selected.path), finder);
    if ("error" in built) throw new Error(built.error);
    expect(built.sim.runs[0]).toMatchObject({ ok: true, results: [{ name: "result", value: "10.0" }] });
    const kept = built.sim.src.sources.map((s) => s.text).join("\n");
    expect(kept).toContain("float length()");
    expect(kept).not.toContain("somethingElse");
    expect(kept).not.toContain("notNeeded");
    expect(prune(built.sim.src).sources.length).toBeGreaterThan(0);
  });

  it("finds an array declared at the top level", async () => {
    expect((await new Definitions(finder, selected.path).find("cars"))?.path).toBe("src/car.h");
  });

  it("says what's wrong when the setup can't run", async () => {
    const read = readSetup("```cpp\nfloat run() { return nothingLikeIt(1); }\n// example: A | b |\n```");
    if ("error" in read) throw new Error(read.error);
    expect(await buildSimulation(studiedSource(selected, 32), read.setup, new Definitions(finder, selected.path), finder)).toMatchObject({ error: expect.stringContaining("nothingLikeIt") });
  });
});

describe("containers", () => {
  it("compare by their contents in C++ and Python, plain arrays by address", () => {
    const eq = (setup: string) => result("cpp", "", setup);
    expect(eq("bool run() { std::vector<int> a = {1, 2}, b = {1, 2}; return a == b; }")).toBe("true");
    expect(eq("bool run() { std::vector<std::vector<int>> a = {{1}, {2, 3}}, b = a; b[1].push_back(4); return a == b; }")).toBe("false");
    expect(eq("bool run() { std::map<int, float> a, b; a[1] = 2; b[1] = 3; return a == b; }")).toBe("false");
    expect(eq("bool run() { int a[2] = {1, 2}, b[2] = {1, 2}; return a == b; }")).toBe("false");
    expect(result("csharp", "", "bool run() { int[] a = {1, 2}; int[] b = {1, 2}; return a == b; }")).toBe("false");
  });

  it("with a project's own class of the same name use the project's", () => {
    const r = run(source("cpp", "float f() {\n  Vec v(3, 4);\n  return 1;\n}", "float run() { return f(); }"));
    expect(r.assumed).toContain("Vec"); // so the repository is searched for it
  });
});

describe("the simulator runs shaders", () => {
  const shader = (code: string, setup: string) => result("shader", code, setup).replace(/[{}]|\b[xyzw]: |\.0\b/g, "");

  it("with inputs, uniforms, textures and several outputs", () => {
    const code = "precision highp float;\nlayout(location = 0) out vec4 color;\nflat in int side;\nin vec2 uv;\nuniform sampler2D tex;\nuniform Light { vec3 sun; float power; };\nuniform Fog { float far; } fog;\n{-{ ./noise.frag }-}\nvoid main() {\n  vec4 c = texture(tex, uv * 2.0);\n  color = vec4(c.rgb * power + sun, side) / fog.far;\n}";
    const setup = "vec4 ramp(vec2 p) { return vec4(p, 0, 1); }\nvec4 run() { uv = vec2(0.25, 0.5); side = 4; tex = ramp; sun = vec3(1, 2, 3); power = 2.0; fog.far = 2.0; main(); return color; }";
    expect(shader(code, setup)).toBe("1, 2, 1.5, 2");
  });

  it("with vectors built from vectors, swizzles written to, and scalars on the left", () => {
    expect(shader("vec4 f() { vec4 v = vec4(vec2(1, 2), 3.0, 4.0); v.xz = v.zx * 10.0; v.a = 7.0; v.rg += 1.0; return 1.0 - v; }", "vec4 run() { return f(); }")).toBe("-30, -2, -9, -6");
  });

  it("with matrices stored by column", () => {
    const m = "mat2 m = mat2(1.0, 2.0, 3.0, 4.0);";
    expect(shader(`vec2 f() { ${m} return m * vec2(1, 10); }`, "vec2 run() { return f(); }")).toBe("31, 42");
    expect(shader(`vec2 f() { ${m} vec2 v = vec2(1, 10); v *= m; return v; }`, "vec2 run() { return f(); }")).toBe("21, 43");
    expect(shader(`vec2 f() { ${m} return (inverse(m) * m * transpose(m))[1]; }`, "vec2 run() { return f(); }")).toBe("2, 4");
    expect(shader("vec3 f() { mat4 t = mat4(1.0); t[3] = vec4(5, 6, 7, 1); return (t * vec4(1, 1, 1, 1)).xyz + mat3(t)[0]; }", "vec3 run() { return f(); }")).toBe("7, 7, 8");
  });

  it("with mod, atan of two, comparisons, array constructors and discard", () => {
    expect(shader("float f(const in vec2 p) { float a[2] = float[](mod(-1.0, 3.0), atan(1.0, -1.0)); return any(lessThan(p, vec2(0.0))) ? a[0] : a[1]; }", "vec2 run() { return vec2(f(vec2(1, -1)), f(vec2(1))); }")).toBe("2, 2.356194");
    expect(shader("void f() {\n  discard;\n}", "int run() { f(); return 1; }")).toMatch(/discard/);
  });
});

describe("calls in the studied code", () => {
  const code = "float f(float x) {\n  float h = height(x);\n  h += map.sample(h, 2);\n  log(h);\n  return h + dbl(x);\n}\nfloat dbl(float v) {\n  float r = v * 2;\n  return r;\n}";
  const run = (returns: string, inputs = { x: 5, bonus: 100 }) => {
    const read = readSetup(`\`\`\`cpp\nfloat run(float x, float bonus) { return f(x); }\n// returns: ${returns.split("\n").join("\n// returns: ")}\n// example: A | b | 1, 2\n\`\`\``);
    if (!("setup" in read)) throw new Error(read.error);
    const r = simulate({ family: "c", longBits: 32, sources: [{ path: "a.cpp", text: code, firstLine: 1 }], setup: read.setup.code, path: "a.cpp", startLine: 1, endLine: 6, returns: read.setup.returns }, inputs);
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  it("return what the AI suggested, from their parameters and run's inputs, and aren't run", () => {
    const r = run("world::height | x + 1\nmap.sample(p, n) | bonus\nlog | void");
    expect(r.results[0].num).toBe(6 + 100 + 10);
  });

  it("can give one value call by call", () => {
    expect(run("height | 1\nmap.sample | 2\nlog | void\ndbl | 7; 8").results[0].num).toBe(10);
  });

  it("without a suggestion run as they are, and only the studied lines are steps", () => {
    expect(run("height | 1\nsample | 2\nlog | void").steps.map((s) => s.line)).toEqual([2, 3, 4, 5]);
  });
});

describe("a table the program fills when it starts", () => {
  it("is filled before the code runs", async () => {
    const files: Record<string, string> = {
      "wave.cpp": "float wave(int i) {\n  return lookup(i) * 2;\n}",
      "table.h": "extern float* table;\ninline float lookup(int i) { return table[i]; }",
      "table.cpp": "float* table = NULL;\nvoid fill_table() {\n  table = new float[4];\n  for (int i = 0; i < 4; i++) table[i] = i * 10;\n}",
    };
    const finder: CodeFinder = { grep: async (p) => Object.keys(files).filter((f) => files[f].split("\n").some((l) => new RegExp(p.replace(/\[\[:space:\]\]/g, "\\s")).test(l))), read: async (p) => files[p] };
    const studied = studiedSource({ path: "wave.cpp", startLine: 1, endLine: 3, code: files["wave.cpp"], file: files["wave.cpp"] }, 32);
    const read = readSetup("```cpp\n// title: T\nfloat run(int i) { return wave(i); }\n// example: A | b | 3\n```");
    if (!("setup" in read)) throw new Error(read.error);
    const built = await buildSimulation(studied, read.setup, new Definitions(finder, "wave.cpp"), finder);
    if ("error" in built) throw new Error(built.error);
    expect(built.sim.runs[0]).toMatchObject({ ok: true, results: [{ value: "60.0" }] });
    // One saved before this worked crashed every time: opening it builds it again.
    const code = { path: "wave.cpp", startLine: 1, endLine: 3, code: files["wave.cpp"], scope: "method" as const };
    const good = simSpec(read.setup, built.sim, "T");
    const broken = { ...good, sim: { ...good.sim, setup: read.setup.code } };
    expect([alwaysStops(good), alwaysStops(broken)]).toEqual([false, true]);
    const again = (await rebuildPlayground(broken, code, finder))!;
    expect(alwaysStops(again)).toBe(false);
    expect(again.examples[0].expected).toBe("60.0");
    // The steps start at the studied code, not in the table's loop.
    const first = built.sim.runs[0];
    expect(first.ok && first.steps[0]).toMatchObject({ path: "wave.cpp", line: 2 });
  });
});
