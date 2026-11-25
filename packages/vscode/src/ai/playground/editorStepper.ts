import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import { parseRevisionUri } from "../../uris.js";

/**
 * "Step in editor": mirrors the Playground's current step into the real source file, like a debugger. The current
 * line is highlighted with an arrow in the gutter; every executed line shows its values as faint text after it.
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

  /** Shows a step: `line` (1-based) is current; `values` maps lines to "a = 1, b = 2". */
  async show(line: number | undefined, values: Record<string, string>) {
    const editor = await this.findEditor();
    if (!editor) return;
    const doc = editor.document;
    const at = (n: number) => doc.lineAt(Math.min(Math.max(n - 1, 0), doc.lineCount - 1)).range;
    editor.setDecorations(this.current, line ? [at(line)] : []);
    editor.setDecorations(
      this.values,
      Object.entries(values).map(([n, text]) => ({ range: at(Number(n)), renderOptions: { after: { contentText: text } } })),
    );
    if (line) editor.revealRange(at(line), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  clear() {
    for (const e of vscode.window.visibleTextEditors) e.setDecorations(this.current, []), e.setDecorations(this.values, []);
  }

  dispose() {
    this.clear();
    this.current.dispose();
    this.values.dispose();
  }

  /** The visible editor showing the file (a working-tree file or a review diff), else the working-tree file opened beside. */
  private async findEditor(): Promise<vscode.TextEditor | undefined> {
    const shows = (e: vscode.TextEditor) => {
      const ref = parseRevisionUri(e.document.uri);
      return ref ? ref.path === this.path : e.document.uri.scheme === "file" && e.document.uri.fsPath.replace(/\\/g, "/").endsWith(`/${this.path}`);
    };
    if (this.editor && vscode.window.visibleTextEditors.includes(this.editor)) return this.editor;
    this.editor = vscode.window.visibleTextEditors.find(shows);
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
