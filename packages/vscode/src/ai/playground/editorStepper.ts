import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import { parseRevisionUri } from "../../uris.js";
import type { CodeSelection } from "../explain/prompts.js";
import { SNAPSHOT_SCHEME, holdsCode, snapshotText } from "./snapshot.js";

/** The read-only copies stepping opens when the code isn't where it was: uri → text. */
const snapshots = new Map<string, string>();

/** Serves those copies. Registered once (ai/index.ts). */
export function snapshotProvider(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(SNAPSHOT_SCHEME, {
    provideTextDocumentContent: (uri) => snapshots.get(uri.toString()) ?? "",
  });
}

/**
 * Stepping through a Playground happens in the source file, like a debugger: the current line is highlighted with an
 * arrow in the gutter; every executed line shows its values as faint text after it. It steps in a visible editor or
 * the working-tree file when that still holds the explained code at its lines; else in a read-only copy of the code.
 */
export class EditorStepper implements vscode.Disposable {
  private readonly current: vscode.TextEditorDecorationType;
  private readonly values = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic", margin: "0 0 0 2em" },
  });
  private editor: vscode.TextEditor | undefined;
  private readonly path: string;

  constructor(
    extensionUri: vscode.Uri,
    /** The code the Playground was made from: its file (repository-relative), lines and text. */
    private readonly code: CodeSelection,
  ) {
    this.path = code.path;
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

  /** The line (1-based) the cursor is on in the editor stepping happens in, for "To cursor". */
  cursorLine(): number | undefined {
    const editor = this.visibleEditor();
    return editor ? editor.selection.active.line + 1 : undefined;
  }

  /** Whether a document still holds the explained code at its lines. */
  private holds(doc: vscode.TextDocument): boolean {
    return doc.uri.scheme === SNAPSHOT_SCHEME || holdsCode(doc.getText(), this.code.startLine, this.code.code);
  }

  /** A visible editor to step in: the one stepped in last, else one showing the file (or a review diff of it) whose
   * lines still hold the explained code. */
  private visibleEditor(): vscode.TextEditor | undefined {
    if (this.editor && vscode.window.visibleTextEditors.includes(this.editor)) return this.editor;
    const shows = (e: vscode.TextEditor) => {
      const ref = parseRevisionUri(e.document.uri);
      const same = ref ? ref.path === this.path : e.document.uri.scheme === "file" && e.document.uri.fsPath.replace(/\\/g, "/").endsWith(`/${this.path}`);
      return same && this.holds(e.document);
    };
    return vscode.window.visibleTextEditors.find(shows);
  }

  /** The editor to step in: a visible one, else the working-tree file opened beside, else a read-only copy. */
  private async findEditor(): Promise<vscode.TextEditor | undefined> {
    this.editor = this.visibleEditor();
    if (this.editor) return this.editor;
    const open = (doc: vscode.TextDocument) => vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: true });
    const repo = await getRepo();
    if (repo) {
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(vscode.Uri.file(repo.root), this.path));
        if (this.holds(doc)) return (this.editor = await open(doc));
      } catch {
        // The file isn't in the working tree any more (renamed or deleted).
      }
    }
    // The code moved or changed since it was explained: step in a read-only copy of it, at its original lines.
    const uri = vscode.Uri.from({ scheme: SNAPSHOT_SCHEME, path: `/${this.path} (as explained)` });
    snapshots.set(uri.toString(), snapshotText(this.code.startLine, this.code.code));
    let doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId === "plaintext") {
      const ext = this.path.split(".").pop() ?? "";
      const lang = (await vscode.languages.getLanguages()).find((l) => l === ext) ?? { ts: "typescript", js: "javascript", h: "cpp", inl: "cpp", hpp: "cpp", cc: "cpp", cs: "csharp", py: "python" }[ext];
      if (lang) doc = await vscode.languages.setTextDocumentLanguage(doc, lang);
    }
    void vscode.window.showInformationMessage(
      `CodeStudy: ${this.path} has changed since this Playground was made, so stepping shows the code as it was explained.`,
    );
    return (this.editor = await open(doc));
  }
}
