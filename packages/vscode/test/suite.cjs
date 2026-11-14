// Runs inside VS Code (extension host). Plain assertions, no test framework needed.
// The repo prepared by runTest.mjs has one review with two AI suggestions on car.ts (lines 2 and 3).
const assert = require("node:assert/strict");
const vscode = require("vscode");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

exports.run = async function run() {
  const reviewId = process.env.CODESTUDY_TEST_REVIEW;
  const head = process.env.CODESTUDY_TEST_HEAD;
  const repo = process.env.CODESTUDY_TEST_REPO;
  const { Git, ReviewStore } = await import("@codestudy/core");
  const store = new ReviewStore(new Git(repo));
  const stored = async () => (await store.load(reviewId)).threads;

  const ext = vscode.extensions.getExtension("codestudy.codestudy");
  assert.ok(ext, "extension is loaded");
  await ext.activate();

  const uri = vscode.Uri.from({
    scheme: "codestudy",
    path: "/car.ts",
    query: new URLSearchParams({ rev: head, review: reviewId }).toString(),
  });
  const threads = async () => vscode.commands.executeCommand("codestudy._renderedThreads", uri.toString());
  const byBody = async (body) => (await threads()).find((t) => t.comments[0].body.value === body);
  const settle = (what, check) => waitFor(async () => check(await threads()), what);

  // 1. Opening the review's diff document shows the stored AI suggestions.
  const doc = await vscode.workspace.openTextDocument(uri);
  assert.equal(doc.getText(), "export function speed() {\n  return 2;\n}\n", "virtual document serves the file at the revision");
  await vscode.window.showTextDocument(doc);
  await settle("both AI threads to render", (ts) => ts.length === 2);
  const magic = await byBody("Magic number?");
  assert.equal(magic.range.start.line, 1, "anchored on line 2");
  assert.equal(magic.label, "Note");
  assert.equal(magic.comments[0].label, "AI suggestion");
  assert.equal(magic.comments[0].contextValue, "suggested", "accept/dismiss buttons show for suggestions");
  console.log("ok - AI suggestions rendered in the diff document");

  // 2. Writing a new comment saves it to the review and renders it.
  const scratch = vscode.comments.createCommentController("codestudy-test", "test");
  const draft = scratch.createCommentThread(uri, new vscode.Range(0, 0, 0, 0), []);
  await vscode.commands.executeCommand("codestudy.comment.create", { thread: draft, text: "Rename to maxSpeed?" });
  scratch.dispose();
  const mine = (await stored()).find((t) => t.comments[0].body === "Rename to maxSpeed?");
  assert.ok(mine, "human comment saved");
  assert.equal(mine.anchor.startLine, 1);
  assert.equal(mine.comments[0].authorKind, "human");
  assert.equal(mine.comments[0].status, "active");
  assert.equal(mine.comments[0].author, "Tester", "author comes from git config");
  await settle("the new thread to render", (ts) => ts.length === 3);
  console.log("ok - human comment saved and rendered");

  // 3. Accept, reply and resolve through the real command handlers.
  await vscode.commands.executeCommand("codestudy.comment.accept", (await byBody("Magic number?")).comments[0]);
  await vscode.commands.executeCommand("codestudy.comment.reply", { thread: await byBody("Magic number?"), text: "Fixed, thanks" });
  await vscode.commands.executeCommand("codestudy.thread.resolve", await byBody("Magic number?"));
  const magicStored = (await stored()).find((t) => t.comments[0].body === "Magic number?");
  assert.equal(magicStored.comments[0].status, "active", "suggestion accepted");
  assert.equal(magicStored.comments[1].body, "Fixed, thanks");
  assert.equal(magicStored.resolved, true);
  const resolved = await waitFor(async () => {
    const t = await byBody("Magic number?");
    return t && t.contextValue === "resolved" && t.comments.length === 2 ? t : null;
  }, "the resolved thread to re-render");
  assert.equal(resolved.label, "Note · resolved");
  assert.equal(resolved.comments[0].label, "AI");
  console.log("ok - accept, reply and resolve saved and re-rendered");

  // 4. Reopen it again.
  await vscode.commands.executeCommand("codestudy.thread.reopen", resolved);
  assert.equal((await stored()).find((t) => t.comments[0].body === "Magic number?").resolved, false);
  console.log("ok - reopen");

  // 5. Dismissing the only comment of a thread hides the thread, but keeps it in the store.
  await vscode.commands.executeCommand("codestudy.comment.dismiss", (await byBody("Nitpick")).comments[0]);
  await settle("the dismissed thread to disappear", (ts) => ts.length === 2 && !ts.some((t) => t.comments[0].body.value === "Nitpick"));
  assert.equal((await stored()).find((t) => t.comments[0].body === "Nitpick").comments[0].status, "dismissed");
  console.log("ok - dismiss");

  console.log("all extension tests passed");
};
