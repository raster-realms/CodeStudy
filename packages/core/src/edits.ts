import { Git } from "./git.js";
import { parseChanges, type Change } from "./changes.js";
import { addThread, makeComment } from "./threads.js";
import type { Comment, EditSuggestion, Review, Thread } from "./types.js";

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

/**
 * Several changes to one file as one: the lines from the first change to the last, before and after. Lines between the
 * changes are in both, unchanged. `original` is the file the changes were made to.
 */
export function combineChanges(original: string, changes: Change[]): Change {
  if (changes.length === 1) return changes[0];
  const lines = original.split("\n");
  const sorted = [...changes].sort((x, y) => x.oldStart - y.oldStart);
  // An insertion "after line n" begins at line n + 1 and removes nothing.
  const from = (c: Change) => (c.oldLines.length ? c.oldStart : c.oldStart + 1);
  const to = (c: Change) => (c.oldLines.length ? c.oldStart + c.oldLines.length - 1 : c.oldStart);
  const first = Math.min(...sorted.map(from));
  const last = Math.max(...sorted.map(to));
  const newLines: string[] = [];
  let at = first;
  for (const c of sorted) {
    newLines.push(...lines.slice(at - 1, from(c) - 1), ...c.newLines);
    at = from(c) + c.oldLines.length;
  }
  newLines.push(...lines.slice(at - 1, last));
  const oldLines = lines.slice(first - 1, last);
  return { id: sorted.map((c) => c.id).join("+"), oldStart: first, oldLines, newStart: sorted[0].newStart, newLines };
}

/** An edit as a diff to read: each changed part with a line around it, "…" where unchanged lines are left out. */
export function editDiff(edit: EditSuggestion): string {
  const clean = (l: string) => l.replace(/\r$/, "");
  const old = edit.oldLines.map(clean);
  const now = edit.newLines.map(clean);
  // The unchanged lines at the start and end of both are context; in between, a line-by-line comparison.
  const rows: { mark: " " | "-" | "+"; text: string }[] = [];
  const table = Array.from({ length: old.length + 1 }, () => new Array<number>(now.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = now.length - 1; j >= 0; j--) table[i][j] = old[i] === now[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) rows.push({ mark: " ", text: old[i++] }), j++;
    // Removed lines before the added ones that take their place.
    else if (i < old.length && (j >= now.length || table[i + 1][j] >= table[i][j + 1])) rows.push({ mark: "-", text: old[i++] });
    else rows.push({ mark: "+", text: now[j++] });
  }
  const near = rows.map((r, k) => r.mark !== " " || rows.slice(Math.max(0, k - 1), k + 2).some((x) => x.mark !== " "));
  const out: string[] = [];
  rows.forEach((r, k) => {
    if (near[k]) out.push(`${r.mark} ${r.text}`);
    else if (near[k - 1] !== false || k === 0) out.push("  …");
  });
  return out.join("\n");
}

/** A comment suggesting a change (one or several parts of a file, as one), shown as a diff, waiting for approval. */
export function makeEditSuggestion(author: string, change: Change, opts: { authorKind?: "human" | "ai"; note?: string } = {}): Comment {
  const edit: EditSuggestion = { startLine: change.oldStart, oldLines: change.oldLines, newLines: change.newLines };
  const what = !edit.newLines.length ? "remove these lines" : !edit.oldLines.length ? "insert lines" : "change these lines";
  const note = opts.note?.trim() ? `${opts.note.trim()}\n\n` : "";
  const comment = makeComment(author, opts.authorKind ?? "human", `${note}**Suggested edit:** ${what}\n\n\`\`\`diff\n${editDiff(edit)}\n\`\`\``);
  return { ...comment, status: "suggested", edit };
}

/**
 * Suggests turning `original` (a file at `revision`) into `changed`, as one edit suggestion thread on the lines it
 * changes. Returns the thread, or undefined when nothing changed.
 */
export async function suggestEdit(
  git: Git,
  review: Review,
  s: { path: string; revision: string; original: string; changed: string; author: string; authorKind?: "human" | "ai"; note?: string },
): Promise<Thread | undefined> {
  const changes = await textChanges(git, s.original, s.changed);
  if (!changes.length) return undefined;
  const comment = makeEditSuggestion(s.author, combineChanges(s.original.replace(/\r\n/g, "\n"), changes), s);
  const [startLine, endLine] = editAnchor(comment.edit!, s.original.split(/\r?\n/).length);
  return addThread(review, { path: s.path, revision: s.revision, fileContent: s.original, startLine, endLine, comment });
}

/**
 * `text` with each `oldText` replaced by its `newText`. Each must be found exactly once (line endings aside), so the
 * change goes where it was meant. Throws an Error that says which one wasn't.
 */
export function replaceTexts(text: string, edits: { oldText: string; newText: string }[]): string {
  const crlf = text.includes("\r\n");
  let out = text.replace(/\r\n/g, "\n");
  for (const [n, e] of edits.entries()) {
    const old = e.oldText.replace(/\r\n/g, "\n");
    const count = old ? out.split(old).length - 1 : 0;
    if (count !== 1) throw new Error(`Edit ${n + 1}: its oldText is ${count ? `in the file ${count} times; include more lines around it` : "not in the file"}.`);
    out = out.replace(old, () => e.newText.replace(/\r\n/g, "\n"));
  }
  return crlf ? out.replace(/\n/g, "\r\n") : out;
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
