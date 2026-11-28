/**
 * Checking a cell's references before they're shown: each becomes the full path of a file that exists, or is
 * dropped. The resolver (a VS Code lookup, see citations.ts) is passed in, so this stays testable.
 * No VS Code imports.
 */
import { mapRefs, type Ref, type TypedBlock } from "./blocks.js";

/** Finds the real path for a written path ("sorting.h", "…/routes.h", "src/a.ts"), or undefined. */
export type PathResolver = (path: string) => Promise<string | undefined>;

/**
 * `blocks` with every reference resolved: shorthand (":238", meaning the file of the reference before it) gets that
 * file's path, the path becomes the full one from the repository root, and a reference that names no file is dropped.
 */
export async function resolveRefs(blocks: TypedBlock[], resolve: PathResolver): Promise<TypedBlock[]> {
  // First pass: collect every reference in order, filling in shorthand from the one before.
  const written: Ref[] = [];
  let lastPath = "";
  mapRefs(blocks, (ref) => {
    const m = /^(.*?):(\d+(?:-\d+)?)$/.exec(ref.trim());
    if (!m) {
      written.push(""); // keeps its place, so the second pass lines up; it's dropped there
      return undefined;
    }
    const path = m[1] || lastPath;
    if (path) lastPath = path;
    written.push(path ? `${path}:${m[2]}` : "");
    return ref;
  });
  // Resolve each distinct path once.
  const paths = [...new Set(written.map((r) => r.replace(/:\d+(?:-\d+)?$/, "")).filter(Boolean))];
  const found = new Map(await Promise.all(paths.map(async (p) => [p, await resolve(p)] as const)));
  // Second pass: put the resolved references back, in the same order.
  let i = 0;
  return mapRefs(blocks, () => {
    const r = written[i++] ?? "";
    const m = /^(.*):(\d+(?:-\d+)?)$/.exec(r);
    const real = m && found.get(m[1]);
    return real && m ? `${real}:${m[2]}` : undefined;
  });
}
