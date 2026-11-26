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
  // Explain binary search, then Math and Pseudocode (UML is for how classes interact; binary search has none). Recorded live (time-lapsed later), so the steps show too.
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
    await run("codestudy._answerAction", "math");
    await sleep(2500);
    await run("codestudy._answerAction", "pseudo");
    await sleep(4000);
  });
  const explained = await answer();
  if (explained?.status !== "done") throw new Error(`explain ended: ${explained?.statusText}`);
}

async function generate() {
  await explainScene();

  // A Playground for insertion sort, and a Plot for the spring: saved as sessions to replay.
  await tidy();
  await open("sorting.ts", 3);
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
  // The Playground: load an example, then step through it in the editor, into insertAt and back out.
  await replay("playground", "sorting.ts", 3);
  const pg = () => run("codestudy._playground");
  await waitFor(async () => (await pg())?.steps > 0, "the Playground to run");
  const examples = (await pg()).examples;
  await record("playground", 5, async () => {
    await sleep(1500);
    // The first example, already loaded. Into the first insertAt call, a few steps inside, Out back to the loop, Over
    // the next call, then Into the one after that.
    await run("codestudy._tool", "playground", "example", 0);
    await sleep(2000);
    const moves = ["into", "into", "into", "into", "into", "into", "out", "over", "over", "over", "into", "into", "into", "into", "into"];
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

/** Makes the Playground session again (a real Claude run), replacing the saved one. */
async function regeneratePlayground() {
  await tidy();
  await open("sorting.ts", 3);
  await run("codestudy.claude.playground");
  const made = path.join(repo, ".codestudy", "sessions");
  for (const f of fs.readdirSync(savedSessions).filter((f) => f.includes("playground"))) fs.rmSync(path.join(savedSessions, f));
  for (const f of fs.readdirSync(made)) fs.cpSync(path.join(made, f), path.join(savedSessions, f));
  console.log(`demo: playground session replaced`);
}

/** You drive: a tidy window with the examples and the saved sessions, open until you close it. */
async function manual() {
  await tidy();
  await run("workbench.view.explorer");
  await open("search.ts", 5);
  console.log("demo: ready for you; close the window when you're done");
  await new Promise(() => {});
}

/** A still: records half a second; make_gifs.py --png keeps its last frame. */
async function shot(name) {
  if (only.length && !only.includes(name)) return;
  await run("notifications.clearAll");
  await sleep(1200);
  fs.writeFileSync(flag, JSON.stringify({ name, fps: 4 }));
  await sleep(1600);
  fs.rmSync(flag, { force: true });
  await sleep(900);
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

  // Explain: the paragraph and the section buttons, Math below.
  await replay("explain", "search.ts", 5);
  await sleep(1500);
  await shot("explain");

  // Examples & Playground: stepping inside insertAt, shown in the editor.
  await replay("playground", "sorting.ts", 3);
  await waitFor(async () => (await run("codestudy._playground"))?.steps > 0, "the Playground to run");
  for (const go of ["into", "into", "into", "into", "into"]) {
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
  else if (phase === "playground") await regeneratePlayground();
  else await recordPhase();
};
