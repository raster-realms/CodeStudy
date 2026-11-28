import * as vscode from "vscode";
import { getRepo } from "../../repo.js";
import { slug, toHtml, toMarkdown, type PageLook, type SessionExport } from "./exportFormats.js";

export type ExportFormat = "markdown" | "html" | "svg";

/** Where exports start: docs/codestudy in the repository when it exists, else the repository root. */
async function exportFolder(): Promise<vscode.Uri | undefined> {
  const repo = await getRepo();
  const root = repo ? vscode.Uri.file(repo.root) : undefined;
  const docs = root && vscode.Uri.joinPath(root, "docs", "codestudy");
  const exists = (uri: vscode.Uri) => Promise.resolve(vscode.workspace.fs.stat(uri)).then(() => true, () => false);
  return docs && (await exists(docs)) ? docs : root;
}

/** A diagram block's "Save SVG" button. */
export async function saveDiagram(title: string, svg: string): Promise<void> {
  const folder = await exportFolder();
  const name = `${slug(title)}-diagram.svg`;
  const target = await vscode.window.showSaveDialog({
    defaultUri: folder ? vscode.Uri.joinPath(folder, name) : undefined,
    filters: { "SVG image": ["svg"] },
  });
  if (target) await vscode.workspace.fs.writeFile(target, Buffer.from(svg, "utf8"));
}

/** What the page reports when asked: the answer as drawn, each diagram's SVG, and the theme. */
export interface RenderedAnswer {
  html: string;
  svgs: string[];
  dark: boolean;
  /** The notebook's look: the theme's variables, the body's classes, and the page's stylesheets. */
  look?: PageLook;
}

/** Writes the session in `format` into `folder`. Returns the files written. */
export async function writeExport(
  format: ExportFormat,
  folder: vscode.Uri,
  session: SessionExport,
  rendered: RenderedAnswer,
): Promise<vscode.Uri[]> {
  const name = slug(session.title);
  const write = async (file: string, text: string) => {
    const uri = vscode.Uri.joinPath(folder, file);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(text, "utf8"));
    return uri;
  };
  await vscode.workspace.fs.createDirectory(folder);
  if (format === "markdown") return [await write(`${name}.md`, toMarkdown(session))];
  if (format === "html") return [await write(`${name}.html`, toHtml(session, rendered.html, rendered.dark, rendered.look))];
  return Promise.all(rendered.svgs.map((svg, i) => write(`${name}-diagram-${i + 1}.svg`, svg)));
}

/** Export…: pick a format and a folder (default docs/codestudy in the repository), write, and offer to open it. */
export async function exportSession(session: SessionExport, render: () => Promise<RenderedAnswer>): Promise<void> {
  const rendered = await render();
  const formats: { label: string; detail: string; format: ExportFormat }[] = [
    { label: "$(markdown) Markdown (.md)", detail: "Diagrams as Mermaid and formulas as LaTeX; renders on GitHub", format: "markdown" },
    { label: "$(globe) Web page (.html)", detail: "Diagrams drawn, opens in any browser", format: "html" },
  ];
  if (rendered.svgs.length) {
    formats.push({ label: "$(file-media) Diagrams (.svg)", detail: `${rendered.svgs.length} diagram file(s)`, format: "svg" });
  }
  const picked = await vscode.window.showQuickPick(formats, { placeHolder: `Export "${session.title}" as…` });
  if (!picked) return;

  const [folder] =
    (await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      defaultUri: await exportFolder(),
      openLabel: "Export Here",
    })) ?? [];
  if (!folder) return;

  const files = await writeExport(picked.format, folder, session, rendered);
  const open = await vscode.window.showInformationMessage(`CodeStudy: exported ${files.length} file(s) to ${folder.fsPath}.`, "Open");
  if (open) await vscode.commands.executeCommand("vscode.open", files[0]);
}
