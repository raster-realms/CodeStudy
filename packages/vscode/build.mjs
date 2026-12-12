// Bundles the extension and the MCP server it ships, and copies the answer panel's KaTeX and Mermaid assets.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

await build({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  sourcemap: true,
  outfile: "dist/extension.js",
  // Exported web pages link the KaTeX stylesheet of the same version the panel uses.
  define: { __KATEX_VERSION__: JSON.stringify(require("katex/package.json").version) },
});

// The simulator behind the Playground and Plot, for the answer page: window.CodeStudySim.
await build({
  entryPoints: ["src/ai/playground/sim/simulate.ts"],
  bundle: true,
  minify: true,
  keepNames: true,
  format: "iife",
  globalName: "CodeStudySim",
  target: "es2022",
  outfile: "dist/sim.js",
});

// The MCP server runs as its own process (started by Claude Code), with VS Code's runtime acting as Node.
await build({
  entryPoints: ["../mcp/src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  sourcemap: true,
  outfile: "dist/mcp.mjs",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

// The answer panel's assets: KaTeX (math) and Mermaid (UML diagrams), copied from each package's dist folder.
function copyAssets(pkg, files) {
  const from = join(dirname(require.resolve(`${pkg}/package.json`)), "dist");
  mkdirSync(`dist/${pkg}`, { recursive: true });
  for (const f of files) cpSync(join(from, f), `dist/${pkg}/${f}`, { recursive: true });
}
copyAssets("katex", ["katex.min.css", "fonts"]);
copyAssets("mermaid", ["mermaid.min.js"]);
console.log("built dist/extension.js, dist/sim.js, dist/mcp.mjs, dist/katex, dist/mermaid");
