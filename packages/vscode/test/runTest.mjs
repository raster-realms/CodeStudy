// Runs the extension inside a real VS Code against a temporary git repo.
// Uses the installed VS Code when CODESTUDY_VSCODE (or the default Windows install path) exists, else downloads one.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    },
  });
} catch (e) {
  failed = true;
  console.error("Extension tests failed:", e);
} finally {
  rmSync(repo, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
