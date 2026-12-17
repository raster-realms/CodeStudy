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
  // A Playground that starts a notebook runs without tools.
  if (server) await client.connect(
    new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...server.env } }),
  );
  emit({ type: "system", subtype: "init", mcp_servers: [{ name: "codestudy", status: "connected" }].slice(server ? 0 : 1) });

  const call = async (name, input) => {
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: name, name: `mcp__codestudy__${name}`, input }] } });
    return client.callTool({ name, arguments: input });
  };

  let result;
  const review = /Review CodeStudy review (cr-[0-9a-f]+)/.exec(prompt);
  const oneFile = /Review one file of CodeStudy review (cr-[0-9a-f]+): `([^`]+)`/.exec(prompt);
  // A notebook cell (src/ai/notebook/prompts.ts): answered in the JSON format, by cell type.
  const cell = /^(Chat|Math|Diagram|Pseudocode|Where used|Change) question: (.*)/m.exec(prompt);
  const cellQuestion = cell?.[2] ?? "";
  // Resuming a conversation Claude Code no longer has: its error, so the extension starts a new one.
  if (args.includes("--resume") && /lose the thread/.test(cellQuestion)) {
    await client.close();
    emit({ type: "result", subtype: "error", is_error: true, result: `No conversation found with session ID: ${args[args.indexOf("--resume") + 1]}` });
    return;
  }
  if (cell && /make it return (\d+)/i.test(cellQuestion)) {
    // A change asked for in a review's chat: suggested in the review.
    const n = /make it return (\d+)/i.exec(cellQuestion)[1];
    await call("suggest_edit", { reviewId: process.env.CODESTUDY_TEST_REVIEW, path: "car.ts", edits: [{ oldText: "return 2;", newText: `return ${n};` }], note: "As you asked." });
    result = "```json\n" + JSON.stringify({ blocks: [{ type: "answer", text: `Suggested: it returns ${n}. Approve it in the review.` }], next: {} }) + "\n```";
  } else if (cell && /prose please/.test(cellQuestion)) {
    result = "Just prose, not the JSON asked for.";
  } else if (cell) {
    const next = { chat: "Why double it?", math: "How is speed doubled?", plot: "Speed against time" };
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
    const focus = /"focus": "path/.test(prompt) ? "car.ts:1-3 method speed" : undefined;
    result = "```json\n" + JSON.stringify({ blocks, next, focus }) + "\n```";
  } else if (oneFile) {
    await call("get_review", { reviewId: oneFile[1] });
    await call("get_diff", { reviewId: oneFile[1], path: oneFile[2] });
    await call("add_comment", { reviewId: oneFile[1], path: oneFile[2], startLine: 2, body: "File finding", severity: "question" });
    result = "## What changed in this file\n- speed\n\n## Issues\n- `car.ts:2` magic number";
  } else if (/Write the setup[\s\S]*\/\/ plot:/.test(prompt)) {
    result = `\`\`\`js
// title: Speed curves
function twice() { return speed(); }
function run(speed, boost, gain) { const g = gain * twice() * (boost ? 2 : 1); return { doubled: speed * g, squared: speed * speed }; }
// range: speed 0..100 step 1 km/h
// range: gain 1..3 step 0.5
// example: Usual | a typical speed | 10, false, 1
// plot: Doubled against speed, with and without boost | boost doubles the slope | speed -> doubled | boost
// plot: Both outputs against speed | linear vs quadratic | speed -> doubled, squared
\`\`\``;
  } else if (/Write the setup that runs this code/.test(prompt)) {
    // Calls speed() three times (a step on line 2 each), with a hang switch so the tests can check the time limit.
    // The first answer to "with negative speeds" doesn't run: the extension sends the error back once.
    const broken = /with negative speeds/.test(prompt);
    result = `\`\`\`js
// title: Speed
function twice() { speed(); speed(); return speed(); }
function run(speed, hang) { while (hang) {} return { doubled: speed * ${broken ? "nowhere()" : "twice()"} }; }
// range: speed -100..100 step 1 km/h
// example: Slow | a gentle start | 10, false
// example: Fast | near the top | 90, false
// note: Ignores the engine
\`\`\``;
  } else if (/^The simulator stopped:/.test(prompt)) {
    result = "```js\n// title: Speed\nfunction twice() { return speed(); }\nfunction run(speed, hang) { return { doubled: speed * twice() }; }\n// example: Slow | backwards | -10, false\n```";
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
  if (server) await client.close();
  // Usage in Claude Code's shape: 1,000 input tokens (900 from the cache) and 100 output tokens per run.
  const usage = { input_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 100 };
  emit({ type: "result", subtype: "success", is_error: false, result, duration_ms: 42, num_turns: 2, total_cost_usd: 0.012, usage });
}

main().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
