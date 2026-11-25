import { describe, expect, it } from "vitest";
import { formatSession, parseSession, sessionFileName, type Session } from "../src/sessions/sessionFile.js";

const session: Session = {
  meta: {
    id: "s-0123456789ab",
    title: "Explain: Grip -- the tire model",
    kind: "explain",
    created: "2026-11-25T10:00:00.000Z",
    updated: "2026-11-25T10:05:00.000Z",
    ai: "Claude Code",
    code: { path: "Tire.cs", startLine: 10, endLine: 20, code: "float Grip() { return 1; }", where: "in the working tree", scope: "method", name: "Grip" },
    remaining: ["math", "uml"],
    usage: [{ title: "Explain: Grip", usage: { inputTokens: 2, cacheReadTokens: 900, cacheWriteTokens: 98, outputTokens: 100 } }],
  },
  markdown: "It returns the grip.\n\n## UML\n```mermaid\nclassDiagram\n  Tire --> Road\n```",
};

describe("study session files", () => {
  it("are readable Markdown with the details hidden in a comment, and read back the same", () => {
    const text = formatSession(session);
    expect(text.split("\n")[0]).toMatch(/^<!-- codestudy-session \{.*\} -->$/);
    expect(text.split("\n")[1]).toBe("# Explain: Grip -- the tire model");
    expect(text.split("\n")[0]).not.toMatch(/\{.*--.*\}/); // "--" would end the HTML comment early
    expect(parseSession(text)).toEqual(session);
  });

  it("aren't confused with other Markdown", () => {
    expect(parseSession("# Notes\n\nJust a file.")).toBeUndefined();
    expect(parseSession("<!-- codestudy-session {broken -->\n# x\n")).toBeUndefined();
  });

  it("are named by date, title and id", () => {
    expect(sessionFileName(session.meta)).toBe("2026-11-25-explain-grip-the-tire-model-6789ab.md");
  });
});
