/**
 * What shader languages have that others don't: samplers, matrices, `gl_…` variables, vectors built from vectors
 * (`vec4(v.xyz, 1.0)`). Used only for shader files. No VS Code imports.
 */
import type { Native } from "./builtins.js";
import type { Interp } from "./interp.js";
import type { Token } from "./lexer.js";
import { basicType, BOOL, Cell, copyVal, FLOAT, INT, isNum, Obj, Stop, UNDEF, Unsupported, type SimType, type Val } from "./values.js";

/** A texture: opaque to the shader. The setup gives it a colour, or a function of the coordinates. */
export const SAMPLER = /^[iu]?(sampler|image|texture|Texture|RWTexture)([123]D|Cube|Buffer)\w*$/;
export const MATRIX = /^mat([234])$/;

const GL: Record<string, string> = {
  gl_FragCoord: "vec4", gl_Position: "vec4", gl_FragColor: "vec4", gl_PointCoord: "vec2", gl_FragDepth: "float", gl_PointSize: "float", gl_FrontFacing: "bool",
  gl_VertexID: "int", gl_InstanceID: "int", gl_VertexIndex: "int", gl_InstanceIndex: "int", gl_PrimitiveID: "int", gl_Layer: "int",
  gl_GlobalInvocationID: "uvec3", gl_LocalInvocationID: "uvec3", gl_WorkGroupID: "uvec3", gl_NumWorkGroups: "uvec3", gl_LocalInvocationIndex: "uint",
};

/** The declarations the shader's own language brings, for the names it uses and doesn't define. */
export function shaderPrelude(toks: Token[][], defined: (name: string) => boolean): string {
  const used = new Set(toks.flat().filter((t) => t.k === "id").map((t) => t.v));
  const gl = [...used].filter((n) => GL[n] && !defined(n)).map((n) => `${GL[n]} ${n};`);
  const mats = [2, 3, 4].filter((n) => used.has(`mat${n}`) && !defined(`mat${n}`)).map(matrix);
  return [...gl, ...mats].join("\n");
}

/** A square matrix: columns, as in GLSL. Its constructors are `build`. */
function matrix(n: number): string {
  const [m, v] = [`mat${n}`, `vec${n}`];
  const c = Array.from({ length: n }, (_, i) => `c${i}`);
  const each = (f: (c: string, i: number) => string, sep = ", ") => c.map(f).join(sep);
  return `struct ${m} { ${v} ${c.join(", ")};
    ${v}& operator[](int i) { return ${c.slice(0, -1).map((x, i) => `i == ${i} ? ${x} : `).join("")}${c[n - 1]}; }
    ${v} operator*(const ${v}& b) const { return ${each((x, i) => `${x} * b.${"xyzw"[i]}`, " + ")}; }
    ${m} operator*(const ${m}& b) const { return ${m}(${each((x) => `*this * b.${x}`)}); }
    ${m} operator*(float s) const { return ${m}(${each((x) => `${x} * s`)}); }
    ${m} operator/(float s) const { return ${m}(${each((x) => `${x} / s`)}); }
    ${m} operator+(const ${m}& b) const { return ${m}(${each((x) => `${x} + b.${x}`)}); }
    ${m} operator-(const ${m}& b) const { return ${m}(${each((x) => `${x} - b.${x}`)}); }
  };
  ${v} operator*(const ${v}& a, const ${m}& b) { return ${v}(${each((x) => `dot(a, b.${x})`)}); }
  ${m} operator*(float s, const ${m}& a) { return a * s; }`;
}

/** Every number in a value, a matrix column by column. */
function flat(sim: Interp, v: Val): Val[] {
  return v.v instanceof Obj ? [...v.v.fields.values()].flatMap((c) => flat(sim, sim.read(c))) : [v];
}

/** `vec4(v.xyz, 1.0)`, `vec3(m[1])`, `mat3(m)`, `mat4(1.0)`: a vector or matrix filled from whatever it's given. */
export function build(sim: Interp, t: SimType & { k: "class" }, args: Cell[], into: Cell[], elem: SimType): void {
  const name = t.cls!.name;
  const given = args.map((a) => sim.read(a));
  const to = (c: Cell, v: Val) => (c.val = sim.convert(v, elem, true));
  const size = Number(MATRIX.exec(name)?.[1] ?? 0);
  const one = given.length === 1 ? given[0] : undefined;
  const from = one?.v instanceof Obj ? Number(MATRIX.exec(one.v.cls?.name ?? "")?.[1] ?? 0) : 0;
  const parts = given.flatMap((v) => flat(sim, v));
  into.forEach((c, i) => {
    const [col, row] = [Math.floor(i / (size || 1)), i % (size || 1)];
    const diagonal = sim.num(col === row ? 1 : 0);
    if (size && from) to(c, col < from && row < from ? parts[col * from + row] : diagonal);
    else if (size && parts.length === 1) to(c, col === row ? parts[0] : sim.num(0));
    else if (!parts[i] && parts.length !== 1) throw new Unsupported(`${name} needs ${into.length} values, not ${parts.length}`);
    else to(c, parts[i] ?? parts[0]);
  });
}

const real = (v: number): Val => ({ t: FLOAT, v: Math.fround(v) });
const nums = (sim: Interp, c: Cell) => flat(sim, sim.read(c)).map((v) => Number(v.v));
/** A vector or matrix like `name`, or a float for one number. */
const make = (sim: Interp, name: string, values: Val[]): Val => {
  if (values.length === 1) return values[0];
  if (!MATRIX.test(name)) sim.addVector(name);
  return sim.construct({ k: "class", cls: sim.program.classes.get(name) }, values.map((v) => new Cell(v)));
};
const like = (sim: Interp, c: Cell, f: (x: number, i: number) => number): Val => {
  const v = sim.read(c);
  return make(sim, v.v instanceof Obj ? v.v.cls!.name : "float", nums(sim, c).map((x, i) => real(f(x, i))));
};

const sample: Native = {
  run: (sim, [s, at]) => {
    const v = sim.read(s);
    if (v.t.k === "fn") return sim.callValue(v, [at]);
    if (v.v instanceof Obj || isNum(v.t)) return copyVal(v, sim.sem);
    sim.warn("this texture has no value: it reads (0, 0, 0, 1)");
    return make(sim, "vec4", [0, 0, 0, 1].map(real));
  },
};
const compare = (f: (a: number, b: number) => boolean): Native => ({
  run: (sim, [a, b]) => {
    const [x, y] = [nums(sim, a), nums(sim, b)];
    return make(sim, `bvec${x.length}`, x.map((p, i): Val => ({ t: BOOL, v: f(p, y[i]) })));
  },
});
const gather = (f: (x: number[]) => boolean): Native => ({ run: (sim, [a]) => sim.bool(f(nums(sim, a))) });
const slope: Native = {
  run: (sim, [a]) => {
    sim.assumed.add("dFdx, dFdy and fwidth are 0: one pixel runs, without its neighbours");
    return like(sim, a, () => 0);
  },
};
const size: Native = {
  run: (sim) => {
    sim.assumed.add("textures are taken to be 1024 x 1024");
    return make(sim, "ivec2", [sim.num(1024), sim.num(1024)]);
  },
};
const order = (sim: Interp, c: Cell) => Number(MATRIX.exec((sim.read(c).v as Obj)?.cls?.name ?? "")?.[1] ?? 0);

function determinant(m: number[], n: number): number {
  if (n === 1) return m[0];
  let d = 0;
  for (let c = 0; c < n; c++) d += (c % 2 ? -1 : 1) * m[c * n] * determinant(minor(m, n, c, 0), n - 1);
  return d;
}
const minor = (m: number[], n: number, col: number, row: number) => m.filter((_, i) => Math.floor(i / n) !== col && i % n !== row);

/** Bits of a number seen as another type. */
const bits = (write: "Float32" | "Int32" | "Uint32", read: "Float32" | "Int32" | "Uint32", t: SimType): Native => ({
  each: true,
  run: (sim, [a]) => {
    const b = new DataView(new ArrayBuffer(4));
    b[`set${write}`](0, Number(sim.read(a).v));
    return { t, v: b[`get${read}`](0) };
  },
});
const UINT = basicType("uint", "shader", 32)!;

/** Functions only shaders have. */
export const SHADER: Record<string, Native> = Object.assign(Object.create(null), {
  ...Object.fromEntries("texture texture2D texture3D textureCube textureLod texture2DLod textureGrad textureProj texelFetch texture2DArray textureOffset textureLodOffset imageLoad".split(" ").map((n) => [n, sample])),
  mod: { each: true, run: (sim, args) => { const [x, y] = args.map((a) => Number(sim.read(a).v)); return real(x - y * Math.floor(x / y)); } },
  textureSize: size, imageSize: size,
  imageStore: { run: (sim, args) => {
    sim.output += `imageStore at (${nums(sim, args[1]).join(", ")}): (${nums(sim, args[2]).map((x) => Number(x.toPrecision(6))).join(", ")})\n`;
    return UNDEF;
  } },
  dFdx: slope, dFdy: slope, fwidth: slope, dFdxFine: slope, dFdyFine: slope, dFdxCoarse: slope, dFdyCoarse: slope,
  lessThan: compare((a, b) => a < b), lessThanEqual: compare((a, b) => a <= b), greaterThan: compare((a, b) => a > b), greaterThanEqual: compare((a, b) => a >= b),
  equal: compare((a, b) => a === b), notEqual: compare((a, b) => a !== b),
  any: gather((x) => x.some(Boolean)), all: gather((x) => x.every(Boolean)),
  not: { run: (sim, [a]) => { const x = nums(sim, a); return make(sim, `bvec${x.length}`, x.map((v): Val => ({ t: BOOL, v: !v }))); } },
  transpose: { run: (sim, [a]) => { const [m, n] = [nums(sim, a), order(sim, a)]; return like(sim, a, (_, i) => m[(i % n) * n + Math.floor(i / n)]); } },
  determinant: { run: (sim, [a]) => real(determinant(nums(sim, a), order(sim, a))) },
  inverse: { run: (sim, [a]) => {
    const [m, n] = [nums(sim, a), order(sim, a)];
    const d = determinant(m, n);
    if (!d) sim.warn("this matrix has no inverse (its determinant is 0)");
    return like(sim, a, (_, i) => { const [c, r] = [Math.floor(i / n), i % n]; return (((c + r) % 2 ? -1 : 1) * determinant(minor(m, n, r, c), n - 1)) / d; });
  } },
  matrixCompMult: { run: (sim, [a, b]) => { const m = nums(sim, b); return like(sim, a, (x, i) => x * m[i]); } },
  outerProduct: { run: (sim, [a, b]) => { const [x, y] = [nums(sim, a), nums(sim, b)]; return make(sim, `mat${x.length}`, y.flatMap((q) => x.map((p) => real(p * q)))); } },
  refract: { run: (sim, [i, n, e]) => {
    const [x, y, eta] = [nums(sim, i), nums(sim, n), nums(sim, e)[0]];
    const d = x.reduce((s, p, j) => s + p * y[j], 0);
    const k = 1 - eta * eta * (1 - d * d);
    return like(sim, i, (p, j) => (k < 0 ? 0 : eta * p - (eta * d + Math.sqrt(k)) * y[j]));
  } },
  faceforward: { run: (sim, [n, i, r]) => { const [x, y] = [nums(sim, i), nums(sim, r)]; const d = x.reduce((s, p, j) => s + p * y[j], 0); return like(sim, n, (p) => (d < 0 ? p : -p)); } },
  floatBitsToUint: bits("Float32", "Uint32", UINT), floatBitsToInt: bits("Float32", "Int32", INT), uintBitsToFloat: bits("Uint32", "Float32", FLOAT), intBitsToFloat: bits("Int32", "Float32", FLOAT),
  ...Object.fromEntries("barrier memoryBarrier memoryBarrierImage memoryBarrierShared groupMemoryBarrier EmitVertex EndPrimitive".split(" ").map((n) => [n, { run: () => UNDEF }])),
} satisfies Record<string, Native>);

/** `discard;` is read as a name. */
export const discarded = () => new Stop("discard: this pixel isn't drawn");
