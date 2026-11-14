import { describe, expect, it } from "vitest";
import { StreamParser, describeTool } from "../src/claude/stream.js";

const lines = [
  { type: "system", subtype: "init", mcp_servers: [{ name: "codestudy", status: "connected" }] },
  {
    type: "assistant",
    message: {
      content: [
        { type: "text", text: "Let me look." },
        { type: "tool_use", id: "1", name: "mcp__codestudy__get_diff", input: { reviewId: "cr-1", path: "car.ts" } },
      ],
    },
  },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", is_error: true, content: "boom" }] } },
  { type: "result", subtype: "success", is_error: false, result: "# Summary", duration_ms: 1200 },
].map((o) => JSON.stringify(o));

describe("StreamParser", () => {
  it("parses events across chunk boundaries", () => {
    const text = lines.join("\n") + "\n";
    const p = new StreamParser();
    const events = [...p.push(text.slice(0, 50)), ...p.push(text.slice(50)), ...p.end()];
    expect(events).toEqual([
      { kind: "init", mcpConnected: true, mcpStatus: "connected" },
      { kind: "text", text: "Let me look." },
      { kind: "tool", name: "mcp__codestudy__get_diff", input: { reviewId: "cr-1", path: "car.ts" } },
      { kind: "toolError", text: "boom" },
      { kind: "result", ok: true, text: "# Summary", durationMs: 1200 },
    ]);
  });

  it("reports a failed MCP server and ignores non-JSON noise", () => {
    const p = new StreamParser();
    const events = p.push(
      "warning: something\n" +
        JSON.stringify({ type: "system", subtype: "init", mcp_servers: [{ name: "codestudy", status: "failed" }] }) +
        "\n",
    );
    expect(events).toEqual([{ kind: "init", mcpConnected: false, mcpStatus: "failed" }]);
  });

  it("describes tool calls", () => {
    expect(describeTool("mcp__codestudy__get_diff", { path: "a.ts" })).toBe("Reading diff of a.ts");
    expect(describeTool("Grep", { pattern: "speed(" })).toBe('Searching for "speed("');
  });
});
