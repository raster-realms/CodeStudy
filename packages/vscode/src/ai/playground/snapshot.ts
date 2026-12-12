/** Finding explained code in a file as it is now. No VS Code imports. */

const norm = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());

/** Whether `fileText` still has `code` at `startLine` (1-based), ignoring line endings and trailing spaces. */
export function holdsCode(fileText: string, startLine: number, code: string): boolean {
  const want = norm(code);
  const have = norm(fileText).slice(startLine - 1, startLine - 1 + want.length);
  return have.length === want.length && have.every((l, i) => l === want[i]);
}

/** How many lines `code` moved from `startLine` in `fileText`: 0 when it's still there, undefined when it changed or is gone. */
export function movedBy(fileText: string, startLine: number, code: string): number | undefined {
  if (holdsCode(fileText, startLine, code)) return 0;
  const want = norm(code);
  const have = norm(fileText);
  let best: number | undefined;
  for (let at = 0; at + want.length <= have.length; at++) {
    const by = at - (startLine - 1);
    if ((best === undefined || Math.abs(by) < Math.abs(best)) && want.every((l, i) => l === have[at + i])) best = by;
  }
  return best;
}
