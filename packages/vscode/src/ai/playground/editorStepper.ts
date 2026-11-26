import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import { parseRevisionUri } from "../../uris.js";

/**
 * Stepping through a Playground happens in the real source file, like a debugger: the current line is highlighted
 * with an arrow in the gutter; every executed line shows its values as faint text after it.
 */
export class EditorStepper implements vscode.Disposable {
  private readonly current: vscode.TextEditorDecorationType;
  private readonly values = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic", margin: "0 0 0 2em" },
  });
  private editor: vscode.TextEditor | undefined;

  constructor(
    extensionUri: vscode.Uri,
    /** Repository-relative path of the file the Playground's code comes from. */
    private readonly path: string,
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
   * Shows a step: `line` (1-based) is current; `values` maps lines to "a = 1, b = 2". Returns the path of the file it
   * was shown in, or undefined when the file couldn't be opened.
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
    const at = (n: number) => doc.lineAt(Math.min(Math.max(n - 1, 0), doc.lineCount - 1)).range;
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

  /** The line (1-based) the cursor is on in a visible editor showing the file, for "To cursor". */
  cursorLine(): number | undefined {
    const editor = this.visibleEditor();
    return editor ? editor.selection.active.line + 1 : undefined;
  }

  /** A visible editor showing the file: the one stepped in last, else a working-tree file or a review diff of it. */
  private visibleEditor(): vscode.TextEditor | undefined {
    const shows = (e: vscode.TextEditor) => {
      const ref = parseRevisionUri(e.document.uri);
      return ref ? ref.path === this.path : e.document.uri.scheme === "file" && e.document.uri.fsPath.replace(/\\/g, "/").endsWith(`/${this.path}`);
    };
    if (this.editor && vscode.window.visibleTextEditors.includes(this.editor)) return this.editor;
    return vscode.window.visibleTextEditors.find(shows);
  }

  /** The visible editor showing the file, else the working-tree file opened beside. */
  private async findEditor(): Promise<vscode.TextEditor | undefined> {
    this.editor = this.visibleEditor();
    if (this.editor) return this.editor;
    const repo = await getRepo();
    if (!repo) return undefined;
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(repo.root), this.path));
      this.editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: true });
    } catch {
      this.editor = undefined;
    }
    return this.editor;
  }
}
