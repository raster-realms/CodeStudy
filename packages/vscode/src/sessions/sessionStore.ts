import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { getMainRepo } from "../repo.js";
import { formatSession, parseSession, sessionFileName, type Session, type SessionMeta } from "./sessionFile.js";

export const LOCATION_SETTING = "codestudy.sessions.location";

/**
 * Saved study sessions, one Markdown file each. Where: the repository's .codestudy/sessions folder (can be committed
 * and shared), or this workspace's private VS Code storage, per `codestudy.sessions.location`.
 */
export class SessionStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** Fires after a session is saved, changed or deleted, and when the location setting changes. */
  readonly onDidChange = this.changed.event;
  /** Which file holds each session id (filled by list()). */
  private readonly files = new Map<string, vscode.Uri>();
  private readonly configWatch: vscode.Disposable;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.configWatch = vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(LOCATION_SETTING)) return;
      this.files.clear(); // a different folder now
      this.changed.fire();
    });
  }

  dispose() {
    this.configWatch.dispose();
    this.changed.dispose();
  }

  static newId(): string {
    return `s-${randomBytes(6).toString("hex")}`;
  }

  /** The folder sessions live in now, or undefined when there's no repository for the "repo" location. */
  async folder(): Promise<vscode.Uri | undefined> {
    const where = vscode.workspace.getConfiguration().get<string>(LOCATION_SETTING) ?? "repo";
    if (where === "private") return vscode.Uri.joinPath(this.context.storageUri ?? this.context.globalStorageUri, "sessions");
    // Always the workspace repository's folder, also while a submodule is active: sessions are notes about the workspace.
    const repo = await getMainRepo();
    return repo ? vscode.Uri.joinPath(vscode.Uri.file(repo.root), ".codestudy", "sessions") : undefined;
  }

  /** Every saved session, newest first. */
  async list(): Promise<SessionMeta[]> {
    const folder = await this.folder();
    if (!folder) return [];
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(folder);
    } catch {
      return []; // nothing saved yet
    }
    const sessions = await Promise.all(
      entries
        .filter(([name, type]) => type === vscode.FileType.File && name.endsWith(".md"))
        .map(async ([name]) => {
          const uri = vscode.Uri.joinPath(folder, name);
          const session = parseSession(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
          if (session) this.files.set(session.meta.id, uri);
          return session?.meta;
        }),
    );
    return sessions.filter((s): s is SessionMeta => !!s).sort((a, b) => b.updated.localeCompare(a.updated));
  }

  async load(id: string): Promise<Session | undefined> {
    const uri = await this.fileOf(id);
    if (!uri) return undefined;
    try {
      return parseSession(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8"));
    } catch {
      return undefined;
    }
  }

  async save(session: Session): Promise<void> {
    const folder = await this.folder();
    if (!folder) return;
    let uri = this.files.get(session.meta.id);
    if (!uri) {
      uri = vscode.Uri.joinPath(folder, sessionFileName(session.meta));
      this.files.set(session.meta.id, uri);
    }
    await vscode.workspace.fs.createDirectory(folder);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(formatSession(session), "utf8"));
    this.changed.fire();
  }

  /** Loads, changes and saves one session's details (title, trash…). */
  async update(id: string, mutate: (meta: SessionMeta) => void): Promise<void> {
    const session = await this.load(id);
    if (!session) return;
    mutate(session.meta);
    await this.save(session);
  }

  async delete(id: string): Promise<void> {
    const uri = await this.fileOf(id);
    if (!uri) return;
    await vscode.workspace.fs.delete(uri);
    this.files.delete(id);
    this.changed.fire();
  }

  private async fileOf(id: string): Promise<vscode.Uri | undefined> {
    if (!this.files.has(id)) await this.list();
    return this.files.get(id);
  }
}
