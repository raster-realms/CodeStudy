// The scenes for the README's GIFs, played inside the demo VS Code (run.mjs). A scene starts recording by writing
// <control>/recording.json ({ name, fps }) for record.py, and stops by deleting it.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");

const { DEMO_PHASE: phase, DEMO_REPO: repo, DEMO_CONTROL: control, DEMO_SESSIONS: savedSessions } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (command, ...args) => vscode.commands.executeCommand(command, ...args);
const flag = path.join(control, "recording.json");

async function record(name, fps, scene) {
  fs.writeFileSync(flag, JSON.stringify({ name, fps }));
  await sleep(800);
  try {
    await scene();
  } finally {
    await sleep(1200);
    fs.rmSync(flag, { force: true });
    await sleep(1500); // let the recorder save
  }
}

async function waitFor(check, what, ms = 300_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A clean screen: no side bar or panel, every editor closed. */
async function tidy() {
  await run("workbench.action.closeAllEditors");
  await run("workbench.action.closeSidebar");
  await run("workbench.action.closePanel");
  await run("workbench.action.closeAuxiliaryBar");
  await run("notifications.clearAll");
  await sleep(500);
}

/** The answer panel gets more room than the code beside it. */
async function widen() {
  await run("vscode.setEditorLayout", { orientation: 0, groups: [{ size: 0.42 }, { size: 0.58 }] });
  await run("notifications.clearAll");
  await sleep(600);
}

/** Opens one of the example files in the left column with the cursor on `line` (1-based). */
async function open(file, line) {
  const doc = await vscode.workspace.openTextDocument(path.join(repo, file));
  const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
  editor.selection = new vscode.Selection(line - 1, 4, line - 1, 4);
  editor.revealRange(editor.selection, vscode.TextEditorRevealType.AtTop);
  return editor;
}

const answer = () => run("codestudy._lastAnswer");

async function explainScene() {
  // Explain binary search, then a Math cell (Diagram is for how classes interact; binary search has none). Recorded live (time-lapsed later), so the steps show too.
  await tidy();
  await open("search.ts", 5);
  await sleep(1500);
  await record("explain", 2, async () => {
    await sleep(1000);
    const explaining = run("codestudy.claude.explain");
    await sleep(1500);
    await widen();
    await explaining;
    await sleep(2500);
    await run("codestudy._cellRun", "math", "How does the search halve the range each step?");
    await sleep(4000);
  });
  const explained = await answer();
  if (explained?.status !== "done") throw new Error(`explain ended: ${explained?.statusText}`);
}

async function generate() {
  await explainScene();

  // A Playground for insertion sort, and a Plot for the spring: saved as sessions to replay.
  await tidy();
  await open(...INSERT_AT);
  await run("codestudy.claude.playground");
  await tidy();
  await open("spring.ts", 7);
  await run("codestudy.claude.plot");

  // Keep the sessions for the record phase.
  const made = path.join(repo, ".codestudy", "sessions");
  fs.rmSync(savedSessions, { recursive: true, force: true });
  fs.cpSync(made, savedSessions, { recursive: true });
  console.log(`demo: saved ${fs.readdirSync(savedSessions).length} sessions`);
}

/** The code of the Playground: inside insertAt, where there's a loop to step through. */
const INSERT_AT = ["sorting.ts", 10];

async function replay(kind, file, line) {
  await tidy();
  await open(file, line);
  const session = (await run("codestudy._sessions")).find((s) => s.kind === kind);
  if (!session) throw new Error(`no saved ${kind} session`);
  await run("codestudy.session.open", { kind: "session", session });
  await sleep(1500);
  await widen();
  await sleep(1000);
}

async function recordPhase() {
  // The Playground: load an example, then step through it in the editor.
  await replay("playground", ...INSERT_AT);
  const pg = () => run("codestudy._playground");
  await waitFor(async () => (await pg())?.steps > 0, "the Playground to run");
  const examples = (await pg()).examples;
  await record("playground", 5, async () => {
    await sleep(1500);
    // The first example, already loaded: step over its lines, back a little, and on.
    await run("codestudy._tool", "playground", "example", 0);
    await sleep(2000);
    const moves = ["over", "over", "over", "over", "over", "over", "back", "back", "over", "over", "over", "over", "over"];
    for (const go of moves) {
      await run("codestudy._playgroundMove", go);
      await sleep(1300);
    }
    await sleep(1000);
    await run("codestudy._playgroundMove", "stop");
    await sleep(1500);
  });

  // The Plotter: nothing drawn until a plot is picked; then move a slider, keep the curve, move it again.
  await replay("plot", "spring.ts", 7);
  const pl = () => run("codestudy._plot");
  await waitFor(async () => (await pl())?.suggestions?.length > 0, "the Plotter");
  await record("plot", 5, async () => {
    await sleep(2000);
    await run("codestudy._plotChoose", 0);
    await sleep(2500);
    await run("codestudy._tool", "plot", "keep");
    await sleep(1000);
    // Sweep the damping slider (else the first one) against the kept, dashed curve.
    const sliders = (await pl())?.sliders ?? [];
    const slider = sliders.find((s) => /damp/i.test(s.name)) ?? sliders[0];
    for (const v of slider?.sweep ?? []) {
      await run("codestudy._tool", "plot", "set", slider.name, v);
      await sleep(700);
    }
    await sleep(3000);
  });
}

/** Makes the Playground or Plot session again (a real Claude run), replacing the saved one. */
async function regenerate(kind, file, line) {
  await tidy();
  await open(file, line);
  await run(`codestudy.claude.${kind}`);
  if (!(await answer())?.tools?.length) throw new Error(`no ${kind}: ${(await answer())?.statusText}`);
  const made = path.join(repo, ".codestudy", "sessions");
  for (const f of fs.readdirSync(savedSessions).filter((f) => f.includes(kind))) fs.rmSync(path.join(savedSessions, f));
  for (const f of fs.readdirSync(made)) fs.cpSync(path.join(made, f), path.join(savedSessions, f));
  console.log(`demo: ${kind} session replaced`);
}

/** You drive: a tidy window with the examples and the saved sessions, open until you close it. */
async function manual() {
  await tidy();
  await run("workbench.view.explorer");
  await open("search.ts", 5);
  console.log("demo: ready for you; close the window when you're done");
  await new Promise(() => {});
}

/** A still of this VS Code's own window, whatever is in front of it on the screen, as docs/media/<name>.png. */
async function shot(name) {
  if (only.length && !only.includes(name)) return;
  await run("notifications.clearAll");
  await sleep(1200);
  // run.mjs takes it, and removes the request when it's done.
  const request = path.join(control, "shot.txt");
  fs.writeFileSync(request, name);
  await waitFor(() => !fs.existsSync(request), `the ${name} screenshot`, 20_000);
}

/** The screenshots to take (DEMO_ONLY, e.g. "explain,plot"); all when empty. */
const only = (process.env.DEMO_ONLY ?? "").split(",").filter(Boolean);

/** One screenshot per feature, from the saved sessions and a prepared review (no AI). */
async function shots() {
  // Reviews: the CodeStudy side bar, and a review diff with a human comment and an AI suggestion.
  await tidy();
  await run("workbench.view.extension.codestudy");
  await sleep(1500);
  const reviews = await vscode.commands.executeCommand("codestudy._reviewRows", (await repoReview()));
  console.log(`demo: review rows ${JSON.stringify(reviews)}`);
  const review = await repoReview();
  const file = review.files.find((f) => f.path === "spring.ts");
  await run("codestudy.openFileDiff", { kind: "file", review, file, reviewed: false });
  await sleep(3000);
  await shot("review");

  // Explain: the notebook, its Chat cell and Math cell, and the input box with proposals.
  await replay("explain", "search.ts", 5);
  await sleep(2500);
  await shot("explain");

  // Examples & Playground: stepping inside insertAt, shown in the editor.
  await replay("playground", ...INSERT_AT);
  await waitFor(async () => (await run("codestudy._playground"))?.steps > 0, "the Playground to run");
  for (const go of ["over", "over", "over", "over", "over"]) {
    await run("codestudy._playgroundMove", go);
    await sleep(500);
  }
  await sleep(1500);
  await shot("playground");
  await run("codestudy._playgroundMove", "stop");

  // Plot: a suggestion drawn, a kept curve, the damping slider moved.
  await replay("plot", "spring.ts", 7);
  await waitFor(async () => (await run("codestudy._plot"))?.suggestions?.length > 0, "the Plotter");
  await run("codestudy._plotChoose", 0);
  await sleep(1500);
  await run("codestudy._tool", "plot", "keep");
  const slider = ((await run("codestudy._plot"))?.sliders ?? []).find((s) => /damp/i.test(s.name));
  if (slider) await run("codestudy._tool", "plot", "set", slider.name, slider.sweep[3]);
  await sleep(2000);
  await shot("plot");
}

/** The prepared review (run.mjs makes it), as the extension sees it. */
async function repoReview() {
  const { Git, ReviewStore } = await import("@codestudy/core");
  return new ReviewStore(new Git(repo)).load(process.env.DEMO_REVIEW);
}

exports.run = async () => {
  if (phase === "shots") return shots();
  if (phase === "manual") return manual();
  if (phase === "generate") await generate();
  else if (phase === "explain") await explainScene();
  else if (phase === "playground") await regenerate("playground", ...INSERT_AT);
  else if (phase === "plot") await regenerate("plot", "spring.ts", 7);
  else await recordPhase();
};
