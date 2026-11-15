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
  assert.equal(magic.label, "📝 Note");
  assert.equal(magic.comments[0].label, "✨ AI suggestion");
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
  assert.equal(resolved.label, "📝 Note · ✅ resolved");
  assert.equal(resolved.comments[0].label, "✨ AI");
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

  // 6. "Review with Claude" runs Claude Code (a stand-in here) with the bundled MCP server; its comment and
  //    summary land in the review, and the answer panel shows the markdown result.
  const fs = require("node:fs");
  await vscode.workspace
    .getConfiguration("codestudy")
    .update("claudePath", process.env.CODESTUDY_FAKE_CLAUDE, vscode.ConfigurationTarget.Global);
  const reviewObj = await store.load(reviewId);
  await vscode.commands.executeCommand("codestudy.claude.review", { review: reviewObj });
  let answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", `panel status: ${answer.statusText}\n${answer.markdown}`);
  assert.match(answer.markdown, /## What changed/);
  assert.deepEqual(answer.steps, [
    `Reading review ${reviewId}`,
    "Reading diff of car.ts",
    "Commenting on car.ts:1",
    "Writing the review summary",
  ]);
  const afterReview = await store.load(reviewId);
  assert.match(afterReview.summary, /What changed/);
  const fake = afterReview.threads.find((t) => t.comments[0].body === "Fake finding");
  assert.ok(fake, "Claude's comment saved through the bundled MCP server");
  assert.equal(fake.comments[0].status, "suggested");
  assert.equal(fake.severity, "defect");
  const log = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  for (const flag of ["-p", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(log.args.includes(flag), flag);
  assert.equal(log.args[log.args.indexOf("--allowedTools") + 1], "mcp__codestudy__*,Read,Grep,Glob");
  assert.match(log.args[log.args.indexOf("--disallowedTools") + 1], /Bash/);
  assert.match(log.prompt, new RegExp(`Review CodeStudy review ${reviewId}`));
  console.log("ok - Review with Claude");

  // 7. "Explain with Claude" on a selection in a diff document sends the code and where it comes from.
  const editor = await vscode.window.showTextDocument(doc);
  editor.selection = new vscode.Selection(0, 0, 2, 1);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.markdown, /Linear interpolation/);
  const explainLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(explainLog.prompt, /`car\.ts:1-3`/);
  assert.match(explainLog.prompt, new RegExp(`at commit ${head.slice(0, 7)} \\(in review ${reviewId}\\)`));
  assert.match(explainLog.prompt, /return 2;/);
  assert.match(explainLog.prompt, /ONE paragraph/);
  assert.deepEqual(answer.actions, ["math", "examples", "used", "uml"], "section buttons offered");
  console.log("ok - Explain with Claude gives one paragraph and section buttons");

  // 7b. Section buttons add their section below the paragraph; the UML one draws a Mermaid diagram.
  await vscode.commands.executeCommand("codestudy._answerAction", "math");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.markdown, /^Linear interpolation[\s\S]*## Math/);
  assert.deepEqual(answer.actions, ["examples", "used", "uml"], "a used button goes away");
  await vscode.commands.executeCommand("codestudy._answerAction", "uml");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.markdown, /```mermaid/);
  assert.match(JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8")).prompt, /sequenceDiagram/);
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._lastAnswer")).diagrams > 0, "the diagram to draw");
  console.log("ok - Math and UML buttons, diagram drawn");

  // 7c. No selection: the method around the cursor is found (braces here, no language server), selected, explained.
  let ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 4, 1, 4);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  let fakeLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(fakeLog.prompt, /This method \(`speed`\), from `car\.ts:1-3`/);
  assert.equal(ed.selection.start.line, 0, "method highlighted from its header");
  assert.equal(ed.selection.end.line, 2, "to its closing brace");
  console.log("ok - Explain finds and highlights the method");

  // 7d. One line: just a short explanation, no buttons.
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 2, 1, 9);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  fakeLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(fakeLog.prompt, /Explain what this line does/);
  assert.match(fakeLog.prompt, /`car\.ts:2`/);
  assert.deepEqual(answer.actions, [], "no section buttons for a line");
  console.log("ok - a single line gets only an explanation");

  // 7e. Review one file from its diff: comments land on that file, the review summary stays as it was.
  const summaryBefore = (await store.load(reviewId)).summary;
  await vscode.commands.executeCommand("codestudy.claude.reviewFile", uri);
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.markdown, /What changed in this file/);
  const afterFile = await store.load(reviewId);
  assert.ok(afterFile.threads.some((t) => t.comments[0].body === "File finding" && t.anchor.path === "car.ts"));
  assert.equal(afterFile.summary, summaryBefore);
  console.log("ok - Review This File with Claude");

  // 8. A missing Claude Code shows the install help instead of failing silently.
  await vscode.workspace
    .getConfiguration("codestudy")
    .update("claudePath", "C:\\nowhere\\claude.exe", vscode.ConfigurationTarget.Global);
  await vscode.window.showTextDocument(doc); // the previous answer panel took focus
  await vscode.commands.executeCommand("codestudy.claude.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "error");
  assert.match(answer.markdown, /Claude Code not found/);
  console.log("ok - missing Claude Code is explained");

  console.log("all extension tests passed");
};
