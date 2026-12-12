import * as vscode from "vscode";
import { formatTokens, sumUsage } from "../ai/panel/usage.js";
import type { SessionMeta } from "./sessionFile.js";

const icon = (name: string, color: string) => new vscode.ThemeIcon(name, new vscode.ThemeColor(color));

/** An icon per kind of answer. */
const KIND_ICONS: Record<string, vscode.ThemeIcon> = {
  explain: icon("lightbulb", "charts.yellow"),
  playground: icon("beaker", "terminal.ansiCyan"),
  plot: icon("graph-line", "charts.green"),
  review: icon("sparkle", "terminal.ansiCyan"),
  why: icon("history", "charts.blue"),
  ask: icon("comment-discussion", "charts.blue"),
};

/** A study session's row in the sidebar: title, date and tokens; click to reopen it. */
export function sessionItem(s: SessionMeta, trashed: boolean, node: unknown): vscode.TreeItem {
  const archived = !trashed && !!s.archived;
  const item = new vscode.TreeItem(s.title, vscode.TreeItemCollapsibleState.None);
  const total = sumUsage(s.usage);
  const tokens = total.inputTokens + total.cacheReadTokens + total.cacheWriteTokens + total.outputTokens;
  item.description = [s.updated.slice(0, 10), tokens ? `${formatTokens(tokens)} tokens` : ""].filter(Boolean).join(" · ");
  item.iconPath = trashed
    ? icon("trash", "descriptionForeground")
    : archived
      ? icon("archive", "descriptionForeground")
      : (KIND_ICONS[s.kind] ?? icon("note", "charts.blue"));
  const about = s.code ? `\n\nAbout \`${s.code.path}:${s.code.startLine}\`` : "";
  item.tooltip = new vscode.MarkdownString(`**${s.title}**${about}\n\n${s.ai} · created ${s.created.slice(0, 10)}, last answer ${s.updated.slice(0, 10)}`);
  item.contextValue = trashed ? "session.trash" : archived ? "session.archive" : "session.active";
  item.command = { command: "codestudy.session.open", title: "Open study session", arguments: [node] };
  return item;
}
