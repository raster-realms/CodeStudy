import * as vscode from "vscode";
import { parseRevisionUri } from "../../uris.js";
import { repoHolding } from "./finder.js";
import { movedBy } from "./snapshot.js";

/**
 * Stepping through a Playground happens in the source file, like a debugger: the current line is highlighted with an
 * arrow in the gutter; every executed line shows its values as faint text after it. It steps in a visible editor or
 * the working-tree file, wherever the explained code is in it now. When it isn't there any more, nothing is opened.
 */
export class EditorStepper implements vscode.Disposable {
  private readonly current: vscode.TextEditorDecorationType;
  private readonly values = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic", margin: "0 0 0 2em" },
  });
  private editor: vscode.TextEditor | undefined;
  constructor(
    extensionUri: vscode.Uri,
    /** The code the Playground steps through, its file relative to the repository. */
    private readonly code: { path: string; startLine: number; code: string },
    /** The editor column the notebook is in: the file opens in another one, so it doesn't cover the Playground. */
    private readonly notebookColumn: () => vscode.ViewColumn | undefined,
  ) {
    this.current = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor("editor.stackFrameHighlightBackground"),
      gutterIconPath: vscode.Uri.joinPath(extensionUri, "media", "step.svg"),
      gutterIconSize: "contain",
      overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.infoForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Full,
    });
  }

  /** Steps arrive faster than an editor opens: each waits for the one before, so the file opens once. */
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * Shows a step: `line` (1-based) is current; `values` maps lines to "a = 1, b = 2". Returns the path of the document
   * it was shown in, or undefined when none could be opened.
   */
  show(line: number | undefined, values: Record<string, string>): Promise<string | undefined> {
    const shown = this.queue.then(() => this.draw(line, values));
    this.queue = shown.catch(() => undefined);
    return shown;
  }

  private async draw(line: number | undefined, values: Record<string, string>): Promise<string | undefined> {
    const editor = await this.findEditor();
    if (!editor) return undefined;
    const doc = editor.document;
    const by = this.moved(doc) ?? 0;
    const at = (n: number) => doc.lineAt(Math.min(Math.max(n - 1 + by, 0), doc.lineCount - 1)).range;
    editor.setDecorations(this.current, line ? [at(line)] : []);
    editor.setDecorations(
      this.values,
      Object.entries(values).map(([n, text]) => ({ range: at(Number(n)), renderOptions: { after: { contentText: text } } })),
    );
    if (line) editor.revealRange(at(line), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    return doc.uri.path;
  }

  /** Clears the highlight and values, after any step still being drawn (so a late step can't bring them back). */
  clear(): Promise<void> {
    const cleared = this.queue.then(() => this.clearNow());
    this.queue = cleared;
    return cleared;
  }

  private clearNow() {
    for (const e of vscode.window.visibleTextEditors) e.setDecorations(this.current, []), e.setDecorations(this.values, []);
  }

  dispose() {
    this.clearNow();
    this.current.dispose();
    this.values.dispose();
  }

  /** How far the explained code moved in a document, or undefined when it isn't there any more. */
  private moved(doc: vscode.TextDocument): number | undefined {
    return movedBy(doc.getText(), this.code.startLine, this.code.code);
  }

  /** A visible editor to step in: the one stepped in last, else one showing the file (or a review diff of it) whose
   * lines still hold the explained code. */
  private visibleEditor(): vscode.TextEditor | undefined {
    if (this.editor && vscode.window.visibleTextEditors.includes(this.editor) && this.moved(this.editor.document) !== undefined) return this.editor;
    const shows = (e: vscode.TextEditor) => {
      const ref = parseRevisionUri(e.document.uri);
      const same = ref ? ref.path === this.code.path : e.document.uri.scheme === "file" && e.document.uri.fsPath.replace(/\\/g, "/").endsWith(`/${this.code.path}`);
      return same && this.moved(e.document) !== undefined;
    };
    return vscode.window.visibleTextEditors.find(shows);
  }

  /** The editor to step in: a visible one, else the working-tree file opened beside. */
  private async findEditor(): Promise<vscode.TextEditor | undefined> {
    this.editor = this.visibleEditor();
    if (this.editor) return this.editor;
    const viewColumn = this.notebookColumn() === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
    const open = (doc: vscode.TextDocument) => vscode.window.showTextDocument(doc, { viewColumn, preserveFocus: true });
    const repo = await repoHolding(this.code);
    if (repo) return (this.editor = await open(await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(repo.root), this.code.path))));
    if (!this.told) {
      this.told = true;
      void vscode.window.showInformationMessage(
        `CodeStudy: this code in ${this.code.path} has changed since the Playground was made, so the steps show only in the notebook. Run the Playground again to step through it as it is now.`,
      );
    }
    return undefined;
  }

  /** Said once that the code has changed. */
  private told = false;
}
