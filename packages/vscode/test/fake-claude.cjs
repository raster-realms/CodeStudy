// Stand-in for Claude Code in the integration tests. Speaks the same stream-json output, and connects to the
// CodeStudy MCP server through the --mcp-config file the extension wrote, so that path is tested for real.
const fs = require("node:fs");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

const args = process.argv.slice(2);
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const text = (r) => r.content[0].text;

async function main() {
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  if (process.env.CODESTUDY_FAKE_LOG) fs.writeFileSync(process.env.CODESTUDY_FAKE_LOG, JSON.stringify({ args, prompt }));

  const config = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8"));
  const server = config.mcpServers.codestudy;
  const client = new Client({ name: "fake-claude", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...server.env } }),
  );
  emit({ type: "system", subtype: "init", mcp_servers: [{ name: "codestudy", status: "connected" }] });

  const call = async (name, input) => {
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: name, name: `mcp__codestudy__${name}`, input }] } });
    return client.callTool({ name, arguments: input });
  };

  let result;
  const review = /Review CodeStudy review (cr-[0-9a-f]+)/.exec(prompt);
  const oneFile = /Review one file of CodeStudy review (cr-[0-9a-f]+): `([^`]+)`/.exec(prompt);
  if (oneFile) {
    await call("get_review", { reviewId: oneFile[1] });
    await call("get_diff", { reviewId: oneFile[1], path: oneFile[2] });
    await call("add_comment", { reviewId: oneFile[1], path: oneFile[2], startLine: 2, body: "File finding", severity: "question" });
    result = "## What changed in this file\n- speed\n\n## Issues\n- `car.ts:2` magic number";
  } else if (/only a "## UML" section/.test(prompt)) {
    result = "## UML\n```mermaid\nsequenceDiagram\n  Car->>Engine: speed()\n```\n- `car.ts:1` calls the engine";
  } else if (/only a "## Math" section/.test(prompt)) {
    result = "## Math\n$$v = 2$$";
  } else if (review) {
    const r = JSON.parse(text(await call("get_review", { reviewId: review[1] })));
    const path = r.files[0].path;
    await call("get_diff", { reviewId: r.id, path });
    await call("add_comment", { reviewId: r.id, path, startLine: 1, body: "Fake finding", severity: "defect" });
    const summary = "## What changed\n- `car.ts:2` speed doubled\n\n$$v = 2t$$";
    await call("set_review_summary", { reviewId: r.id, summary });
    result = summary;
  } else {
    result = "Linear interpolation: $a + (b - a)\\,t$.";
  }
  await client.close();
  emit({ type: "result", subtype: "success", is_error: false, result, duration_ms: 42 });
}

main().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
