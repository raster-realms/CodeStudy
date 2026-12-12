// Records the README's GIFs. Opens a separate VS Code on a temporary git copy of /examples and plays the scenes in
// scenes.cjs while record.py captures the screen.
//
//   node demo/run.mjs generate   real Claude runs make the study sessions (saved to demo/sessions); records explain
//   node demo/run.mjs record     replays the saved sessions (no AI) and records the Playground and Plot
//   node demo/run.mjs explain    records only the explain scene again (real Claude runs; keeps the saved sessions)
//   node demo/run.mjs playground makes the Playground session again (a real Claude run), replacing the saved one
//   node demo/run.mjs plot       the same for the Plot session
//   node demo/run.mjs manual     opens the demo VS Code with the saved sessions for you to drive (record with F9);
//                                close the window when you're done
//   node demo/run.mjs shots [a,b] takes the README's screenshots (no AI; all, or only those named) into docs/media. It asks the demo
//                                VS Code for a picture of its own window, so nothing else on the screen is in it
//
// For the GIFs, start record.py first (python demo/record.py), and keep your hands off the mouse while a scene plays.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";
import { Git } from "@codestudy/core";
import { screenshot } from "./screenshot.mjs";

const phase = process.argv[2];
const PHASES = ["generate", "record", "explain", "playground", "plot", "manual", "shots"];
if (!PHASES.includes(phase)) throw new Error(`usage: node demo/run.mjs ${PHASES.join("|")}`);

/** Where the demo VS Code takes screenshot requests (only this computer can reach it). */
const PORT = 9377;

const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, "../../../examples");
const sessions = join(here, "sessions");
const control = join(here, ".control");
mkdirSync(control, { recursive: true });

// The workspace: the example files at the root of a fresh git repository.
const repo = mkdtempSync(join(tmpdir(), "codestudy-demo-"));
for (const f of readdirSync(examples).filter((f) => f.endsWith(".ts"))) cpSync(join(examples, f), join(repo, f));
const git = new Git(repo);
await git.run(["init", "-q", "-b", "main"]);
await git.run(["config", "user.name", "Demo"]);
await git.run(["config", "user.email", "demo@example.com"]);
await git.run(["add", "."]);
await git.run(["commit", "-q", "-m", "Examples"]);
if (phase === "record" || phase === "manual" || phase === "shots") {
  if (!existsSync(sessions)) throw new Error("no saved sessions: run `node demo/run.mjs generate` first");
  cpSync(sessions, join(repo, ".codestudy", "sessions"), { recursive: true });
}
let reviewId = "";
if (phase === "shots" || phase === "manual") {
  // Something to review: a second commit that changes spring.ts, with a human comment and an AI suggestion.
  const spring = join(repo, "spring.ts");
  const before = readFileSync(spring, "utf8");
  writeFileSync(
    spring,
    before
      .replace("  const omega = Math.sqrt(stiffness / mass); // natural frequency", "  if (mass <= 0) return 0;\n  const omega = Math.sqrt(stiffness / mass); // natural frequency")
      .replace("if (zeta >= 1) {", "if (zeta > 0.98) {"),
  );
  await git.run(["commit", "-q", "-am", "Spring: guard zero mass, treat near-critical damping as critical"]);
  const { ReviewStore, addThread, makeComment, fileAtRevision } = await import("@codestudy/core");
  const store = new ReviewStore(git);
  const review = await store.create({ title: "Spring: zero mass and near-critical damping", author: "Demo", target: { kind: "commit", commit: "HEAD" } });
  const head = review.revisions[0].sha;
  const content = await fileAtRevision(git, head, "spring.ts");
  const lineOf = (text) => content.split("\n").findIndex((l) => l.includes(text)) + 1;
  await store.update(review.id, (r) => {
    addThread(r, {
      path: "spring.ts", revision: head, fileContent: content, startLine: lineOf("if (mass <= 0)"), severity: "question",
      comment: makeComment("Alex", "human", "Should a zero mass really return 0, or is it a caller bug we want to hear about?"),
    });
    addThread(r, {
      path: "spring.ts", revision: head, fileContent: content, startLine: lineOf("zeta > 0.98"), severity: "defect",
      comment: makeComment("Claude", "ai", "`zeta > 0.98` now sends slightly under-damped springs (0.98 < ζ < 1) down the critically damped formula, so they no longer overshoot. The doc comment says the switch is at critical damping (ζ ≥ 1)."),
    });
  });
  reviewId = review.id;
}

// A clean profile: dark theme, a maximized window, nothing that isn't CodeStudy.
const userData = mkdtempSync(join(tmpdir(), "codestudy-demo-user-"));
mkdirSync(join(userData, "User"), { recursive: true });
writeFileSync(
  join(userData, "User", "settings.json"),
  JSON.stringify(
    {
      "codestudy.claudePath": process.env.CODESTUDY_CLAUDE ?? join(homedir(), ".local", "bin", "claude.exe"),
      "codestudy.sessions.location": "repo",
      "window.newWindowDimensions": "maximized",
      "window.commandCenter": false,
      "window.title": "${activeEditorShort}${separator}CodeStudy",
      "workbench.colorTheme": "Default Dark Modern",
      "workbench.startupEditor": "none",
      "workbench.tips.enabled": false,
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "chat.disableAIFeatures": true,
      "chat.commandCenter.enabled": false,
      "editor.fontSize": 15,
      "editor.minimap.enabled": false,
      "editor.stickyScroll.enabled": false,
      "breadcrumbs.enabled": false,
      "security.workspace.trust.enabled": false,
      "git.openRepositoryInParentFolders": "never",
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
    },
    null,
    2,
  ),
);

// The scenes ask for a screenshot by writing its name here; removing the file says it's taken.
const wanted = join(control, "shot.txt");
rmSync(wanted, { force: true });
let busy = false;
const watching = setInterval(async () => {
  if (busy || !existsSync(wanted)) return;
  busy = true;
  const name = readFileSync(wanted, "utf8").trim();
  try {
    if (name) await screenshot(PORT, resolve(here, `../../../docs/media/${name}.png`)), rmSync(wanted, { force: true }), console.log(`demo: ${name}.png`);
  } catch (e) {
    console.error(`demo: ${name}: ${e.message}`);
  }
  busy = false;
}, 200);

const installed = process.env.CODESTUDY_VSCODE ?? join(homedir(), "AppData/Local/Programs/Microsoft VS Code/Code.exe");
try {
  await runTests({
    vscodeExecutablePath: existsSync(installed) ? installed : undefined,
    extensionDevelopmentPath: resolve(here, ".."),
    extensionTestsPath: resolve(here, "scenes.cjs"),
    launchArgs: [repo, "--disable-extensions", "--user-data-dir", userData, "--skip-welcome", "--skip-release-notes", ...(phase === "shots" ? [`--remote-debugging-port=${PORT}`, "--remote-allow-origins=*", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] : [])],
    extensionTestsEnv: { DEMO_PHASE: phase, DEMO_REPO: repo, DEMO_CONTROL: control, DEMO_SESSIONS: sessions, DEMO_REVIEW: reviewId, DEMO_ONLY: process.argv[3] ?? "" },
  });
} finally {
  clearInterval(watching);
  rmSync(repo, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
}
