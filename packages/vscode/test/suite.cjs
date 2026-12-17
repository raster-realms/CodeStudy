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
    return t && t.contextValue === "resolved.chat" && t.comments.length === 2 ? t : null;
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
  assert.equal(answer.cells.length, 1);
  assert.equal(answer.cells[0].type, "review", "a Review cell");
  assert.deepEqual(answer.cells[0].steps, [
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
  for (const flag of ["-p", "--strict-mcp-config", "--session-id"]) assert.ok(log.args.includes(flag), flag); // a review notebook is a conversation too
  assert.equal(log.args[log.args.indexOf("--allowedTools") + 1], "mcp__codestudy__*,Read,Grep,Glob");
  assert.equal(log.args[log.args.indexOf("--tools") + 1], "Read,Grep,Glob", "only the allowed built-in tools are defined");
  assert.match(log.args[log.args.indexOf("--disallowedTools") + 1], /Bash/);
  assert.match(log.prompt, new RegExp(`Review CodeStudy review ${reviewId}`));
  console.log("ok - Review with Claude");

  // 7. "Explain with Claude" on a selection in a diff document opens a notebook about that code: its first cell is a
  //    Chat cell answered in typed blocks. References are checked: shorthand gets its file, a missing file is dropped.
  const editor = await vscode.window.showTextDocument(doc);
  editor.selection = new vscode.Selection(0, 0, 2, 1);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  const lastLog = () => JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.equal(answer.status, "done", answer.statusText);
  assert.equal(answer.pinned, "car.ts:1-3", "the notebook is about the selected code");
  assert.deepEqual(answer.cells.map((c) => [c.type, c.blocks]), [["chat", ["answer", "points", "question"]]]);
  const points = answer.cells[0].output[1].items;
  assert.deepEqual(points.map((i) => i.ref), ["car.ts:2", "car.ts:3", undefined], "refs checked: shorthand filled in, missing file dropped");
  assert.match(answer.markdown, /^## In \[1\] · 💬 Chat: What does this code do\?\n\n\*\*Linear interpolation/);
  assert.ok(answer.proposals.math?.length && answer.proposals.plot?.length, "proposals for the next cells");
  const explainLog = lastLog();
  assert.match(explainLog.prompt, /^Chat question: /m);
  assert.match(explainLog.prompt, /`car\.ts:1-3`/);
  assert.match(explainLog.prompt, new RegExp(`at commit ${head.slice(0, 7)} \\(in review ${reviewId}\\)`));
  assert.match(explainLog.prompt, /return 2;/);
  assert.match(explainLog.prompt, /at most 3 items per list/, "brief by default");
  // The notebook is one Claude Code conversation: the first cell starts it under a new id.
  const conversation = explainLog.args[explainLog.args.indexOf("--session-id") + 1];
  assert.match(conversation ?? "", /^[0-9a-f-]{36}$/, "the first cell starts a conversation");
  assert.ok(!explainLog.args.includes("--no-session-persistence"), "kept, so the next cells can continue it");
  assert.deepEqual(answer.cells[0].sent, { prompt: explainLog.prompt, continued: false }, "the cell shows what was sent");
  console.log("ok - Explain opens a notebook with a typed Chat cell");

  // 7b. More cells of other types: Math gives formula blocks, Diagram a drawn Mermaid diagram. Each cell gets the
  //     notebook so far as context. Usage is counted per cell.
  await vscode.commands.executeCommand("codestudy._cellRun", "math", "How is speed doubled?");
  // The next cell continues the same conversation, so Claude remembers it: the question comes first, word for word,
  // and nothing is summarised or sent again.
  const mathLog = lastLog();
  assert.equal(mathLog.args[mathLog.args.indexOf("--resume") + 1], conversation, "the Math cell continues the conversation");
  assert.match(mathLog.prompt, /^Math question: How is speed doubled\? \(about `car\.ts:1-3`/);
  assert.doesNotMatch(mathLog.prompt, /Earlier cells|return 2;|"blocks":\[/, "no summary, no code, no format again");
  await vscode.commands.executeCommand("codestudy._cellRun", "uml", "Which classes are involved?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.map((c) => c.type), ["chat", "math", "uml"]);
  assert.deepEqual(answer.cells[1].blocks, ["answer", "formula"]);
  assert.deepEqual(answer.cells[2].blocks, ["answer", "diagram"]);
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._lastAnswer")).diagrams > 0, "the diagram to draw");
  // Token usage: three runs, 1,000 in / 100 out each in the stand-in.
  assert.equal(answer.usage.badge, "Σ 3.3k tokens · $0.04");
  assert.deepEqual(answer.usage.rows.map((r) => r.title), ["In [1] Chat: What does this code do?", "In [2] Math: How is speed doubled?", "In [3] Diagram: Which classes are involved?"]);
  console.log("ok - Math and Diagram cells, diagram drawn");

  // 7b1. More cell types, a cell deleted, and an answer that isn't JSON.
  await vscode.commands.executeCommand("codestudy._cellRun", "pseudo", "As pseudocode");
  await vscode.commands.executeCommand("codestudy._cellRun", "used", "Who calls speed?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.map((c) => c.type), ["chat", "math", "uml", "pseudo", "used"], "added at the end");
  assert.ok(!answer.types.includes("change"), "no Change tag outside a review");
  assert.deepEqual(answer.cells[3].blocks, ["answer", "code"]);
  await vscode.commands.executeCommand("codestudy._cellDelete", 2);
  await vscode.commands.executeCommand("codestudy._cellDelete", 2);
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.map((c) => c.type), ["chat", "pseudo", "used"]);
  // An answer that isn't the JSON asked for is kept as text.
  await vscode.commands.executeCommand("codestudy._cellRun", "chat", "Answer in prose please");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.at(-1).blocks, ["text"]);
  await vscode.commands.executeCommand("codestudy._cellDelete", 4);
  // A conversation Claude Code no longer has: the cell starts a new one, with the full prompt and the cells so far.
  await vscode.commands.executeCommand("codestudy._cellRun", "chat", "Did we lose the thread?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  const retried = lastLog();
  assert.equal(answer.cells.at(-1).status, "done", "the lost conversation isn't shown as an error");
  assert.ok(retried.args.includes("--session-id") && !retried.args.includes("--resume"), "a new conversation");
  assert.match(retried.prompt, /Earlier cells[\s\S]*In \[1\] Chat[\s\S]*Chat question: /, "with the full prompt");
  assert.equal(answer.cells.at(-1).sent.continued, false);
  await vscode.commands.executeCommand("codestudy._cellDelete", answer.cells.length);
  console.log("ok - Pseudocode and Where used cells, cells deleted, prose kept, a lost conversation restarted");

  // 7a. Export the notebook: Markdown keeps sources, HTML and SVG carry the drawn diagram.
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._lastAnswer")).diagrams === 0, "the deleted diagram to be gone");
  await vscode.commands.executeCommand("codestudy._cellRun", "uml", "Which classes are involved?");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._lastAnswer")).diagrams > 0, "the diagram to draw");
  const outDir = require("node:path").join(require("node:os").tmpdir(), `codestudy-export-${Date.now()}`);
  const exported = (format) => vscode.commands.executeCommand("codestudy._exportAnswer", format, outDir);
  const [mdFile] = await exported("markdown");
  const md = fs.readFileSync(mdFile, "utf8");
  assert.match(md, /^# Explain: export function speed\(\) \{\n\n_Exported from CodeStudy · \d{4}-\d\d-\d\d · Claude Code_/);
  assert.match(md, /## In \[2\] · 📝 Pseudocode: As pseudocode[\s\S]*```mermaid/);
  assert.match(md, /Token usage[\s\S]*\| In \[1\] Chat/);
  const [htmlFile] = await exported("html");
  const page = fs.readFileSync(htmlFile, "utf8");
  assert.match(page, /<svg[^>]*>/, "the web page has the diagram drawn");
  assert.match(page, /<main id="cells">[\s\S]*class="cell[ "]/, "the web page keeps the cells");
  assert.match(page, /:root \{ [^}]*--vscode-/, "and the theme's colours");
  assert.match(page, /\.cell-in/, "and the notebook's styles");
  const svgFiles = await exported("svg");
  assert.equal(svgFiles.length, 1);
  assert.match(fs.readFileSync(svgFiles[0], "utf8"), /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  fs.rmSync(outDir, { recursive: true, force: true });
  console.log("ok - export as Markdown, web page and SVG");

  // 7b2. A Playground cell: the live tool in the cell (not the JSON); the first example loads, the repository's code runs in its
  //      worker and records steps to step through in the editor. Moving a control recomputes; a endless loop stops.
  await vscode.commands.executeCommand("codestudy._cellRun", "playground", "Examples & Playground");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.at(-1).blocks, ["text", "tool"], "the Playground is drawn in its cell");
  assert.doesNotMatch(JSON.stringify(answer.cells.at(-1).output), /function run/, "the setup isn't shown");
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
  // The three buttons: Step, Back, Stop.
  const move = async (go, index, why) => {
    await vscode.commands.executeCommand("codestudy._playgroundMove", go);
    await waitFor(async () => (await playground())?.step === index, `${why} (step ${index + 1})`);
  };
  // Lines added above: the step shows where the code is now, in the file itself.
  {
    const car = vscode.window.visibleTextEditors.find((e) => e.document.uri.path.endsWith("/car.ts"));
    await car.edit((b) => b.insert(new vscode.Position(0, 0), "// new\n// lines\n"));
    await vscode.commands.executeCommand("codestudy._playgroundStep", 1);
    await waitFor(async () => /\/car\.ts$/.test((await vscode.commands.executeCommand("codestudy._playgroundEditorStep"))?.editor ?? ""), "stepping in the real file");
    assert.ok(!vscode.workspace.textDocuments.some((d) => d.uri.scheme === "codestudy-step"), "no copy is opened");
    await car.edit((b) => b.delete(new vscode.Range(0, 0, 2, 0)));
    await car.document.save();
  }
  await move("back", 0, "Back");
  await move("back", 0, "Back stops at the first step");
  await move("over", 1, "Step goes to the next step");
  await move("over", 2, "Step again");
  await move("over", 2, "Step stops at the last step");
  await move("stop", 2, "Stop keeps the step");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playgroundEditorStep")) === undefined, "Stop to clear the editor");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "speed", 30);
  await outputIs(60);
  await vscode.commands.executeCommand("codestudy._playgroundSet", "hang", true);
  await waitFor(async () => /ran too long/.test((await playground())?.error ?? ""), "the endless loop to be stopped");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "hang", false);
  await outputIs(60);
  console.log("ok - Examples & Playground: examples, stepping, live port, hang stopped");

  // 7b3. A Plot cell: the AI suggests plots; nothing is drawn until one is picked; one curve per boost value.
  await vscode.commands.executeCommand("codestudy._cellRun", "plot", "Plot");
  const plotState = () => vscode.commands.executeCommand("codestudy._plot");
  await waitFor(async () => (await plotState())?.suggestions?.length === 2, "the Plotter to start");
  assert.equal((await plotState()).points, 0, "nothing is drawn until a plot is picked");
  await vscode.commands.executeCommand("codestudy._plotChoose", 0);
  await waitFor(async () => (await plotState())?.points === 120, "the first plot to draw");
  let pl = await plotState();
  assert.deepEqual(pl.series, ["doubled · boost false", "doubled · boost true"]);
  await vscode.commands.executeCommand("codestudy._plotChoose", 1);
  await waitFor(async () => (await plotState())?.plot === "Both outputs against speed", "the second plot");
  await waitFor(async () => (await plotState())?.series?.length === 2, "two curves");
  pl = await plotState();
  assert.deepEqual(pl.series, ["doubled", "squared"]);
  console.log("ok - Plot: suggestions drawn and switched");

  // 7b4. Live tools stay live: another cell afterwards doesn't redraw or reset the Playground, and exports show the
  //      tools in writing. A Playground cell with a request of its own builds another one around it.
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves"]);
  const mounted = (await playground()).mounted;
  await vscode.commands.executeCommand("codestudy._cellRun", "chat", "Anything else?");
  await vscode.commands.executeCommand("codestudy._playgroundSet", "speed", 7);
  await outputIs(14);
  assert.equal((await playground()).mounted, mounted, "the same Playground, not a redrawn one");
  const toolDir = fs.mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "cs-tools-"));
  const [toolMd] = await vscode.commands.executeCommand("codestudy._exportAnswer", "markdown", toolDir);
  const exportedMd = fs.readFileSync(toolMd, "utf8");
  assert.match(exportedMd, /- \*\*Slow\*\*: a gentle start → doubled = 20/, "the export lists the examples");
  const [toolHtml] = await vscode.commands.executeCommand("codestudy._exportAnswer", "html", toolDir);
  assert.match(fs.readFileSync(toolHtml, "utf8"), /<img class="chart-image" src="data:image\/png;base64,/, "the web page has the plot as drawn");
  fs.rmSync(toolDir, { recursive: true, force: true });
  await vscode.commands.executeCommand("codestudy._cellRun", "playground", "with negative speeds");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves", "Speed"], "another Playground");
  assert.match(lastLog().prompt, /nowhere/, "a setup that doesn't run is sent back once, with the error");
  await outputIs(-20);
  assert.equal((await plotState()).plot, "Both outputs against speed", "the Plotter kept its plot");
  console.log("ok - live tools stay live; a Playground with a request of its own");

  // 7b6. Ask Claude…: a notebook from your own question. With nothing selected, the answer names the code it's
  //      about, which becomes the notebook's: the next cell works on it.
  const plain = vscode.window.activeTextEditor;
  if (plain) plain.selection = new vscode.Selection(0, 0, 0, 0);
  await vscode.commands.executeCommand("codestudy.claude.askAnything", "How does speed work?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done", answer.statusText);
  assert.deepEqual(answer.cells.map((c) => [c.type, c.question]), [["chat", "How does speed work?"]]);
  assert.match(lastLog().prompt, /"focus": "path/, "asked which code it's about");
  assert.equal(answer.pinned, "car.ts:1-3", "pinned the code the answer named");
  await vscode.commands.executeCommand("codestudy._cellRun", "pseudo", "As pseudocode");
  assert.match(lastLog().prompt, /`car\.ts:1-3`/, "the next cell works on that code");
  console.log("ok - Ask Claude… opens a notebook and pins the code the answer names");

  // 7c. No selection: the method around the cursor is found (braces here, no language server), selected, explained.
  let ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 4, 1, 4);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  let fakeLog = lastLog();
  assert.match(fakeLog.prompt, /This method \(`speed`\), from `car\.ts:1-3`/);
  assert.equal(ed.selection.start.line, 0, "method highlighted from its header");
  assert.equal(ed.selection.end.line, 2, "to its closing brace");
  console.log("ok - Explain finds and highlights the method");

  // 7c2. A method inside something else is indented, and its range starts after the indentation: stepping still finds it.
  {
    const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, "wheel.ts");
    await vscode.workspace.fs.writeFile(file, Buffer.from("// A wheel.\n  function speed() {\n    return 2;\n  }\n"));
    const symbols = vscode.languages.registerDocumentSymbolProvider({ pattern: "**/wheel.ts" }, {
      provideDocumentSymbols: () => [new vscode.DocumentSymbol("speed", "", vscode.SymbolKind.Function, new vscode.Range(1, 2, 3, 3), new vscode.Range(1, 11, 1, 16))],
    });
    const wheel = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file), { viewColumn: vscode.ViewColumn.One });
    wheel.selection = new vscode.Selection(2, 4, 2, 4);
    await vscode.commands.executeCommand("codestudy.claude.playground");
    await waitFor(async () => (await playground())?.steps > 0, "the indented method to run");
    await vscode.commands.executeCommand("codestudy._playgroundStep", 1);
    await waitFor(async () => /\/wheel\.ts$/.test((await vscode.commands.executeCommand("codestudy._playgroundEditorStep"))?.editor ?? ""), "stepping in an indented method");
    await vscode.commands.executeCommand("codestudy._playgroundMove", "stop");
    // The notebook alone in the first column: the file opens beside it, so its buttons stay in view.
    await vscode.commands.executeCommand("workbench.action.joinAllGroups");
    await vscode.commands.executeCommand("workbench.action.closeOtherEditors");
    for (const tab of vscode.window.tabGroups.all.flatMap((g) => g.tabs)) if (!(tab.input instanceof vscode.TabInputWebview)) await vscode.window.tabGroups.close(tab);
    await vscode.commands.executeCommand("codestudy._playgroundStep", 1);
    await waitFor(() => vscode.window.visibleTextEditors.some((e) => e.document.uri.path.endsWith("/wheel.ts")), "the file to open again");
    assert.ok(vscode.window.tabGroups.all.some((g) => g.activeTab?.input instanceof vscode.TabInputWebview), "the notebook is still in view");
    await vscode.commands.executeCommand("codestudy._playgroundMove", "stop");
    symbols.dispose();
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await vscode.workspace.fs.delete(file);
  }
  console.log("ok - stepping in an indented method");

  // 7d. One line: a notebook about that line.
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 2, 1, 9);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  fakeLog = lastLog();
  assert.match(fakeLog.prompt, /What does this line do/);
  assert.match(fakeLog.prompt, /`car\.ts:2`/);
  assert.equal(answer.cells.length, 1);
  console.log("ok - a single line gets a notebook about that line");

  // 7d2. The response length setting reaches the prompt: Detailed asks for more.
  await vscode.workspace.getConfiguration("codestudy").update("ai.responseLength", "detailed", vscode.ConfigurationTarget.Global);
  ed = await vscode.window.showTextDocument(doc);
  ed.selection = new vscode.Selection(1, 4, 1, 4);
  await vscode.commands.executeCommand("codestudy.claude.explain");
  fakeLog = lastLog();
  assert.match(fakeLog.prompt, /up to 8 items per list/);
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

  // 7e2. Reviewing the file again opens the saved conversation, without an AI run; a question continues it in place.
  const conversations = async () => (await store.load(reviewId)).threads.filter((t) => t.anchor.path === "");
  const kept = (await conversations()).find((t) => t.topic === "review:car.ts");
  assert.ok(kept, "the file's review is kept in the review");
  const threadCount = (await conversations()).length;
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const logBefore = fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8");
  await vscode.commands.executeCommand("codestudy.claude.reviewFile", uri);
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.match(answer.statusText, /^Saved conversation/);
  assert.deepEqual(answer.cells.map((c) => [c.type, c.question]), [["review", "Review car.ts"]]);
  assert.match(answer.markdown, /What changed in this file/);
  assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), logBefore, "no AI run");
  await vscode.commands.executeCommand("codestudy._cellRun", "chat", "Which of these matters most?");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.cells.length, 2, "continued in the same notebook");
  const followLog = JSON.parse(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"));
  assert.match(followLog.prompt, new RegExp(`review ${reviewId}, file \`car.ts\``));
  assert.match(followLog.prompt, /What changed in this file/, "the saved review is sent along");
  const continued = (await conversations()).find((t) => t.id === kept.id);
  assert.equal(continued.comments.length, kept.comments.length + 2, "question and answer added to the conversation");
  assert.equal((await conversations()).length, threadCount, "no second conversation");
  console.log("ok - a file's saved review reopens and continues");

  // 7e3. Continue in Chat on a comment Claude wrote: its thread opens as a notebook, without an AI run, on the method its
  //      lines are in, so every kind of cell works. What's asked there lands in the thread.
  {
    await vscode.window.showTextDocument(doc);
    const finding = await waitFor(() => byBody("File finding"), "Claude's comment to render");
    assert.equal(finding.contextValue, "open.chat", "the button shows");
    assert.equal((await byBody("Rename to maxSpeed?")).contextValue, "open", "not on a thread between people");
    const before = fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8");
    await vscode.commands.executeCommand("codestudy.thread.openChat", finding);
    answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
    assert.match(answer.markdown, /File finding/);
    assert.equal(answer.pinned, "car.ts:1-3", "pinned the method around the comment");
    assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), before, "no AI run");
    const thread = async () => (await store.load(reviewId)).threads.find((t) => t.comments[0].body === "File finding");
    const had = (await thread()).comments.length;
    await vscode.commands.executeCommand("codestudy._cellRun", "chat", "Is that a real problem?");
    assert.equal((await thread()).comments.length, had + 2, "question and answer are in the thread");
    await vscode.commands.executeCommand("codestudy._cellRun", "playground", "Examples & Playground");
    answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
    assert.deepEqual(answer.cells.at(-1).blocks, ["text", "tool"], "a Playground runs in it");
    // A Change cell: Claude suggests it as an edit, like a person's; nothing is applied, and the cell shows the diff.
    assert.ok((await vscode.commands.executeCommand("codestudy._lastAnswer")).types.includes("change"), "the Change tag in a review chat");
    await vscode.commands.executeCommand("codestudy._cellRun", "change", "Make it return 3");
    const changed = (await vscode.commands.executeCommand("codestudy._lastAnswer")).cells.at(-1);
    assert.match(changed.sent.prompt, new RegExp(`Suggest it in CodeStudy review ${reviewId}`));
    assert.deepEqual(changed.blocks, ["answer", "code"], "the answer, then the suggested diff");
    assert.match(changed.output[1].code, /- {3}return 2;\n\+ {3}return 3;/);
    const suggested = (await store.load(reviewId)).threads.flatMap((t) => t.comments).find((c) => c.edit && c.authorKind === "ai");
    assert.ok(suggested, "Claude's edit suggestion is in the review");
    assert.deepEqual([suggested.status, suggested.edit.newLines], ["suggested", ["  return 3;"]]);
    assert.equal(fs.readFileSync(require("node:path").join(repo, "car.ts"), "utf8").includes("return 3"), false, "not applied");
    await waitFor(async () => (await threads()).some((t) => t.comments[0].contextValue === "editSuggested"), "the suggestion to show in the diff, with its buttons");
    const again = await waitFor(async () => { const t = await byBody("File finding"); return t?.comments.length === had + 6 && t; }, "the answers to show in the diff");
    const open = await vscode.commands.executeCommand("codestudy._lastAnswer");
    await vscode.commands.executeCommand("codestudy.thread.openChat", again);
    const same = await vscode.commands.executeCommand("codestudy._lastAnswer");
    assert.equal(same.cells.length, open.cells.length, "the open notebook comes forward");
  }
  console.log("ok - a comment's chat reopens with every tool, and Claude suggests a change asked for there");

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
  assert.deepEqual(answer.cells[0].output, [{ type: "text", text: "Local answer. Tools worked: true." }], "not JSON: kept as text");
  assert.deepEqual(answer.cells[0].steps, ["Reading car.ts", "Reading car.ts at HEAD"]);
  assert.equal(answer.usage.badge, "Σ 1.1k tokens", "tokens counted, no cost for a local model");
  await cfg.update("ai.provider", undefined, vscode.ConfigurationTarget.Global);
  console.log("ok - LM Studio: local model with CodeStudy's tools");

  // 7g. The mailbox sidebar: five folders, always (Archive is left out here). Track, trash, restore; delete only works on reviews in the trash.
  //     (The Study sessions count depends on how many answers the steps above saved, so it's left out here.)
  const rows = async () => (await vscode.commands.executeCommand("codestudy._treeRoots")).filter((r) => !r.startsWith("group:sessions:") && !r.startsWith("group:archive:"));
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
  const reviewRows = async () => (await allReviewRows()).filter((r) => !r.startsWith("conversations")); // conversations: see 7g2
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

  // 7g2. Study sessions: every notebook was saved as a Markdown file in .codestudy/sessions. Reopening one shows the
  //      same cells, without running the AI; its tools are live again; sessions trash and restore.
  const sessions = await vscode.commands.executeCommand("codestudy._sessions");
  const explained = sessions.find((s) => s.kind === "explain" && s.notebook?.cells.length === 1 && s.code?.name === "speed");
  assert.ok(explained, `an explanation was saved: ${sessions.map((s) => s.title)}`);
  const files = fs.readdirSync(require("node:path").join(repo, ".codestudy", "sessions"));
  assert.ok(files.length >= sessions.length && files.every((f) => f.endsWith(".md")), `files: ${files}`);
  const before = fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8");
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: explained });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.equal(answer.status, "done");
  assert.match(answer.statusText, /^Saved study session/);
  assert.match(answer.markdown, /Linear interpolation/);
  assert.deepEqual(answer.cells.map((c) => c.type), ["chat"], "the same cells");
  assert.equal(answer.pinned, "car.ts:1-3");
  assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), before, "reopening didn't run the AI");
  // A session with tools has them live again, from the saved spec.
  const withTools = sessions.find((s) => s.tools?.length === 3);
  assert.ok(withTools, "the tools were saved with the session");
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: withTools });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed", "Speed curves", "Speed"], "every live tool comes back, the follow-up one too");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playground"))?.outputs?.doubled === -20, "the saved Playground to run");
  assert.equal(fs.readFileSync(process.env.CODESTUDY_FAKE_LOG, "utf8"), before, "still no AI run");
  // The review's own answers (Review with Claude, Review This File) sit inside the review, not in Study sessions.
  assert.ok(!sessions.some((x) => x.reviewId), "reviews and questions about them aren't study sessions");
  assert.ok((await allReviewRows()).some((r) => r.startsWith("conversations")), `shown in the review's Conversations folder: ${await allReviewRows()}`);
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

  // 7g3. A session saved before notebooks opens with a cell per section; a new Playground cell in it is live.
  const oldMeta = { ...explained, id: "s-00000000old0", title: "Explain: old", notebook: undefined, tools: undefined, reviewId: undefined };
  const oldText = "One paragraph.\n\n## 🧪 Examples & Playground\nOpened **Speed** beside this answer.\n\n- **Slow**: a gentle start\n\n## Math\n$$v = 2$$";
  const oldJson = JSON.stringify(oldMeta).replace(/--/g, "-\\u002d");
  fs.writeFileSync(require("node:path").join(repo, ".codestudy", "sessions", "2026-01-01-explain-old-0old0.md"), `<!-- codestudy-session ${oldJson} -->\n# Explain: old\n\n${oldText}\n`);
  await vscode.commands.executeCommand("codestudy._sessions"); // the store finds the new file
  await vscode.commands.executeCommand("codestudy.session.open", { kind: "session", session: { id: oldMeta.id } });
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.cells.map((c) => c.type), ["chat", "playground", "math"], "a cell per section");
  assert.deepEqual(answer.tools, [], "saved as text only");
  await vscode.commands.executeCommand("codestudy._cellRun", "playground", "Examples & Playground");
  answer = await vscode.commands.executeCommand("codestudy._lastAnswer");
  assert.deepEqual(answer.tools, ["Speed"], "the live Playground is built");
  assert.deepEqual(answer.cells.at(-1).blocks, ["text", "tool"], "in its cell");
  await waitFor(async () => (await vscode.commands.executeCommand("codestudy._playground"))?.outputs?.doubled === 20, "the new Playground to run");
  console.log("ok - an older session opens as a notebook and takes new live cells");

  // 7h. A review of uncommitted changes: Update adds what changed since as a revision; Revisions switches between them.
  {
    const { Git, ReviewStore, addThread, makeComment, setFilesReviewed } = await import("@codestudy/core");
    const store = new ReviewStore(new Git(repo));
    const path = require("node:path");
    const write = (text) => fs.writeFileSync(path.join(repo, "wheel.ts"), text);
    write("one\ntwo\n");
    const { id } = await store.createFromWorkingTree({ title: "wip", author: "Tester" });
    const node = async () => ({ kind: "review", review: await store.load(id), shelf: "active", reviewed: 0 });
    const rows = async () => vscode.commands.executeCommand("codestudy._reviewRows", await store.load(id));
    assert.ok(!(await rows()).includes("revisions"), "one revision: nothing to switch between");
    await store.update(id, (r) => {
      setFilesReviewed(r, "Tester", ["wheel.ts"], true);
      addThread(r, { path: "wheel.ts", revision: r.revisions[0].sha, fileContent: "one\ntwo\n", startLine: 2, comment: makeComment("Tester", "human", "why two?") });
    });
    await vscode.commands.executeCommand("codestudy.review.update", await node());
    assert.equal((await store.load(id)).revisions.length, 1, "nothing changed, nothing added");

    write("zero\none\ntwo\n");
    fs.writeFileSync(path.join(repo, "tyre.ts"), "round\n");
    await vscode.commands.executeCommand("codestudy.review.update", await node());
    const review = await store.load(id);
    assert.equal(review.revisions.length, 2, "the changes since are revision 2");
    let shown = await rows();
    assert.equal(shown[0], "revisions", "a Revisions section on top");
    assert.ok(shown.includes("file:wheel.ts") && shown.includes("file:tyre.ts"), `all changes, wheel.ts to review again: ${shown}`);

    // All changes: from nothing to the last revision, with the comment where its line is now.
    const texts = () => vscode.window.visibleTextEditors.map((e) => e.document).filter((d) => /wheel\.ts$/.test(d.uri.path));
    const file = { path: "wheel.ts", status: "A" };
    await vscode.commands.executeCommand("codestudy.openFileDiff", { kind: "file", review, file, reviewed: false, changesReviewed: 0 });
    const right = await waitFor(() => texts().find((d) => d.getText() === "zero\none\ntwo\n"), "all changes to show");
    const threads = await waitFor(async () => {
      const t = await vscode.commands.executeCommand("codestudy._renderedThreads", right.uri.toString());
      return t.length ? t : null;
    }, "the comment from revision 1");
    assert.equal(threads[0].range.start.line, 2, "moved down with its line");

    // Revision 2 on its own: what changed since revision 1.
    await vscode.commands.executeCommand("codestudy.review.showRevision", id, 1);
    shown = await rows();
    assert.deepEqual(shown.filter((r) => r.startsWith("file:")).sort(), ["file:tyre.ts", "file:wheel.ts"]);
    await vscode.commands.executeCommand("codestudy.openFileDiff", { kind: "file", review, file: { path: "wheel.ts", status: "M" }, reviewed: false, changesReviewed: 0, revision: 1 });
    await waitFor(() => texts().some((d) => d.getText() === "one\ntwo\n") && texts().some((d) => d.getText() === "zero\none\ntwo\n"), "revision 1 beside revision 2");
    // Revision 1: the original changes.
    await vscode.commands.executeCommand("codestudy.review.showRevision", id, 0);
    shown = await rows();
    assert.ok(!shown.includes("file:tyre.ts"), `the original changes only: ${shown}`);
    await vscode.commands.executeCommand("codestudy.review.showRevision", id, undefined);

    // Saving two separate changes on the editable side: one suggestion for both, which applies as a whole.
    const editable = vscode.Uri.from({ scheme: "codestudy-edit", path: "/wheel.ts", query: new URLSearchParams({ rev: (await store.load(id)).revisions.at(-1).sha, review: id }).toString() });
    const edits = async () => (await store.load(id)).threads.filter((t) => t.comments[0].edit);
    await vscode.workspace.fs.writeFile(editable, Buffer.from("ZERO\none\nTWO\n"));
    const [one, ...more] = await waitFor(async () => { const e = await edits(); return e.length && e; }, "the edit suggestion");
    assert.equal(more.length, 0, "one suggestion for the whole save");
    assert.deepEqual(one.comments[0].edit, { startLine: 1, oldLines: ["zero", "one", "two"], newLines: ["ZERO", "one", "TWO"] });
    assert.match(one.comments[0].body, /- zero\n\+ ZERO\n {2}one\n- two\n\+ TWO/);
    await vscode.commands.executeCommand("codestudy.comment.applyEdit", { reviewId: id, threadId: one.id, commentId: one.comments[0].id });
    await waitFor(() => fs.readFileSync(path.join(repo, "wheel.ts"), "utf8") === "ZERO\none\nTWO\n", "the edit applied to the file");
    await store.delete(id);
    for (const f of ["wheel.ts", "tyre.ts"]) fs.rmSync(path.join(repo, f));
  }
  console.log("ok - updating a review of uncommitted changes, switching between its revisions, one edit suggestion per save");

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
