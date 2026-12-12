/** Finding explained code in a file as it is now. No VS Code imports. */

const norm = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd());

/**
 * Whether `want` is at line `at` (0-based) of `have`. VS Code's range of a method starts after its indentation (or after
 * `const`) and can end before a `;`, so the first line may have more before it, and the last one more after it.
 */
function holdsAt(have: string[], at: number, want: string[]): boolean {
  const last = want.length - 1;
  if (at < 0 || at + last >= have.length) return false;
  if (!last) return want[0] ? have[at].includes(want[0]) : !have[at];
  return want.every((l, i) => (i === 0 ? have[at].endsWith(l) : i === last ? have[at + i].startsWith(l) : have[at + i] === l));
}

/** Whether `fileText` still has `code` at `startLine` (1-based), ignoring line endings and trailing spaces. */
export const holdsCode = (fileText: string, startLine: number, code: string): boolean => holdsAt(norm(fileText), startLine - 1, norm(code));

/** How many lines `code` moved from `startLine` in `fileText`: 0 when it's still there, undefined when it changed or is gone. */
export function movedBy(fileText: string, startLine: number, code: string): number | undefined {
  const want = norm(code);
  const have = norm(fileText);
  if (holdsAt(have, startLine - 1, want)) return 0;
  let best: number | undefined;
  for (let at = 0; at + want.length <= have.length; at++) {
    const by = at - (startLine - 1);
    if ((best === undefined || Math.abs(by) < Math.abs(best)) && holdsAt(have, at, want)) best = by;
  }
  return best;
}
