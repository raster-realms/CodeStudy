import { Git } from "./git.js";
import { parseChanges, type Change } from "./changes.js";
import { makeComment } from "./threads.js";
import type { Comment, EditSuggestion } from "./types.js";

/** The changes that turn one text into another (git's diff of the two, without context lines). */
export async function textChanges(git: Git, oldText: string, newText: string): Promise<Change[]> {
  const blob = async (text: string) => (await git.run(["hash-object", "-w", "--stdin"], { input: text })).trim();
  const [a, b] = await Promise.all([blob(oldText), blob(newText)]);
  return parseChanges((await git.run(["diff", "-U0", "--no-color", "--no-ext-diff", a, b], { allowFailure: true })) ?? "");
}

/** The thread lines an edit suggestion is anchored to (1-based, inclusive) in a file of `lineCount` lines. */
export function editAnchor(edit: EditSuggestion, lineCount: number): [number, number] {
  if (edit.oldLines.length) return [edit.startLine, edit.startLine + edit.oldLines.length - 1];
  const at = Math.min(Math.max(1, edit.startLine), Math.max(1, lineCount));
  return [at, at];
}

/** A comment suggesting one change, shown as a diff, waiting for approval. */
export function makeEditSuggestion(author: string, change: Change): Comment {
  const edit: EditSuggestion = { startLine: change.oldStart, oldLines: change.oldLines, newLines: change.newLines };
  const diff = [...edit.oldLines.map((l) => `- ${l.replace(/\r$/, "")}`), ...edit.newLines.map((l) => `+ ${l.replace(/\r$/, "")}`)].join("\n");
  const what = !edit.newLines.length ? "remove these lines" : !edit.oldLines.length ? "insert lines" : "change these lines";
  const comment = makeComment(author, "human", `**Suggested edit:** ${what}\n\n\`\`\`diff\n${diff}\n\`\`\``);
  return { ...comment, status: "suggested", edit };
}

/**
 * Where an edit's old lines are in the file as it is now (0-based index of the first line, or for an insertion the
 * index to insert at): at the expected line if they're still there, else their only other occurrence. Null when
 * the lines changed or are ambiguous. Line endings are ignored.
 */
export function locateEdit(lines: string[], edit: EditSuggestion): number | null {
  const norm = (l: string) => l.replace(/\r$/, "");
  const old = edit.oldLines.map(norm);
  if (!old.length) return edit.startLine <= lines.length ? edit.startLine : null;
  const matchesAt = (i: number) => old.every((l, j) => norm(lines[i + j] ?? "\u0000") === l);
  if (matchesAt(edit.startLine - 1)) return edit.startLine - 1;
  const found: number[] = [];
  for (let i = 0; i + old.length <= lines.length; i++) if (matchesAt(i)) found.push(i);
  return found.length === 1 ? found[0] : null;
}
