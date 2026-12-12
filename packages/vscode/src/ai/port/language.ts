/** The language a file is written in, from its extension (review diffs have no language mode). */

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

/** The file extensions of the languages that can define each other's names: C and C++ together, the others alone. */
export function kinExtensions(path: string): string[] {
  const c = (f?: string) => (f === "c" ? "cpp" : f);
  const family = c(languageOf(path)?.family);
  return Object.keys(BY_EXT).filter((e) => c(BY_EXT[e].family) === family);
}

/** The language of `path`, from its extension; undefined when it isn't one CodeStudy knows. */
export function languageOf(path: string): Language | undefined {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext ? BY_EXT[ext] : undefined;
}
