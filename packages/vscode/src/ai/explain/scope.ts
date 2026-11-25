import * as vscode from "vscode";

export interface CodeBlock {
  range: vscode.Range;
  name?: string;
}

const METHOD_KINDS = new Set([vscode.SymbolKind.Method, vscode.SymbolKind.Function, vscode.SymbolKind.Constructor]);
const CLASS_KINDS = new Set([
  vscode.SymbolKind.Class,
  vscode.SymbolKind.Struct,
  vscode.SymbolKind.Interface,
  vscode.SymbolKind.Enum,
]);

/**
 * The innermost method (or class) around `pos`. Uses the language's symbols when it has any; review diff documents
 * and languages without a language server fall back to matching braces.
 */
export async function enclosingBlock(
  doc: vscode.TextDocument,
  pos: vscode.Position,
  kind: "method" | "class",
): Promise<CodeBlock | undefined> {
  const kinds = kind === "method" ? METHOD_KINDS : CLASS_KINDS;
  const fromSymbols = await fromDocumentSymbols(doc, pos, kinds);
  if (fromSymbols !== null) return fromSymbols;
  return fromBraces(doc, pos, kind);
}

/** null when the document has no symbols at all (so the brace fallback runs); undefined when none matches. */
async function fromDocumentSymbols(
  doc: vscode.TextDocument,
  pos: vscode.Position,
  kinds: Set<vscode.SymbolKind>,
): Promise<CodeBlock | undefined | null> {
  let symbols: (vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined;
  try {
    symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", doc.uri);
  } catch {
    symbols = undefined;
  }
  if (!symbols?.length) return null;
  let best: CodeBlock | undefined;
  const visit = (list: (vscode.DocumentSymbol | vscode.SymbolInformation)[]) => {
    for (const s of list) {
      const range = "range" in s ? s.range : s.location.range;
      if (!range.contains(pos)) continue;
      // Innermost wins: a later match inside an earlier one is smaller.
      if (kinds.has(s.kind) && (!best || best.range.contains(range))) best = { range, name: s.name };
      if ("children" in s && s.children.length) visit(s.children);
    }
  };
  visit(symbols);
  return best;
}

const CONTROL = /^\s*(}\s*)?(if|else|for|foreach|while|do|switch|case|default|try|catch|finally|lock|using|namespace)\b/;
const CLASS_HEADER = /\b(class|struct|interface|enum|record)\s+([A-Za-z_]\w*)/;
const METHOD_HEADER = /([A-Za-z_~][\w:<>~]*)\s*\(/;

/** Removes strings and comments from a line, so braces inside them don't count. Block comments aren't tracked. */
function codeOnly(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')
    .replace(/\/\/.*$/, "")
    .replace(/\/\*.*?\*\//g, "");
}

function fromBraces(doc: vscode.TextDocument, pos: vscode.Position, kind: "method" | "class"): CodeBlock | undefined {
  // Braces open before pos and not closed by pos enclose it; the innermost is last.
  const open: vscode.Position[] = [];
  for (let l = 0; l <= pos.line; l++) {
    const text = codeOnly(doc.lineAt(l).text);
    const end = l === pos.line ? Math.min(pos.character, text.length) : text.length;
    for (let c = 0; c < end; c++) {
      if (text[c] === "{") open.push(new vscode.Position(l, c));
      else if (text[c] === "}") open.pop();
    }
  }
  // The cursor may sit on a method's header line, before its "{".
  const headerHere = codeOnly(doc.lineAt(pos.line).text);
  const braceOnLine = headerHere.indexOf("{", pos.character);
  if (braceOnLine >= 0) open.push(new vscode.Position(pos.line, braceOnLine));
  else if (pos.line + 1 < doc.lineCount && /^\s*\{/.test(doc.lineAt(pos.line + 1).text)) {
    open.push(new vscode.Position(pos.line + 1, doc.lineAt(pos.line + 1).text.indexOf("{")));
  }

  for (let i = open.length - 1; i >= 0; i--) {
    const brace = open[i];
    const header = headerLine(doc, brace);
    const text = doc.lineAt(header).text;
    let name: string | undefined;
    if (kind === "class") {
      name = CLASS_HEADER.exec(text)?.[2];
    } else if (!CONTROL.test(text) && !CLASS_HEADER.test(text)) {
      const m = METHOD_HEADER.exec(text);
      if (m && !/[=;]\s*$/.test(text.slice(0, m.index))) name = m[1];
    }
    if (!name) continue;
    const close = matchingBrace(doc, brace);
    if (!close) continue;
    return { range: new vscode.Range(header, 0, close.line, close.character + 1), name };
  }
  return undefined;
}

/** The line a block's header starts on: the "{" line, or the line before it when "{" stands alone. */
function headerLine(doc: vscode.TextDocument, brace: vscode.Position): number {
  let line = brace.line;
  if (doc.lineAt(line).text.slice(0, brace.character).trim() === "") {
    while (line > 0 && doc.lineAt(line - 1).text.trim() === "") line--;
    if (line > 0) line--;
  }
  // A signature split over several lines: walk up while the line doesn't look like the start of a statement.
  while (line > 0 && /^\s*[,)&*:\w<>]/.test(doc.lineAt(line).text) && !/[(]/.test(doc.lineAt(line).text)) {
    const prev = doc.lineAt(line - 1).text.trimEnd();
    if (!/[,(]$/.test(prev)) break;
    line--;
  }
  return line;
}

function matchingBrace(doc: vscode.TextDocument, brace: vscode.Position): vscode.Position | undefined {
  let depth = 0;
  for (let l = brace.line; l < doc.lineCount; l++) {
    const text = codeOnly(doc.lineAt(l).text);
    for (let c = l === brace.line ? brace.character : 0; c < text.length; c++) {
      if (text[c] === "{") depth++;
      else if (text[c] === "}" && --depth === 0) return new vscode.Position(l, c);
    }
  }
  return undefined;
}

const flash = vscode.window.createTextEditorDecorationType({
  backgroundColor: "rgba(139, 92, 246, 0.16)",
  isWholeLine: true,
  overviewRulerColor: "rgba(219, 39, 119, 0.8)",
  overviewRulerLane: vscode.OverviewRulerLane.Full,
});

/** Selects the code being explained and briefly glows it, so it's clear what Claude is looking at. */
export function highlight(editor: vscode.TextEditor, range: vscode.Range) {
  editor.selection = new vscode.Selection(range.start, range.end);
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  editor.setDecorations(flash, [range]);
  setTimeout(() => editor.setDecorations(flash, []), 2500);
}
