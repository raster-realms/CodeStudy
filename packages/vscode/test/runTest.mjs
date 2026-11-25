// Runs the extension inside a real VS Code against a temporary git repo.
// Uses the installed VS Code when CODESTUDY_VSCODE (or the default Windows install path) exists, else downloads one.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";
import { Git, ReviewStore, addThread, makeComment, fileAtRevision } from "@codestudy/core";

const here = dirname(fileURLToPath(import.meta.url));
const repo = mkdtempSync(join(tmpdir(), "codestudy-ext-repo-"));
const userData = mkdtempSync(join(tmpdir(), "codestudy-ext-user-"));

const git = new Git(repo);
await git.run(["init", "-q", "-b", "main"]);
await git.run(["config", "user.name", "Tester"]);
await git.run(["config", "user.email", "t@example.com"]);
writeFileSync(join(repo, "car.ts"), "export function speed() {\n  return 1;\n}\n");
await git.run(["add", "."]);
await git.run(["commit", "-q", "-m", "add car"]);
writeFileSync(join(repo, "car.ts"), "export function speed() {\n  return 2;\n}\n");
await git.run(["commit", "-q", "-am", "faster car"]);

const store = new ReviewStore(git);
const review = await store.create({ title: "Faster car", author: "Tester", target: { kind: "commit", commit: "HEAD" } });
const head = review.revisions[0].sha;
const content = await fileAtRevision(git, head, "car.ts");
await store.update(review.id, (r) => {
  addThread(r, { path: "car.ts", revision: head, fileContent: content, startLine: 2, comment: makeComment("Claude", "ai", "Magic number?") });
  addThread(r, { path: "car.ts", revision: head, fileContent: content, startLine: 3, comment: makeComment("Claude", "ai", "Nitpick") });
});

// A stand-in for Lemon Squeezy's licence API: the key "GOOD-KEY" activates, anything else doesn't.
const licenceServer = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d)).on("end", () => {
    const good = new URLSearchParams(body).get("license_key") === "GOOD-KEY";
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify(
        good
          ? { activated: true, license_key: { status: "active" }, instance: { id: "inst-1" }, meta: { product_name: "CodeStudy", customer_name: "Test Studio" } }
          : { activated: false, error: "license_key not found." },
      ),
    );
  });
});
await new Promise((r) => licenceServer.listen(0, "127.0.0.1", r));

// A stand-in for LM Studio's OpenAI-compatible server. First it asks for two tools, one from the repo (read_file) and
// one from CodeStudy's MCP server (get_file); then it answers, saying whether both results came back.
const lmStudio = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d)).on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "test-coder" }] }));
    const { messages } = JSON.parse(body);
    const usage = { prompt_tokens: 500, completion_tokens: 50 };
    const results = messages.filter((m) => m.role === "tool").map((m) => m.content);
    if (!results.length) {
      const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
      const tool_calls = [call("1", "read_file", { path: "car.ts" }), call("2", "get_file", { path: "car.ts", revision: "HEAD" })];
      return res.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls } }], usage }));
    }
    const both = results.length === 2 && results.every((r) => r.includes("return 2;"));
    res.end(JSON.stringify({ choices: [{ message: { content: `Local answer. Tools worked: ${both}.` } }], usage }));
  });
});
await new Promise((r) => lmStudio.listen(0, "127.0.0.1", r));

const installed = process.env.CODESTUDY_VSCODE ?? join(homedir(), "AppData/Local/Programs/Microsoft VS Code/Code.exe");

let failed = false;
try {
  await runTests({
    vscodeExecutablePath: existsSync(installed) ? installed : undefined,
    extensionDevelopmentPath: resolve(here, ".."),
    extensionTestsPath: resolve(here, "suite.cjs"),
    launchArgs: [repo, "--disable-extensions", "--user-data-dir", userData, "--skip-welcome", "--skip-release-notes"],
    extensionTestsEnv: {
      CODESTUDY_TEST_REVIEW: review.id,
      CODESTUDY_TEST_HEAD: head,
      CODESTUDY_TEST_REPO: repo,
      CODESTUDY_FAKE_CLAUDE: resolve(here, "fake-claude.cmd"),
      CODESTUDY_FAKE_LOG: join(userData, "fake-claude-log.json"),
      CODESTUDY_LICENSE_API: `http://127.0.0.1:${licenceServer.address().port}`,
      CODESTUDY_LMSTUDIO_URL: `http://127.0.0.1:${lmStudio.address().port}/v1`,
    },
  });
} catch (e) {
  failed = true;
  console.error("Extension tests failed:", e);
} finally {
  licenceServer.close();
  lmStudio.close();
  rmSync(repo, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
