import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { globToRegExp } from "../src/ai/providers/localTools.js";
import { ServerUnreachableError, listModels, runToolLoop, stripThinking, type LoopTool } from "../src/ai/providers/openAiLoop.js";
import type { AiEvent } from "../src/ai/providers/provider.js";

let server: Server;
let base: string;
const requests: any[] = [];
/** How the stand-in server answers the next chat request. */
let mode: "tools" | "noTools" = "tools";

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "text-embedding-x" }, { id: "coder-7b" }] }));
      const r = JSON.parse(body);
      requests.push(r);
      if (mode === "noTools" && r.tools) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: { message: "This model does not support tools" } }));
      }
      const usage = { prompt_tokens: 100, completion_tokens: 10 };
      const sawTool = r.messages.some((m: any) => m.role === "tool");
      if (r.tools && !sawTool) {
        const call = { id: "c1", type: "function", function: { name: "double", arguments: '{"x": 21}' } };
        return res.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [call] } }], usage }));
      }
      const toolResult = r.messages.find((m: any) => m.role === "tool")?.content ?? "none";
      res.end(JSON.stringify({ choices: [{ message: { content: `<think>hmm</think>The answer is ${toolResult}.` } }], usage }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => server.close());

const double: LoopTool = {
  name: "double",
  description: "Doubles x",
  parameters: { type: "object", properties: { x: { type: "number" } } },
  describe: (a) => `Doubling ${a.x}`,
  run: async (a) => String(Number(a.x) * 2),
};

async function loop(tools: LoopTool[]) {
  const events: AiEvent[] = [];
  await runToolLoop({ baseUrl: base, model: "coder-7b", system: "sys", prompt: "go", tools, onEvent: (e) => events.push(e), signal: new AbortController().signal });
  return events;
}

describe("the tool loop for local models", () => {
  it("runs the tools the model asks for, sends the results back, and returns its answer without the thinking", async () => {
    mode = "tools";
    const events = await loop([double]);
    expect(events.find((e) => e.kind === "tool")).toEqual({ kind: "tool", name: "double", step: "Doubling 21" });
    const result = events.at(-1)!;
    expect(result).toMatchObject({ kind: "result", ok: true, text: "The answer is 42." });
    expect(result.kind === "result" && result.usage).toMatchObject({ inputTokens: 200, outputTokens: 20, turns: 2 });
    expect(requests.at(-1).tools[0].function.name).toBe("double");
  });

  it("asks again without tools when the model can't use them", async () => {
    mode = "noTools";
    const events = await loop([double]);
    expect(events.at(-1)).toMatchObject({ kind: "result", ok: true, text: "The answer is none." });
    expect(requests.at(-1).tools).toBeUndefined();
  });

  it("lists models, and reports an unreachable server", async () => {
    expect(await listModels(base)).toEqual(["text-embedding-x", "coder-7b"]);
    await expect(listModels("http://127.0.0.1:1/v1")).rejects.toBeInstanceOf(ServerUnreachableError);
  });

  it("strips reasoning and matches file globs", () => {
    expect(stripThinking("<think>a\nb</think>\nHi")).toBe("Hi");
    expect(globToRegExp("**/*.cs").test("Assets/Car/Tire.cs")).toBe(true);
    expect(globToRegExp("**/*.cs").test("Tire.cs")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
  });
});
