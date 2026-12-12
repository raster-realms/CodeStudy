import * as vscode from "vscode";
import {
  LineMap,
  applyChanges,
  changeReviewers,
  fileAtRevision,
  reviewFileChanges,
  headOf,
  resetChangesReviewed,
  reviewedChangeIds,
  setChangesReviewed,
  setFilesReviewed,
  type Change,
  type Review,
  type ReviewFile,
} from "@codestudy/core";
import { getRepo, requireRepo, userName, type Repo } from "../repo.js";
import { isRevisionUri, parseRevisionUri, revisionUri } from "../uris.js";
import type { Node } from "./tree.js";

/**
 * Reviewing a file change by change. Each change (diff hunk, base → the review's last commit) can be marked as
 * reviewed, per person. A reviewed change is applied to the diff's left side, so it stops showing as a difference;
 * its lines keep a ✓ in the gutter. Marks are stored in the review (`reviewedChanges`).
 */

/** The two sides of a review file's main diff: base (with the reader's reviewed changes applied) → last commit. */
export function mainDiffUris(review: Review, file: ReviewFile): { left: vscode.Uri; right: vscode.Uri } {
  return {
    left: revisionUri({ path: file.oldPath ?? file.path, revision: leftRevision(review, file), reviewId: review.id, hideReviewedOf: file.path }),
    // Uncommitted changes can still be edited: there the right side takes edits, which become suggestions.
    right: revisionUri({
      path: file.path,
      revision: rightRevision(review, file),
      reviewId: review.id,
      editable: review.target.kind === "worktree" && file.status !== "D",
    }),
  };
}

const leftRevision = (review: Review, file: ReviewFile) => (file.status === "A" ? null : review.base);
const rightRevision = (review: Review, file: ReviewFile) => (file.status === "D" ? null : headOf(review));

/** A revision never changes, so neither do a file's changes up to it. */
const changeCache = new Map<string, Promise<Change[]>>();

export function changesOf(repo: Repo, review: Review, file: ReviewFile): Promise<Change[]> {
  const key = `${repo.root}|${review.id}|${review.base}|${headOf(review)}|${file.path}`;
  let changes = changeCache.get(key);
  if (!changes) {
    changes = reviewFileChanges(repo.git, review, file);
    changes.catch(() => changeCache.delete(key));
    changeCache.set(key, changes);
  }
  return changes;
}

/** One side of a review file's main diff, with the file's changes and which of them the reader has reviewed. */
interface DiffDoc {
  repo: Repo;
  review: Review;
  file: ReviewFile;
  side: "left" | "right";
  user: string;
  changes: Change[];
  reviewed: Set<string>;
  /** Old lines ↔ left-side lines (reviewed changes applied). */
  map: LineMap;
}

async function diffDocOf(uri: vscode.Uri): Promise<DiffDoc | undefined> {
  const ref = parseRevisionUri(uri);
  if (!ref?.reviewId || ref.single) return undefined;
  const repo = await getRepo();
  const review = repo && (await repo.store.load(ref.reviewId));
  if (!repo || !review) return undefined;
  const side = ref.hideReviewedOf ? "left" : "right";
  const file = review.files.find((f) => f.path === (ref.hideReviewedOf ?? ref.path));
  // Compare Revisions… documents show other pairs of commits: change marks don't apply there.
  if (!file || (side === "right" && ref.revision !== rightRevision(review, file))) return undefined;
  const [user, changes] = await Promise.all([userName(repo), changesOf(repo, review, file)]);
  const reviewed = reviewedChangeIds(review, user, file.path);
  const map = new LineMap(changes.filter((c) => reviewed.has(c.id)));
  return { repo, review, file, side, user, changes, reviewed, map };
}

/** The left side's text: the file at the base with the reader's reviewed changes applied. */
export async function leftSideText(uri: vscode.Uri): Promise<string | undefined> {
  const ref = parseRevisionUri(uri);
  const doc = ref?.hideReviewedOf ? await diffDocOf(uri) : undefined;
  if (!ref || !doc) return undefined;
  const text = ref.revision ? ((await fileAtRevision(doc.repo.git, ref.revision, ref.path)) ?? "") : "";
  return applyChanges(text, doc.changes.filter((c) => doc.reviewed.has(c.id)));
}

/** For a diff's left side: how its lines map to the base revision's, which comment anchors use. */
export async function leftSideLines(uri: vscode.Uri): Promise<LineMap | undefined> {
  if (!parseRevisionUri(uri)?.hideReviewedOf) return undefined;
  return (await diffDocOf(uri))?.map;
}

/** 1-based inclusive lines a change covers on one side of the diff, or null when it has no line there. */
function linesOf(c: Change, doc: DiffDoc): [number, number] | null {
  const n = c.newLines.length;
  const k = c.oldLines.length;
  if (doc.side === "right") return n ? [c.newStart, c.newStart + n - 1] : [Math.max(1, c.newStart), Math.max(1, c.newStart)];
  if (doc.reviewed.has(c.id)) {
    if (!n) return null;
    const start = k ? doc.map.toApplied(c.oldStart) : doc.map.toApplied(c.oldStart) + 1;
    return [start, start + n - 1];
  }
  if (!k) {
    const at = Math.max(1, doc.map.toApplied(c.oldStart));
    return [at, at];
  }
  const start = doc.map.toApplied(c.oldStart);
  return [start, start + k - 1];
}

/** Changes on lines touched by any of the selections (all of them with multiple cursors). */
function changesAtSelections(doc: DiffDoc, selections: readonly vscode.Selection[], reviewed: boolean): Change[] {
  return doc.changes.filter((c) => {
    if (doc.reviewed.has(c.id) !== reviewed) return false;
    const lines = linesOf(c, doc);
    return !!lines && selections.some((s) => s.start.line + 1 <= lines[1] && s.end.line + 1 >= lines[0]);
  });
}

type MarkArg = { uri: string; ids?: string[]; all?: boolean } | vscode.Uri | undefined;

const COMMANDS = ["codestudy.change.markReviewed", "codestudy.change.markUnreviewed"];

function link(label: string, command: string, arg: MarkArg): string {
  return `[${label}](command:${command}?${encodeURIComponent(JSON.stringify([arg]))})`;
}

/** The gutter ✓ of reviewed changes, the hover links on changes, and the mark / unmark / reset commands. */
export class ChangeMarks implements vscode.Disposable {
  private readonly docsChanged = new vscode.EventEmitter<vscode.Uri>();
  /** Left sides re-read their text when this fires (see RevisionContentProvider). */
  readonly onDidChangeDiffDoc = this.docsChanged.event;
  private readonly reviewedType: vscode.TextEditorDecorationType;
  private readonly pendingType = vscode.window.createTextEditorDecorationType({});
  /** Changes someone else reviewed and you haven't yet: a grey ✓. */
  private readonly othersType: vscode.TextEditorDecorationType;
  private readonly disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    extensionUri: vscode.Uri,
    /** Called after marks change, so the sidebar and comments can refresh. */
    private readonly onChanged: () => void,
  ) {
    this.reviewedType = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.joinPath(extensionUri, "media", "reviewed.svg"),
      gutterIconSize: "70%",
      overviewRulerColor: new vscode.ThemeColor("charts.green"),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
      isWholeLine: true,
    });
    this.othersType = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.joinPath(extensionUri, "media", "reviewed-others.svg"),
      gutterIconSize: "70%",
      overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.infoForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
      isWholeLine: true,
    });
    const mark = (reviewed: boolean) => (arg?: MarkArg) => this.mark(arg, reviewed);
    this.disposables.push(
      this.docsChanged,
      this.reviewedType,
      this.pendingType,
      this.othersType,
      vscode.window.onDidChangeVisibleTextEditors(() => this.redecorateSoon()),
      vscode.workspace.onDidChangeTextDocument((e) => isRevisionUri(e.document.uri) && this.redecorateSoon()),
      vscode.commands.registerCommand("codestudy.change.markReviewed", mark(true)),
      vscode.commands.registerCommand("codestudy.change.markUnreviewed", mark(false)),
      vscode.commands.registerCommand("codestudy.file.resetChanges", (node?: Node, selected?: Node[]) => this.reset(node, selected)),
    );
    this.redecorateSoon();
  }

  dispose() {
    clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
  }

  /** After marks changed anywhere (here, another window, git fetch): new left sides, new decorations. */
  refresh() {
    for (const doc of vscode.workspace.textDocuments) {
      if (parseRevisionUri(doc.uri)?.hideReviewedOf) this.docsChanged.fire(doc.uri);
    }
    this.redecorateSoon();
  }

  private redecorateSoon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.redecorate(), 100);
  }

  private async redecorate() {
    await Promise.all(vscode.window.visibleTextEditors.filter((e) => isRevisionUri(e.document.uri)).map((e) => this.decorate(e)));
  }

  private async decorate(editor: vscode.TextEditor) {
    const doc = await diffDocOf(editor.document.uri).catch(() => undefined);
    const reviewed: vscode.DecorationOptions[] = [];
    const pending: vscode.DecorationOptions[] = [];
    const others: vscode.DecorationOptions[] = [];
    const last = editor.document.lineCount;
    const uri = editor.document.uri.toString();
    for (const c of doc?.changes ?? []) {
      const lines = linesOf(c, doc!);
      if (!lines || lines[0] > last) continue;
      const range = new vscode.Range(lines[0] - 1, 0, Math.min(lines[1], last) - 1, Number.MAX_SAFE_INTEGER);
      const hover = new vscode.MarkdownString(undefined, true);
      hover.isTrusted = { enabledCommands: COMMANDS };
      const by = changeReviewers(doc!.review, doc!.file.path, c.id);
      const othersBy = by.filter((u) => u !== doc!.user);
      const who = by.length ? `\n\n$(person) Reviewed by ${by.map((u) => (u === doc!.user ? `**${u}** (you)` : `**${u}**`)).join(", ")}` : "";
      if (doc!.reviewed.has(c.id)) {
        hover.appendMarkdown(`$(pass-filled) **Reviewed change** — ${link("$(discard) Mark as not reviewed", COMMANDS[1], { uri, ids: [c.id] })}${who}`);
        reviewed.push({ range, hoverMessage: hover });
      } else {
        hover.appendMarkdown(
          `${link("$(check) Mark change as reviewed", COMMANDS[0], { uri, ids: [c.id] })} · ` +
            link("$(check-all) Mark all changes in this file", COMMANDS[0], { uri, all: true }) +
            (who || "\n\nNobody has reviewed this change yet."),
        );
        (othersBy.length ? others : pending).push({ range, hoverMessage: hover });
      }
    }
    editor.setDecorations(this.reviewedType, reviewed);
    editor.setDecorations(this.pendingType, pending);
    editor.setDecorations(this.othersType, others);
  }

  /** From a hover link ({uri, ids | all}), the editor title (a Uri), or the keyboard (the active editor's selections). */
  private async mark(arg: MarkArg, reviewed: boolean) {
    const fromLink = arg && !(arg instanceof vscode.Uri) ? arg : undefined;
    const uri = fromLink ? vscode.Uri.parse(fromLink.uri) : (arg as vscode.Uri | undefined) ?? vscode.window.activeTextEditor?.document.uri;
    const doc = uri && (await diffDocOf(uri));
    if (!doc) {
      vscode.window.showInformationMessage("CodeStudy: open a file's diff from a review in the CodeStudy sidebar first.");
      return;
    }
    let ids: string[];
    if (fromLink?.all) ids = doc.changes.filter((c) => !doc.reviewed.has(c.id)).map((c) => c.id);
    else if (fromLink?.ids) ids = fromLink.ids;
    else {
      const editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri!.toString());
      ids = changesAtSelections(doc, editor?.selections ?? [], !reviewed).map((c) => c.id);
    }
    if (!ids.length) {
      vscode.window.showInformationMessage(
        reviewed ? "CodeStudy: no changes to mark at the selection. Select lines of one or more changes first." : "CodeStudy: no reviewed changes at the selection.",
      );
      return;
    }
    const all = doc.changes.map((c) => c.id);
    await this.update(doc.repo, doc.review, reviewed ? "mark changes reviewed" : "mark changes not reviewed", (r) => {
      setChangesReviewed(r, doc.user, doc.file.path, ids, reviewed);
      // Every change reviewed: the whole file is. Any change taken back: the file isn't.
      const mine = reviewedChangeIds(r, doc.user, doc.file.path);
      if (!reviewed || all.every((id) => mine.has(id))) setFilesReviewed(r, doc.user, [doc.file.path], reviewed);
    });
  }

  /** Reset Change Reviews: the picked files (or every file under a picked folder) lose their change marks and file mark. */
  private async reset(node?: Node, selected?: Node[]) {
    const repo = await requireRepo();
    const picked = filesOfNodes(node && selected?.includes(node) ? selected : node ? [node] : []);
    if (!repo || !picked.size) return;
    const user = await userName(repo);
    for (const [review, paths] of picked) {
      await this.update(repo, review, "reset change reviews", (r) => {
        resetChangesReviewed(r, user, paths);
        setFilesReviewed(r, user, paths, false);
      });
    }
  }

  private async update(repo: Repo, review: Review, message: string, mutate: (r: Review) => void) {
    try {
      await repo.store.update(review.id, mutate, message);
    } catch (e) {
      vscode.window.showErrorMessage(`CodeStudy: ${(e as Error).message}`);
      return;
    }
    this.refresh();
    this.onChanged();
  }
}

/** Files of sidebar rows, by review: a file, every file in a folder or in the Reviewed group. */
export function filesOfNodes(nodes: Node[]): Map<Review, string[]> {
  const byReview = new Map<string, { review: Review; paths: Set<string> }>();
  for (const n of nodes) {
    const files = n.kind === "file" ? [n.file] : n.kind === "folder" || n.kind === "reviewedGroup" ? n.files : [];
    if (!files.length || !("review" in n)) continue;
    const entry = byReview.get(n.review.id) ?? { review: n.review, paths: new Set<string>() };
    files.forEach((f) => entry.paths.add(f.path));
    byReview.set(n.review.id, entry);
  }
  return new Map([...byReview.values()].map((e) => [e.review, [...e.paths]]));
}
