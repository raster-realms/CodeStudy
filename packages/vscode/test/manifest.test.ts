import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const commands = new Map<string, { title: string }>(pkg.contributes.commands.map((c: any) => [c.command, c]));
const menus: Record<string, { command: string; when?: string; group?: string }[]> = pkg.contributes.menus;
const IS_CLAUDE = "config.codestudy.ai.provider == 'claudeCode'";
const NOT_CLAUDE = "config.codestudy.ai.provider != 'claudeCode'";

describe("manifest", () => {
  it("every menu entry points at a declared command", () => {
    for (const [menu, entries] of Object.entries(menus)) {
      for (const e of entries) expect(commands.has(e.command), `${menu}: ${e.command}`).toBe(true);
    }
  });

  it("menus show Claude-named commands for Claude Code and neutral twins for other providers", () => {
    for (const [menu, entries] of Object.entries(menus)) {
      if (menu === "commandPalette") continue;
      for (const e of entries.filter((x) => x.command.startsWith("codestudy.claude."))) {
        expect(e.when, `${menu}: ${e.command}`).toContain(IS_CLAUDE);
        const twin = e.command.replace("codestudy.claude.", "codestudy.ai.");
        const expected = e.when!.replace(IS_CLAUDE, NOT_CLAUDE);
        expect(entries.some((x) => x.command === twin && x.when === expected && x.group === e.group), `${menu}: ${twin}`).toBe(true);
      }
      // "||" binds looser than "&&" in when clauses, so it would escape the provider condition.
      for (const e of entries) expect(e.when ?? "", `${menu}: ${e.command}`).not.toContain("||");
    }
  });

  it("twins have neutral titles", () => {
    for (const [id, c] of commands) {
      if (!id.startsWith("codestudy.ai.")) continue;
      expect(c.title, id).not.toMatch(/Claude/);
      expect(commands.has(id.replace("codestudy.ai.", "codestudy.claude.")), id).toBe(true);
    }
  });

  it("the provider setting defaults to Claude Code", () => {
    const sections = [pkg.contributes.configuration].flat();
    const setting = sections.map((s: any) => s.properties["codestudy.ai.provider"]).find(Boolean);
    expect(setting.default).toBe("claudeCode");
    expect(setting.enum).toContain("claudeCode");
  });

  it("the response length setting matches the lengths the prompts know", async () => {
    const { RESPONSE_LENGTHS } = await import("../src/ai/length.js");
    const sections = [pkg.contributes.configuration].flat();
    const setting = sections.map((s: any) => s.properties["codestudy.ai.responseLength"]).find(Boolean);
    expect(setting.enum).toEqual([...RESPONSE_LENGTHS]);
    expect(setting.default).toBe("normal");
  });
});
