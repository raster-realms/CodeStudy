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

  const ext = vscode.extensions.getExtension("raster-realms.codestudy");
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
  assert.equal(vscode.workspace.getConfiguration("codestudy").get("ai.provider"), "claudeCode", "Claude Code is the default AI provider");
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
  assert.match(explainLog.prompt, /ONE paragraph \(2 to 3 sentences/, "brief by default");
  assert.match(explainLog.prompt, /Length: brief\./, "the brief length rule by default");
  assert.deepEqual(answer.actions, ["pseudo", "math", "playground", "plot", "used", "uml"], "section buttons offered");
  console.log("ok - Explain with Claude gives one paragraph and section buttons");

  // 7b. Section buttons add their section below the paragraph; the UML one draws a Mermaid diagram.
  await vscode.commands.executeCommand("codestudy._answerAction", "pseudo");
  assert.match(JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8")).prompt, /only a "## Pseudocode" section/);
  await vscode.commands.executeCommand("codestudy._answerAction", "math");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.markdown, /^## 💬 Chat\nLinear interpolation[\s\S]*## Math/, "the paragraph is the Chat section");
  assert.deepEqual(answer.actions, ["playground", "plot", "used", "uml"], "used buttons go away");
  // Token usage: three runs so far (explanation, Pseudocode, Math), 1,000 in / 100 out each in the stand-in.
  assert.equal(answer.usage.badge, "Σ 3.3k tokens · $0.04");
  // (A selection has no method name, so the first run is titled by its first line.)
  assert.deepEqual(answer.usage.rows.map((r) => r.title), ["Explain: export function speed() {", "📝 Pseudocode", "🧮 Math"]);
  assert.deepEqual(answer.usage.total, { title: "Total", input: "3k", cached: "90%", output: "300", cost: "$0.04" });
  await vscode.commands.executeCommand("codestudy._answerAction", "uml");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.markdown, /```mermaid/);
  assert.match(JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8")).prompt, /sequenceDiagram/);
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._lastAnswer")).diagrams > 0, "the diagram to draw");
  // The answer is made of blocks: the Math section's formula and the UML diagram are blocks of their own.
  assert.ok(answer.blocks.includes("formula") && answer.blocks.includes("diagram"), `blocks: ${answer.blocks}`);
  console.log("ok - Math and UML buttons, diagram drawn");

  // 7a. Export the study session: Markdown keeps sources, HTML and SVG carry the drawn diagram.
  const outDir = require("node:path").join(require("node:os").tmpdir(), `codestudy-export-${Date.now()}`);
  const exported = (format) => vscode.commands.executeCommand("codestudy._exportAnswer", format, outDir);
  const [mdFile] = await exported("markdown");
  const md = fs.readFileSync(mdFile, "utf8");
  assert.match(md, /^# Explain: export function speed\(\) \{\n\n_Exported from CodeStudy · \d{4}-\d\d-\d\d · Claude Code_/);
  assert.match(md, /## Math[\s\S]*```mermaid/);
  assert.match(md, /Token usage[\s\S]*\| 🧮 Math \|/);
  const [htmlFile] = await exported("html");
  assert.match(fs.readFileSync(htmlFile, "utf8"), /<svg[^>]*>/, "the web page has the diagram drawn");
  const svgFiles = await exported("svg");
  assert.equal(svgFiles.length, 1);
  assert.match(fs.readFileSync(svgFiles[0], "utf8"), /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  fs.rmSync(outDir, { recursive: true, force: true });
  console.log("ok - export as Markdown, web page and SVG");

  // 7b2. Examples & Playground, live in the answer as a section of its own (not the JSON): the first example loads,
  //      the port runs in its worker and records steps to step through. Moving a control recomputes; a hanging port
  //      is stopped.
  await vscode.commands.executeCommand("codestudy._answerAction", "playground");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.markdown, /## 🧪 Examples & Playground: Speed\n/);
  assert.equal(answer.blocks.at(-1), "tool", "the Playground is drawn in the answer");
  assert.doesNotMatch(answer.markdown, /```json/, "the spec isn't shown as JSON");
  assert.ok(!answer.actions.includes("playground"), "the button goes away once used");
  const playground = () => vscode.commands.executeCommand("codestudy._playground");
  const outputIs = (n) => waitFor(async () => (await playground())?.outputs?.doubled === n, `doubled = ${n}`);
  await outputIs(20); // the first example, "Slow"
  let pg = await playground();
  assert.deepEqual(pg.examples, ["Slow", "Fast"]);
  assert.equal(pg.steps, 3, "three recorded steps");
  assert.equal(await vscode.commands.executeCommand("codestudy._playgroundEditorStep"), undefined, "the editor isn't touched until you step");
  await vscode.commands.executeCommand("codestudy._playgroundStep", 1);
  await waitFor(async () => (await playground())?.line === 2, "step 2 to be on line 2");
  // Stepping happens in the real file: car.ts is shown, on line 2.
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playgroundEditorStep"))?.line === 2, "the editor to show step 2");
  const editorStep = await vscode.commands.executeCommand("codestudy._playgroundEditorStep");
  assert.match(editorStep.editor ?? "", /\/car\.ts$/, `shown in car.ts: ${JSON.stringify(editorStep)}`);
  assert.ok(vscode.window.visibleTextEditors.some((e) => e.document.uri.path.endsWith("/car.ts")), "car.ts is visible");
  // Debugger moves: step 2 is inside a call (depth 1). Over skips it, Out leaves it, To cursor runs to the cursor's line.
  const move = async (go, index, why) => {
    await vscode.commands.executeCommand("codestudy._playgroundMove", go);
    await waitFor(async () => (await playground())?.step === index, `${why} (step ${index + 1})`);
  };
  pg = await playground();
  assert.deepEqual(pg.stack, ["double", "speed"], "the call stack, innermost first");
  await move("first", 0, "back to the start");
  await move("over", 2, "Over skips the call");
  await move("back", 1, "Back");
  await move("out", 2, "Out returns to the caller");
  await move("into", 2, "Into stops at the last step");
  const carEditor = vscode.window.visibleTextEditors.find((e) => e.document.uri.path.endsWith("/car.ts"));
  carEditor.selection = new vscode.Selection(1, 0, 1, 0); // the cursor on line 2
  await move("cursor", 1, "To cursor runs to line 2");
  await move("stop", 1, "Stop keeps the step");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playgroundEditorStep")) === undefined, "Stop to clear the editor");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "speed", 30);
  await outputIs(60);
  await vscode.commands.executeCommand("codestudy._playgroundSet", "hang", true);
  await waitFor(async () => /took longer than 1s/.test((await playground())?.error ?? ""), "the hanging port to be stopped");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "hang", false);
  await outputIs(60);
  console.log("ok - Examples & Playground: examples, stepping, live port, hang stopped");

  // 7b3. Plot: the AI suggests plots; the Plotter draws the first (one curve per boost value) and switches to another.
  await vscode.commands.executeCommand("codestudy._answerAction", "plot");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.markdown, /## 📈 Plot: Speed curves\n2 suggested plot/);
  const plotState = () => vscode.commands.executeCommand("codestudy._plot");
  await waitFor(async () => (await plotState())?.suggestions?.length === 2, "the Plotter to start");
  assert.equal((await plotState()).points, 0, "nothing is drawn until a plot is picked");
  await vscode.commands.executeCommand("codestudy._plotChoose", 0);
  await waitFor(async () => (await plotState())?.points === 120, "the first plot to draw");
  let pl = await plotState();
  assert.deepEqual(pl.series, ["Doubled · Boost false", "Doubled · Boost true"]);
  await vscode.commands.executeCommand("codestudy._plotChoose", 1);
  await waitFor(async () => (await plotState())?.plot === "Both outputs against speed", "the second plot");
  await waitFor(async () => (await plotState())?.series?.length === 2, "two curves");
  pl = await plotState();
  assert.deepEqual(pl.series, ["Doubled", "Squared"]);
  console.log("ok - Plot: suggestions drawn and switched");

  // 7b4. The tools are sections of the answer and stay live: another section afterwards doesn't redraw or reset the
  //      Playground (the same one, still answering its controls), and exports show them in writing.
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves"]);
  assert.equal(answer.blocks.filter((b) => b === "tool").length, 2);
  const mounted = (await playground()).mounted;
  await vscode.commands.executeCommand("codestudy._answerAction", "used");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "speed", 7);
  await outputIs(14);
  assert.equal((await playground()).mounted, mounted, "the same Playground, not a redrawn one");
  const toolDir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cs-tools-"));
  const [toolMd] = await vscode.commands.executeCommand("codestudy._exportAnswer", "markdown", toolDir);
  const exportedMd = fs.readFileSync(toolMd, "utf8");
  assert.match(exportedMd, /- \*\*Slow\*\* \(typical\): a gentle start → doubled = 20/, "the export lists the examples");
  assert.doesNotMatch(exportedMd, /codestudy-tool/);
  fs.rmSync(toolDir, { recursive: true, force: true });
  console.log("ok - tools stay live as sections of the answer");

  // 7b5. Each section has a prompt: the answer goes at the end of that section, in its kind of study; in a Playground
  //      section it builds another live Playground there. The tools around keep running.
  const sectionsBefore = answer.markdown.match(/^## .*/gm);
  const mathIndex = sectionsBefore.indexOf("## Math");
  await vscode.commands.executeCommand("codestudy._answerAsk", mathIndex, "why two?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.markdown, /## Math\n[\s\S]*### why two\?\nMore about Math: \$\$w = 3\$\$\n\n## /, "answered at the end of the Math section");
  assert.deepEqual(answer.markdown.match(/^## .*/gm), sectionsBefore, "no new sections");
  const askLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(askLog.prompt, /The section is "Math"[\s\S]*\$\$v = 2\$\$/, "the prompt quotes the section");
  const pgIndex = sectionsBefore.findIndex((h) => h.startsWith("## 🧪"));
  await vscode.commands.executeCommand("codestudy._answerAsk", pgIndex, "with negative speeds");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves", "Speed"], "a second Playground");
  assert.match(answer.markdown, /### with negative speeds\n[^\n]*\n\n<!-- codestudy-tool 2 -->\n\n## 📈 Plot/, "inside the Playground section");
  assert.equal((await vscode.commands.executeCommand("codestudy._plot")).plot, "Both outputs against speed", "the Plotter kept its plot");
  console.log("ok - section prompts answer inside their section");

  // 7b6. Ask Claude…: a study session that starts from your own question as a Chat section. With nothing selected,
  //      the answer names the code it's about, and the section buttons are offered for that code.
  const plain = vscode.window.activeTextEditor;
  if (plain) plain.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("codestudy.claude.askAnything", "How does speed work?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.equal(answer.markdown, "## 💬 Chat\nShort answer to: How does speed work?", "a Chat section, without the FOCUS line");
  assert.deepEqual(answer.actions, ["pseudo", "math", "playground", "plot", "used", "uml"], "the same buttons as an explanation");
  const freeAskLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(freeAskLog.prompt, /The user asks about the code in this repository: How does speed work\?/);
  await vscode.commands.executeCommand("codestudy._answerAction", "pseudo");
  const pseudoLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(pseudoLog.prompt, /`car\.ts:1-3`/, "a section button works on the code the answer was about");
  console.log("ok - Ask Claude… starts a study session from your own question");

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

  // 7d2. The response length setting reaches the prompt: Detailed asks for more.
  await vscode.workspace.getConfiguration("codestudy").update("ai.responseLength", "detailed", vscode.ConfigurationTarget.Global);
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 4, 1, 4);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  fakeLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(fakeLog.prompt, /ONE paragraph \(6 to 8 sentences/);
  assert.match(fakeLog.prompt, /Length: detailed\. Be thorough/);
  await vscode.workspace.getConfiguration("codestudy").update("ai.responseLength", undefined, vscode.ConfigurationTarget.Global);
  console.log("ok - response length setting");

  // 7e. Review one file from its diff: comments land on that file, the review summary stays as it was.
  //     The provider setting holds an unknown value here, which falls back to Claude Code.
  const config = () => vscode.workspace.getConfiguration("codestudy");
  await config().update("ai.provider", "someFutureTool", vscode.ConfigurationTarget.Global);
  const summaryBefore = (await store.load(reviewId)).summary;
  await vscode.commands.executeCommand("codestudy.claude.reviewFile", uri);
  await config().update("ai.provider", undefined, vscode.ConfigurationTarget.Global);
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.statusText, /^Done in/);
  assert.match(answer.markdown, /What changed in this file/);
  const afterFile = await store.load(reviewId);
  assert.ok(afterFile.threads.some((t) => t.comments[0].body === "File finding" && t.anchor.path === "car.ts"));
  assert.equal(afterFile.summary, summaryBefore);
  console.log("ok - Review This File with Claude");

  // 7f. The neutral "…with AI" twin runs the same command.
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 2, 1, 9);
  await vscode.commands.executeCommand("codestudy.ai.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.match(answer.markdown, /Linear interpolation/);
  console.log("ok - codestudy.ai.* twins run the same commands");

  // 7f2. LM Studio: CodeStudy runs the tool loop itself. The stand-in server's model calls read_file (repo) and
  //      get_file (CodeStudy MCP server) and then answers; tokens are counted from its usage.
  const cfg = vscode.workspace.getConfiguration("codestudy");
  await cfg.update("ai.provider", "lmStudio", vscode.ConfigurationTarget.Global);
  await cfg.update("lmStudio.url", process.env.CODESTUDY_LMSTUDIO_URL, vscode.ConfigurationTarget.Global);
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 2, 1, 9);
  await vscode.commands.executeCommand("codestudy.ai.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", `${answer.statusText}\n${answer.markdown}`);
  assert.equal(answer.markdown, "## 💬 Chat\nLocal answer. Tools worked: true.");
  assert.deepEqual(answer.steps, ["Reading car.ts", "Reading car.ts at HEAD"]);
  assert.equal(answer.usage.badge, "Σ 1.1k tokens", "tokens counted, no cost for a local model");
  await cfg.update("ai.provider", undefined, vscode.ConfigurationTarget.Global);
  console.log("ok - LM Studio: local model with CodeStudy's tools");

  // 7g. The mailbox sidebar: four folders, always. Track, trash, restore; delete only works on reviews in the trash.
  //     (The Study sessions count depends on how many answers the steps above saved, so it's left out here.)
  const rows = async () => (await vscode.commands.executeCommand("codestudy._treeRoots")).filter((r) => !r.startsWith("group:sessions:"));
  const node = async (shelf) => ({ kind: "review", review: await store.load(reviewId), shelf });
  assert.deepEqual(await rows(), ["group:tracked:0", "group:active:1", "group:trash:0"]);
  await vscode.commands.executeCommand("codestudy.review.track", await node("active"));
  assert.deepEqual((await store.load(reviewId)).trackedBy, ["Tester"], "tracked by the git user");
  assert.deepEqual(await rows(), ["group:tracked:1", "group:active:0", "group:trash:0"], "tracked reviews move to Tracking");
  await vscode.commands.executeCommand("codestudy.review.trash", await node("tracked"));
  assert.equal((await store.load(reviewId)).trashed, true);
  assert.deepEqual(await rows(), ["group:tracked:0", "group:active:0", "group:trash:1"]);
  // A row for a live (not trashed) review: delete must ignore it without asking.
  const live = await node("active");
  delete live.review.trashed;
  await vscode.commands.executeCommand("codestudy.review.delete", live);
  assert.ok(await store.load(reviewId), "delete ignores reviews that aren't in the trash");
  await vscode.commands.executeCommand("codestudy.review.restore", await node("trash"));
  await vscode.commands.executeCommand("codestudy.review.untrack", await node("tracked"));
  const back = await store.load(reviewId);
  assert.equal(back.trashed, undefined);
  assert.equal(back.trackedBy, undefined);
  assert.deepEqual(await rows(), ["group:tracked:0", "group:active:1", "group:trash:0"], "back in Reviews");
  console.log("ok - mailbox sidebar: track, trash and restore");

  // 7g1. Reviewed files: marking moves a file into the review's Reviewed folder (per person); unmarking brings it back.
  const allReviewRows = async () => vscode.commands.executeCommand("codestudy._reviewRows", await store.load(reviewId));
  const reviewRows = async () => (await allReviewRows()).filter((r) => !r.startsWith("answers:")); // answers: see 7g2
  assert.deepEqual(await reviewRows(), ["file:car.ts"]);
  const fileNode = async (reviewed) => {
    const r = await store.load(reviewId);
    return { kind: "file", review: r, file: r.files[0], reviewed };
  };
  await vscode.commands.executeCommand("codestudy.file.markReviewed", await fileNode(false));
  assert.deepEqual((await store.load(reviewId)).readBy, { Tester: ["car.ts"] });
  assert.deepEqual(await reviewRows(), ["reviewed:1"], "the file moved into the Reviewed folder");
  const r1 = await store.load(reviewId);
  await vscode.commands.executeCommand("codestudy.file.markUnreviewed", { kind: "reviewedGroup", review: r1, files: r1.files });
  assert.deepEqual(await reviewRows(), ["file:car.ts"]);
  console.log("ok - mark files as reviewed");

  // 7g2. Study sessions: every finished answer was saved as a Markdown file in .codestudy/sessions. Reopening one
  //      shows the same answer and its remaining section buttons, without running the AI; sessions trash and restore.
  const sessions = await vscode.commands.executeCommand("codestudy._sessions");
  const explained = sessions.find((s) => s.kind === "explain" && s.code?.name === "speed");
  assert.ok(explained, `an explanation was saved: ${sessions.map((s) => s.title)}`);
  const files = fs.readdirSync(require("node:path").join(repo, ".codestudy", "sessions"));
  assert.ok(files.length >= sessions.length && files.every((f) => f.endsWith(".md")), `files: ${files}`);
  const before = fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8");
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: explained });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done");
  assert.match(answer.statusText, /^Saved study session/);
  assert.match(answer.markdown, /Linear interpolation/);
  assert.deepEqual(answer.actions, explained.remaining, "the section buttons not used yet come back");
  assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), before, "reopening didn't run the AI");
  // A session with tools has them live again, from the saved spec.
  const withTools = sessions.find((s) => s.tools?.length);
  assert.ok(withTools, "the tools were saved with the session");
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: withTools });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves", "Speed"], "every live tool comes back, the follow-up one too");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playground"))?.outputs?.doubled === 20, "the saved Playground to run");
  assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), before, "still no AI run");
  // The review's own answers (Review with Claude, Review This File) sit inside the review, not in Study sessions.
  const reviewAnswers = sessions.filter((s) => s.reviewId === reviewId && !s.trashed);
  assert.ok(reviewAnswers.length >= 2 && reviewAnswers.every((s) => s.kind === "review"), `review answers: ${reviewAnswers.map((s) => s.title)}`);
  assert.ok((await allReviewRows()).includes(`answers:${reviewAnswers.length}`), "shown in the review's Questions & AI reviews folder");
  const standalone = sessions.filter((s) => !s.trashed && !s.reviewId).length;
  assert.ok((await vscode.commands.executeCommand("codestudy._treeRoots")).includes(`group:sessions:${standalone}`), "not in Study sessions");
  const sessionRow = { kind: "session", session: explained, trashed: false };
  const count = async (folder) => Number((await vscode.commands.executeCommand("codestudy._treeRoots")).find((r) => r.startsWith(`group:${folder}:`)).split(":")[2]);
  const inSessions = await count("sessions");
  await vscode.commands.executeCommand("codestudy.session.trash", sessionRow);
  assert.equal(await count("sessions"), inSessions - 1);
  assert.equal(await count("trash"), 1, "the session is in the Trash");
  await vscode.commands.executeCommand("codestudy.session.restore", { ...sessionRow, trashed: true });
  assert.equal(await count("sessions"), inSessions);
  console.log("ok - study sessions saved, reopened, trashed and restored");

  // 7g3. A session saved before the tools were live has its Playground section as text only. Reopened, that section
  //      offers "Make it live", which builds the live Playground inside it.
  const oldMeta = { ...explained, id: "s-00000000old0", title: "Explain: old", remaining: [], tools: undefined, reviewId: undefined };
  const oldText = "One paragraph.\n\n## 🧪 Examples & Playground\nOpened **Speed** beside this answer.\n\n- **Slow**: a gentle start\n\n## Math\n$$v = 2$$";
  const oldJson = JSON.stringify(oldMeta).replace(/--/g, "-\\u002d");
  fs.writeFileSync(require("node:path").join(repo, ".codestudy", "sessions", "2026-01-01-explain-old-0old0.md"), `<!-- codestudy-session ${oldJson} -->\n# Explain: old\n\n${oldText}\n`);
  await vscode.commands.executeCommand("codestudy._sessions"); // the store finds the new file
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: { id: oldMeta.id } });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, [], "saved as text only");
  await vscode.commands.executeCommand("codestudy._answerAsk", 0, "", true);
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed"], "the live Playground is built");
  assert.match(answer.markdown, /## 🧪 Examples & Playground\n[\s\S]*<!-- codestudy-tool 0 -->\n\n## Math/, "inside the old section");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playground"))?.outputs?.doubled === 20, "the new Playground to run");
  console.log("ok - an old text-only Playground section is made live");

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
