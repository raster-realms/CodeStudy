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
  // A notebook cell (src/ai/notebook/prompts.ts): answered in the JSON format, by cell type.
  // A first cell ("This is one cell…") or one that continues the notebook's conversation ("Next cell of the notebook").
  const cell = /(?:This is one cell of a CodeStudy notebook[\s\S]*?This cell is|Next cell of the notebook): ([^.]+)\./.exec(prompt);
  const cellQuestion = /The user asks: (.*)/.exec(prompt)?.[1] ?? "";
  // Resuming a conversation Claude Code no longer has: its error, so the extension starts a new one.
  if (args.includes("--resume") && /lose the thread/.test(cellQuestion)) {
    await client.close();
    emit({ type: "result", subtype: "error", is_error: true, result: `No conversation found with session ID: ${args[args.indexOf("--resume") + 1]}` });
    return;
  }
  if (cell && /prose please/.test(cellQuestion)) {
    result = "Just prose, not the JSON asked for.";
  } else if (cell) {
    const proposals = { chat: ["Why double it?"], math: ["How is speed doubled?"], pseudo: ["As pseudocode"], uml: ["Who calls speed?"], used: ["Where is speed used?"], playground: ["Try different speeds"], plot: ["Speed against time"] };
    const blocks = {
      Chat: [
        { type: "answer", text: "Linear interpolation between two speeds." },
        { type: "points", items: [{ text: "Returns the doubled speed", why: "it was 1 before", ref: "car.ts:2" }, { text: "Ends here", ref: ":3" }, { text: "Gone", ref: "nope.ts:1" }] },
        { type: "question", text: "Speed or doubling?", options: ["Speed", "Doubling"] },
      ],
      Math: [{ type: "answer", text: "It doubles." }, { type: "formula", latex: "v = 2t", symbols: [{ symbol: "v", code: "speed", meaning: "the result" }], ref: "car.ts:2" }],
      Diagram: [{ type: "answer", text: "Car calls the engine." }, { type: "diagram", mermaid: "sequenceDiagram\n  Car->>Engine: speed()" }],
      Pseudocode: [{ type: "answer", text: "One step." }, { type: "code", lang: "text", code: "RETURN 2" }],
      "Where used": [{ type: "answer", text: "Nowhere yet." }, { type: "points", items: [{ text: "No callers", ref: "car.ts:1" }] }],
    }[cell[1]] ?? [{ type: "answer", text: "Answer." }];
    const focus = /"focus": the one function/.test(prompt) ? "car.ts:1-3 method speed" : undefined;
    result = "```json\n" + JSON.stringify({ blocks, proposals, focus }) + "\n```";
  } else if (oneFile) {
    await call("get_review", { reviewId: oneFile[1] });
    await call("get_diff", { reviewId: oneFile[1], path: oneFile[2] });
    await call("add_comment", { reviewId: oneFile[1], path: oneFile[2], startLine: 2, body: "File finding", severity: "question" });
    result = "## What changed in this file\n- speed\n\n## Issues\n- `car.ts:2` magic number";
  } else if (/only a "## UML" section/.test(prompt)) {
    result = "## UML\n```mermaid\nsequenceDiagram\n  Car->>Engine: speed()\n```\n- `car.ts:1` calls the engine";
  } else if (/only a "## Math" section/.test(prompt)) {
    result = "## Math\n$$v = 2$$";
  } else if (/Build "Examples & Playground"/.test(prompt)) {
    // A port that records its steps (lines 1-3 of car.ts), with a hang switch so the tests can check the time limit.
    const spec = {
      title: "Speed",
      inputs: [
        { name: "speed", label: "Speed", kind: "number", min: 0, max: 100, step: 1, default: 10 },
        { name: "hang", label: "Hang", kind: "boolean", default: false },
      ],
      outputs: [{ name: "doubled", label: "Doubled" }],
      code:
        // Steps: lines 1, 2 and 3 of speed().
        "function run(input) {\n  if (input.hang) while (true) {}\n  const trace = [{ line: 1, note: 'enter speed()', vars: { speed: input.speed } }];\n" +
        "  const doubled = input.speed * 2;\n  trace.push({ line: 2, note: 'double it', vars: { doubled } });\n" +
        "  trace.push({ line: 3, note: 'return it', vars: {} });\n  return { doubled, trace };\n}",
      examples: [
        { name: "Slow", kind: "typical", description: "a gentle start", values: { speed: 10 }, expected: "doubled = 20" },
        { name: "Fast", kind: "edge", description: "near the top", values: { speed: 90 }, expected: "doubled = 180" },
      ],
      notes: ["Ignores the engine"],
    };
    result = "```json\n" + JSON.stringify(spec, null, 2) + "\n```";
  } else if (/Suggest what's worth plotting/.test(prompt)) {
    const spec = {
      title: "Speed curves",
      inputs: [
        { name: "speed", label: "Speed", kind: "number", min: 0, max: 100, step: 1, default: 10 },
        { name: "boost", label: "Boost", kind: "boolean", default: false },
        { name: "gain", label: "Gain", kind: "number", min: 1, max: 3, step: 0.5, default: 2 },
      ],
      outputs: [{ name: "doubled", label: "Doubled" }, { name: "squared", label: "Squared" }],
      code: "function run(input) { const g = input.gain * (input.boost ? 2 : 1); return { doubled: input.speed * g, squared: input.speed * input.speed }; }",
      plots: [
        { title: "Doubled against speed, with and without boost", why: "boost doubles the slope", x: "speed", ys: ["doubled"], compare: "boost" },
        { title: "Both outputs against speed", why: "linear vs quadratic", x: "speed", ys: ["doubled", "squared"] },
      ],
      notes: [],
    };
    result = "```json\n" + JSON.stringify(spec) + "\n```";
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
  // Usage in Claude Code's shape: 1,000 input tokens (900 from the cache) and 100 output tokens per run.
  const usage = { input_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 100 };
  emit({ type: "result", subtype: "success", is_error: false, result, duration_ms: 42, num_turns: 2, total_cost_usd: 0.012, usage });
}

main().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
