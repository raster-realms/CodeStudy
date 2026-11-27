/**
 * When the explained code isn't where it was (the file was renamed, or its lines changed since), stepping shows a
 * read-only copy of it instead: the code at its original line numbers, so the steps' lines still match.
 * No VS Code imports.
 */

/** The scheme of those read-only copies (editorStepper.ts serves them). */
export const SNAPSHOT_SCHEME = "codestudy-step";

const norm = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());

/** Whether `fileText` still has `code` at `startLine` (1-based), ignoring line endings and trailing spaces. */
export function holdsCode(fileText: string, startLine: number, code: string): boolean {
  const want = norm(code);
  const have = norm(fileText).slice(startLine - 1, startLine - 1 + want.length);
  return have.length === want.length && have.every((l, i) => l === want[i]);
}

/** The read-only copy's text: blank lines up to `startLine`, then the code, so its line numbers are the original ones. */
export function snapshotText(startLine: number, code: string): string {
  return "\n".repeat(Math.max(0, startLine - 1)) + code.replace(/\r\n?/g, "\n");
}
