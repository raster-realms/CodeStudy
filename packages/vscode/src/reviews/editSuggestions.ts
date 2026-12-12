import * as vscode from "vscode";
import { join } from "node:path";
import { addThread, editAnchor, fileAtRevision, locateEdit, makeEditSuggestion, textChanges, type EditSuggestion } from "@codestudy/core";
import { getRepo, userName, type Repo } from "../repo.js";
import { EDIT_SCHEME, parseRevisionUri } from "../uris.js";

/**
 * The editable right side of an uncommitted-changes review (codestudy-edit: URIs). It shows the snapshot; saving it
 * turns each edit into an edit suggestion (a comment with the diff) and puts the snapshot back. Approving a
 * suggestion applies it to the working-tree file.
 */
class EditableRevisionProvider implements vscode.FileSystemProvider {
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  /** Bumped after a save, so VS Code sees a newer file and reloads the snapshot. */
  private readonly versions = new Map<string, number>();

  constructor(private readonly onSuggested: () => void) {}

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const text = await this.snapshot(uri);
    return { type: vscode.FileType.File, ctime: 0, mtime: this.versions.get(uri.toString()) ?? 1, size: Buffer.byteLength(text) };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return Buffer.from(await this.snapshot(uri), "utf8");
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const ref = parseRevisionUri(uri);
    const repo = await getRepo();
    if (!ref?.reviewId || !ref.revision || !repo) throw vscode.FileSystemError.NoPermissions(uri);
    const original = await this.snapshot(uri);
    const changes = await textChanges(repo.git, original, Buffer.from(content).toString("utf8"));
    if (changes.length) {
      const author = await userName(repo);
      const lineCount = original.split(/\r?\n/).length;
      await repo.store.update(
        ref.reviewId,
        (r) => {
          for (const change of changes) {
            const comment = makeEditSuggestion(author, change);
            const [startLine, endLine] = editAnchor(comment.edit!, lineCount);
            addThread(r, { path: ref.path, revision: ref.revision!, fileContent: original, startLine, endLine, comment });
          }
        },
        `suggest ${changes.length} edit(s)`,
      );
      void vscode.window.showInformationMessage(
        `CodeStudy: ${changes.length} edit suggestion(s) added. Approve one in its comment to apply it to ${ref.path}.`,
      );
    }
    // Back to the snapshot: the edits now live in the suggestions. After this save finishes, VS Code reloads.
    this.versions.set(uri.toString(), Date.now());
    setTimeout(() => {
      this.changed.fire([{ type: vscode.FileChangeType.Changed, uri }]);
      this.onSuggested();
    }, 50);
  }

  private async snapshot(uri: vscode.Uri): Promise<string> {
    const ref = parseRevisionUri(uri);
    const repo = await getRepo();
    if (!ref?.revision || !repo) throw vscode.FileSystemError.FileNotFound(uri);
    return (await fileAtRevision(repo.git, ref.revision, ref.path)) ?? "";
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  delete(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  rename(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
}

export function editSuggestionProvider(onSuggested: () => void): vscode.Disposable {
  return vscode.workspace.registerFileSystemProvider(EDIT_SCHEME, new EditableRevisionProvider(onSuggested), { isCaseSensitive: true });
}

/**
 * Apply an edit suggestion to the working-tree file (also when it's open with unsaved changes). The edit's lines
 * must still be in the file, at their line or uniquely elsewhere; otherwise this throws and changes nothing.
 */
export async function applyEditToWorkingTree(repo: Repo, path: string, edit: EditSuggestion): Promise<void> {
  const uri = vscode.Uri.file(join(repo.root, path));
  let doc: vscode.TextDocument;
  try {
    doc = await vscode.workspace.openTextDocument(uri);
  } catch {
    throw new Error(`${path} is no longer in the working tree.`);
  }
  const lines = Array.from({ length: doc.lineCount }, (_, i) => doc.lineAt(i).text);
  const at = locateEdit(lines, edit);
  if (at === null) throw new Error(`The lines this edit replaces have changed in ${path} since the review was created.`);
  const eol = doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const added = edit.newLines.map((l) => l.replace(/\r$/, ""));
  const k = edit.oldLines.length;
  const we = new vscode.WorkspaceEdit();
  if (k && added.length) {
    we.replace(uri, new vscode.Range(at, 0, at + k - 1, lines[at + k - 1].length), added.join(eol));
  } else if (k) {
    // Remove whole lines, with their line break.
    const range = at + k < doc.lineCount
      ? new vscode.Range(at, 0, at + k, 0)
      : new vscode.Range(at ? new vscode.Position(at - 1, lines[at - 1].length) : new vscode.Position(0, 0), new vscode.Position(at + k - 1, lines[at + k - 1].length));
    we.delete(uri, range);
  } else if (at < doc.lineCount) {
    we.insert(uri, new vscode.Position(at, 0), added.join(eol) + eol);
  } else {
    const last = doc.lineCount - 1;
    we.insert(uri, new vscode.Position(last, lines[last].length), eol + added.join(eol));
  }
  const wasDirty = doc.isDirty;
  if (!(await vscode.workspace.applyEdit(we))) throw new Error(`Couldn't edit ${path}.`);
  if (!wasDirty) await doc.save();
}
