// Bundles the extension and the MCP server it ships, and copies KaTeX's stylesheet and fonts for the answer panel.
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

const katexDist = join(dirname(require.resolve("katex/package.json")), "dist");
mkdirSync("dist/katex", { recursive: true });
cpSync(join(katexDist, "katex.min.css"), "dist/katex/katex.min.css");
cpSync(join(katexDist, "fonts"), "dist/katex/fonts", { recursive: true });
// Mermaid draws the UML diagrams in the answer panel.
const mermaidDist = join(dirname(require.resolve("mermaid/package.json")), "dist");
mkdirSync("dist/mermaid", { recursive: true });
cpSync(join(mermaidDist, "mermaid.min.js"), "dist/mermaid/mermaid.min.js");
console.log("built dist/extension.js, dist/mcp.mjs, dist/katex, dist/mermaid");
