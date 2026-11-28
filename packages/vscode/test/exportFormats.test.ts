import { describe, expect, it } from "vitest";
import { slug, toHtml, toMarkdown, type SessionExport } from "../src/ai/panel/exportFormats.js";

const session: SessionExport = {
  title: "Explain: speed()",
  ai: "Claude Code",
  date: new Date("2026-11-25T10:00:00Z"),
  markdown: "It doubles.\n\n## UML\n```mermaid\nsequenceDiagram\n  A->>B: hi\n```\n\n$$v = 2t$$",
  usage: {
    rows: [{ title: "Explain | speed", input: "1k", cached: "90%", output: "100", cost: "$0.01" }],
  },
};

describe("export formats", () => {
  it("makes file-safe names", () => {
    expect(slug("Explain: speed()")).toBe("explain-speed");
    expect(slug("🧮 Math — Grip über alles")).toBe("math-grip-über-alles");
    expect(slug("***")).toBe("codestudy");
  });

  it("keeps diagrams and math as source in Markdown, with the usage table", () => {
    const md = toMarkdown(session);
    expect(md).toMatch(/^# Explain: speed\(\)\n\n_Exported from CodeStudy · 2026-11-25 · Claude Code_/);
    expect(md).toContain("```mermaid\nsequenceDiagram");
    expect(md).toContain("$$v = 2t$$");
    expect(md).toContain("| Explain \\| speed | 1k | 90% | 100 | $0.01 |");
  });

  it("leaves the usage table out when there was no run", () => {
    expect(toMarkdown({ ...session, usage: { rows: [] } })).not.toContain("Token usage");
  });

  it("wraps the drawn answer in a standalone page with escaped title", () => {
    const html = toHtml({ ...session, title: "a <b>" }, "<p>drawn <svg></svg></p>", true);
    expect(html).toContain("<title>a &lt;b&gt;</title>");
    expect(html).toContain("<p>drawn <svg></svg></p>");
    expect(html).toMatch(/katex@[\d.]+\/dist\/katex\.min\.css/);
    expect(html).toContain("background: #1e1e1e"); // dark theme follows the panel
  });

  it("carries the notebook's look into the web page, without letting CSS close its <style>", () => {
    const look = { theme: "--vscode-editor-background: #111;", bodyClass: "vscode-dark", css: ".cell { color: red; } /* </style><script> */" };
    const html = toHtml(session, "<section class=\"cell\"></section>", true, look);
    expect(html).toContain(":root { --vscode-editor-background: #111; }");
    expect(html).toContain('<body class="vscode-dark">');
    expect(html).toContain('<main id="cells">');
    expect(html).not.toContain("</style><script>");
  });
});
