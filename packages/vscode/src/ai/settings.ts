import * as vscode from "vscode";
import { RESPONSE_LENGTHS, type ResponseLength } from "./length.js";
import { ClaudeCodeProvider } from "./providers/claudeCode.js";
import { LmStudioProvider } from "./providers/lmStudio.js";
import type { AiProvider } from "./providers/provider.js";

const config = () => vscode.workspace.getConfiguration("codestudy");

/**
 * Every provider, keyed by its `codestudy.ai.provider` value. To add one: implement AiProvider in providers/, add it
 * here, and add its value to the `codestudy.ai.provider` enum in package.json.
 */
const PROVIDERS: Record<string, (c: vscode.WorkspaceConfiguration) => AiProvider> = {
  claudeCode: (c) =>
    new ClaudeCodeProvider({
      exe: c.get<string>("claudePath")?.trim() || "claude",
      model: c.get<string>("claudeModel")?.trim() || undefined,
    }),
  lmStudio: (c) =>
    new LmStudioProvider({
      url: c.get<string>("lmStudio.url")?.trim() || "http://localhost:1234/v1",
      model: c.get<string>("lmStudio.model")?.trim() || undefined,
    }),
};

/** The provider chosen in settings, read fresh for every run. An unknown value falls back to Claude Code. */
export function currentProvider(): AiProvider {
  const c = config();
  return (PROVIDERS[c.get<string>("ai.provider") ?? ""] ?? PROVIDERS.claudeCode)(c);
}

export const LENGTH_SETTING = "codestudy.ai.responseLength";

/** The answer length chosen in settings or with the answer panel's slider. */
export function currentLength(): ResponseLength {
  const value = config().get<string>("ai.responseLength");
  return RESPONSE_LENGTHS.find((l) => l === value) ?? "normal";
}

/** The panels' accent colours: a gradient (a → b) for buttons and badges, and a solid one for sliders and charts. */
export interface Accent {
  a: string;
  b: string;
  solid: string;
}

const ACCENTS: Record<string, Accent> = {
  purple: { a: "#7c3aed", b: "#db2777", solid: "#a855f7" },
  blue: { a: "#2563eb", b: "#06b6d4", solid: "#3b82f6" },
  green: { a: "#059669", b: "#84cc16", solid: "#10b981" },
  orange: { a: "#ea580c", b: "#f59e0b", solid: "#f97316" },
  pink: { a: "#db2777", b: "#f43f5e", solid: "#ec4899" },
  teal: { a: "#0d9488", b: "#0ea5e9", solid: "#14b8a6" },
  // Follows the colour theme's own button colour.
  theme: { a: "var(--vscode-button-background)", b: "var(--vscode-button-background)", solid: "var(--vscode-focusBorder)" },
};

export const ACCENT_SETTING = "codestudy.ui.accentColor";

export function currentAccent(): Accent {
  return ACCENTS[config().get<string>("ui.accentColor") ?? ""] ?? ACCENTS.purple;
}

export function setLength(length: ResponseLength): Thenable<void> {
  return config().update("ai.responseLength", length, vscode.ConfigurationTarget.Global);
}
