/** Cleaning up a `path:line` reference from an answer (see citations.ts). No VS Code imports. */

/** The path as written, cleaned: forward slashes, no "./" or "…/" in front, relative to `root` if it was absolute. */
export function citedPath(raw: string, root: string): string {
  let p = raw.trim().replace(/\\/g, "/").replace(/^(?:\.\/|…\/|\.\.\.\/)+/, "");
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
  if (p.toLowerCase().startsWith(base.toLowerCase())) p = p.slice(base.length);
  return p;
}
