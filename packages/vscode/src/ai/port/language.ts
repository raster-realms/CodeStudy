/**
 * The language a file is written in, from its extension (review diffs have no language mode), and what a JavaScript
 * port of it has to do to behave like the original: integer division, overflow, float precision, value copies…
 */

export interface Language {
  /** A Markdown fence tag, e.g. "cpp". */
  id: string;
  /** How people call it, e.g. "C++". */
  name: string;
  family: "c" | "cpp" | "csharp" | "java" | "go" | "rust" | "swift" | "kotlin" | "python" | "lua" | "shader" | "js" | "other";
}

const BY_EXT: Record<string, Language> = {};
const add = (exts: string, l: Language) => exts.split(" ").forEach((e) => (BY_EXT[e] = l));
add("c", { id: "c", name: "C", family: "c" });
add("h", { id: "cpp", name: "C or C++ (a header)", family: "cpp" });
add("cpp cc cxx c++ hpp hh hxx inl ipp", { id: "cpp", name: "C++", family: "cpp" });
add("cs", { id: "csharp", name: "C#", family: "csharp" });
add("java", { id: "java", name: "Java", family: "java" });
add("kt kts", { id: "kotlin", name: "Kotlin", family: "kotlin" });
add("go", { id: "go", name: "Go", family: "go" });
add("rs", { id: "rust", name: "Rust", family: "rust" });
add("swift", { id: "swift", name: "Swift", family: "swift" });
add("py pyw", { id: "python", name: "Python", family: "python" });
add("lua", { id: "lua", name: "Lua", family: "lua" });
add("glsl vert frag comp geom hlsl fx shader cginc wgsl", { id: "glsl", name: "a shader language (GLSL/HLSL/WGSL)", family: "shader" });
add("gd", { id: "gdscript", name: "GDScript", family: "python" });
add("js mjs cjs jsx", { id: "js", name: "JavaScript", family: "js" });
add("ts mts cts tsx", { id: "ts", name: "TypeScript", family: "js" });

/** The language of `path`, from its extension; undefined when it isn't one CodeStudy knows. */
export function languageOf(path: string): Language | undefined {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext ? BY_EXT[ext] : undefined;
}

/** Typed integers: division truncates, fixed widths wrap. Shared by the C-like languages. */
const TYPED_INTS = `- Integer types: follow each variable's declared type. Integer division truncates toward zero: \`Math.trunc(a / b)\`.
  32-bit ints wrap on overflow: \`(a + b) | 0\`, \`Math.imul(a, b)\`; unsigned 32-bit: \`>>> 0\`. 8/16-bit types wrap
  to their width too. 64-bit integers that can pass 2^53: use BigInt, or say in notes where precision is lost.
- \`float\` (32-bit): round after each operation with \`Math.fround\`; \`double\` is a JavaScript number.
- Integer → float conversions and float → integer casts (which truncate) happen where the original has them.`;

const RULES: Record<Language["family"], string> = {
  c: `${TYPED_INTS}
- Unsigned arithmetic wraps (\`size_t i = 0; i--\` is huge, not -1). \`char\` is a small integer.
- Structs are copied on assignment and when passed by value; pointers alias. Copy objects where the original copies.
- Out-of-bounds access or other undefined behaviour: don't invent a result; stop with an output saying so.`,
  cpp: `${TYPED_INTS}
- Unsigned arithmetic wraps (\`size_t i = 0; i--\` is huge, not -1). \`char\` is a small integer.
- Values (structs, classes, std::vector, std::array, std::string) are copied on assignment and when passed by value;
  references and pointers alias. Copy objects and arrays where the original copies, share them where it references.
- Out-of-bounds access or other undefined behaviour: don't invent a result; stop with an output saying so.`,
  csharp: `${TYPED_INTS}
- Arithmetic is unchecked (wraps) unless the code is in a \`checked\` context, which throws.
- \`struct\`s (Vector3, Quaternion…) are values: copied on assignment and when passed, unless \`ref\`/\`in\`/\`out\`;
  classes and arrays are references. \`Mathf\` works on 32-bit floats.`,
  java: `${TYPED_INTS}
- Arithmetic wraps silently (int 32-bit, long 64-bit); \`char\` is an unsigned 16-bit integer.
- Objects and arrays are references; primitives are copied.`,
  kotlin: `${TYPED_INTS}
- Int is 32-bit and Long 64-bit, and they wrap; data classes are references unless \`.copy()\` is called.`,
  go: `${TYPED_INTS}
- \`int\` is 64-bit; fixed-size ints (int32, uint8…) wrap. Structs and arrays are copied; slices and maps alias.`,
  rust: `${TYPED_INTS}
- Overflow panics in debug builds (the \`wrapping_\`/\`saturating_\` methods don't): show a panic as an error output.
- Values move or copy (\`Copy\` types); \`&mut\` borrows alias. \`usize\` is 64-bit.`,
  swift: `${TYPED_INTS}
- Overflow traps (the \`&+\` operators wrap): show a trap as an error output. Structs and arrays are values (copied).`,
  python: `- \`//\` floors: \`Math.floor(a / b)\`; \`%\` takes the sign of the divisor: \`((a % b) + b) % b\`. \`/\` is always float.
- Integers never overflow: use BigInt if values can pass 2^53. \`round()\` rounds halves to even.
- Lists and objects are references (assignment aliases them); slicing copies. Negative indexes count from the end.`,
  lua: `- Arrays (tables) are 1-based: keep the original's indexes. \`//\` floors, \`%\` takes the sign of the divisor.
- Tables are references.`,
  shader: `- Everything is float math, usually 32-bit (\`Math.fround\`). Port vector types as small arrays or objects, with the
  built-ins as helpers: clamp, mix/lerp, step, smoothstep, saturate, fract, dot, length, normalize.
- Integer division truncates; \`mod\`/\`fmod\` differ (GLSL mod floors, HLSL fmod truncates).`,
  js: `- Port it as written.`,
  other: `- Keep its integer division, overflow, float precision and copy-versus-reference behaviour.`,
};

/** For a port prompt: the language, and how the JavaScript copy has to behave to match it. */
export function portLanguageRules(path: string): string {
  const lang = languageOf(path);
  const name = lang?.name ?? `the language of \`${path}\` (from its extension)`;
  return `- The original is ${name}. The port must behave like it, not like JavaScript:
${RULES[lang?.family ?? "other"]}
- Show values the way ${lang && lang.family !== "other" ? lang.name : "the original"} would (integers without decimals). Note anything the port can't
  match exactly.`;
}
