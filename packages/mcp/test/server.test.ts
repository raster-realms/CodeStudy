import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Git, ReviewStore } from "@codestudy/core";

// Starts the built server (dist/cli.js) as a real stdio process, the way Claude Code would.
const cli = resolve(__dirname, "../dist/cli.js");

let dir: string;
let client: Client;
let reviewId: string;

const textOf = (r: any): string => r.content[0].text;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "codestudy-mcp-"));
  const git = new Git(dir);
  await git.run(["init", "-q", "-b", "main"]);
  await git.run(["config", "user.name", "Alice"]);
  await git.run(["config", "user.email", "a@example.com"]);
  writeFileSync(join(dir, "car.ts"), "export function speed() {\n  return 1;\n}\n");
  await git.run(["add", "."]);
  await git.run(["commit", "-q", "-m", "add car"]);
  writeFileSync(join(dir, "car.ts"), "export function speed() {\n  return 2;\n}\n");
  await git.run(["commit", "-q", "-am", "faster car"]);
  const review = await new ReviewStore(git).create({
    title: "Faster car",
    author: "Alice",
    target: { kind: "commit", commit: "HEAD" },
  });
  reviewId = review.id;

  client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--repo", dir] }));
}, 30000);

afterAll(async () => {
  await client?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("codestudy MCP server", () => {
  it("exposes the review tools and prompt", async () => {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      ["add_comment", "get_commit", "get_diff", "get_file", "get_review", "list_reviews", "set_review_summary", "suggest_edit"].sort(),
    );
    const prompts = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(prompts).toContain("review-changes");
  });

  it("lists reviews and returns a diff", async () => {
    const list = JSON.parse(textOf(await client.callTool({ name: "list_reviews", arguments: {} })));
    expect(list[0].title).toBe("Faster car");
    const diff = textOf(await client.callTool({ name: "get_diff", arguments: { reviewId, path: "car.ts" } }));
    expect(diff).toContain("+  return 2;");
  });

  it("returns a commit with its message, diff and covering reviews", async () => {
    const res = JSON.parse(textOf(await client.callTool({ name: "get_commit", arguments: { revision: "HEAD" } })));
    expect(res.message).toBe("faster car");
    expect(res.patch).toContain("+  return 2;");
    expect(res.files).toEqual([{ path: "car.ts", status: "M" }]);
    expect(res.reviews.map((r: any) => r.id)).toEqual([reviewId]);
  });

  it("adds an AI comment as a suggestion and rejects bad ranges", async () => {
    const ok = await client.callTool({
      name: "add_comment",
      arguments: { reviewId, path: "car.ts", startLine: 2, body: "Magic number?", severity: "question" },
    });
    expect(ok.isError).toBeFalsy();
    const bad = await client.callTool({
      name: "add_comment",
      arguments: { reviewId, path: "car.ts", startLine: 50, body: "x" },
    });
    expect(bad.isError).toBe(true);

    const review = JSON.parse(textOf(await client.callTool({ name: "get_review", arguments: { reviewId } })));
    expect(review.threads).toHaveLength(1);
    expect(review.threads[0].comments[0]).toMatchObject({ authorKind: "ai", status: "suggested", author: "Claude" });
  });

  it("suggests an edit: one suggestion for every part, nothing applied, and refuses text that isn't there once", async () => {
    const edits = [{ oldText: "speed()", newText: "speed(): number" }, { oldText: "return 2;", newText: "return 3;" }];
    const ok = await client.callTool({ name: "suggest_edit", arguments: { reviewId, path: "car.ts", edits, note: "As asked." } });
    expect(textOf(ok)).toMatch(/car\.ts:1-2/);
    const review = await new ReviewStore(new Git(dir)).load(reviewId);
    const made = review!.threads.at(-1)!.comments[0];
    expect(made).toMatchObject({ authorKind: "ai", status: "suggested", edit: { startLine: 1, oldLines: ["export function speed() {", "  return 2;"] } });
    expect(made.edit!.newLines).toEqual(["export function speed(): number {", "  return 3;"]);
    expect(made.body).toMatch(/^As asked\./);
    const missing = await client.callTool({ name: "suggest_edit", arguments: { reviewId, path: "car.ts", edits: [{ oldText: "nope", newText: "x" }] } });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/not in the file/);
  });
});
