// The answer panel's page script (src/ai/panel/answerPanel.ts). It only draws what the extension sends in "update"
// messages and reports clicks back; all state lives in the extension.
// @ts-check
/* global acquireVsCodeApi, mermaid */

const vscode = acquireVsCodeApi();
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));

const dark = document.body.classList.contains("vscode-dark") || document.body.classList.contains("vscode-high-contrast");
if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });

/** @type {string[]} */
let lengthLabels = [];
/** The live tools (Playgrounds, Plotters) in this answer, as the extension sent them. */
/** @type {any[]} */ let tools = [];
let lastAccent = "";

/** What block toolbars can do: talk to the extension, and open the close-up view. */
const blockApi = {
  post: (/** @type {object} */ message) => vscode.postMessage(message),
  zoom: (/** @type {Element} */ el) => window.CodeStudyZoom?.open(el),
};

// ---- Clicks → extension ----

$("stop").addEventListener("click", () => vscode.postMessage({ type: "stop" }));
$("export").addEventListener("click", () => vscode.postMessage({ type: "export" }));
$("length").addEventListener("input", () => ($("lengthLabel").textContent = lengthLabels[$("length").value] ?? ""));
$("length").addEventListener("change", () => vscode.postMessage({ type: "length", length: Number($("length").value) }));
document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  const cite = target.closest("a.cite");
  if (cite) {
    e.preventDefault();
    vscode.postMessage({ type: "open", target: /** @type {HTMLElement} */ (cite).dataset.open });
  }
  const button = /** @type {HTMLButtonElement | null} */ (target.closest("button.more"));
  if (button && !button.disabled) vscode.postMessage({ type: "action", id: button.dataset.id });
});

// ---- Extension → page ----

window.addEventListener("message", ({ data }) => {
  if (data.type === "collect") return collectForExport();
  if (data.type === "toolCall") return window.CodeStudyToolHost.call(data);
  if (data.type !== "update") return;
  const running = data.status === "running";
  const accent = JSON.stringify(data.accent ?? {});
  for (const [k, v] of Object.entries(data.accent ?? {})) document.documentElement.style.setProperty(`--cs-${k}`, String(v));
  if (accent !== lastAccent && lastAccent) window.CodeStudyToolHost.refreshAll();
  lastAccent = accent;
  $("export").hidden = running || !data.blocks.length;

  lengthLabels = data.lengthLabels;
  $("length").max = String(lengthLabels.length - 1);
  $("length").value = data.length;
  $("lengthLabel").textContent = lengthLabels[data.length];

  $("status").textContent = data.statusText;
  $("status").className = data.status === "error" ? "error" : "";
  $("spin").style.display = running ? "" : "none";
  $("stop").style.display = running ? "" : "none";

  drawUsage(data.usage);

  $("steps").replaceChildren(...data.steps.map((/** @type {string} */ s) => Object.assign(document.createElement("li"), { textContent: s })));
  $("stepsTitle").textContent = `Steps (${data.steps.length})`;
  if (!running && data.blocks.length) $("stepsBox").open = false;

  tools = data.tools ?? [];
  window.CodeStudyToolHost.setTools(tools);
  drawBlocks(data.blocks);
  // One run at a time: the section prompts wait while the AI works, and the one that asked says so.
  document.querySelectorAll("form.ask, .make-live").forEach((f) => {
    f.querySelectorAll("input, button").forEach((el) => (/** @type {HTMLInputElement} */ (el).disabled = running));
    if (!running) f.classList.remove("asking");
  });
  $("actions").replaceChildren(
    ...data.actions.map((/** @type {{id: string, label: string}} */ a) => {
      const b = Object.assign(document.createElement("button"), { className: "more", textContent: a.label, disabled: running });
      b.dataset.id = a.id; // dataset can't be assigned as a whole
      return b;
    }),
  );
});

/**
 * Draws the answer's blocks through the block registry, grouped into sections: each `#`/`##` heading starts one,
 * drawn as a fold-away box with the heading as its title. A block or section whose key is unchanged keeps its
 * element (and whether it's folded), so a diagram isn't redrawn and a Playground keeps running when a section is
 * added below it.
 */
function drawBlocks(/** @type {any[]} */ blocks) {
  const answer = $("answer");
  /** @type {Map<string, HTMLElement>} */
  const existing = new Map([...answer.querySelectorAll("[data-key]")].map((el) => [/** @type {HTMLElement} */ (el).dataset.key ?? "", /** @type {HTMLElement} */ (el)]));
  /** The first element this draw adds (a new section, or a follow-up inside one): scrolled into view below. */
  /** @type {HTMLElement | undefined} */ let added;
  const firstDraw = existing.size === 0;
  const blockEl = (/** @type {any} */ b) => {
    const known = existing.get(b.key);
    if (known) return known;
    const el = window.CodeStudyBlocks.create(b, blockApi);
    added ??= el;
    return el;
  };
  /** @type {HTMLElement[]} */ const top = [];
  /** @type {HTMLElement | undefined} */ let section;
  /** @type {HTMLElement[]} */ let inSection = [];
  const close = () => {
    if (section) {
      const { askForm: form, liveBanner: banner } = /** @type {any} */ (section);
      const title = section.querySelector("summary")?.textContent?.trim() ?? "";
      const hasTool = inSection.some((el) => el.classList.contains("block-tool"));
      // A Playground or Plot section saved as text only (before they were live) offers to build the live one.
      const textOnly = !hasTool && /^(🧪\s*Examples & Playground|📈\s*Plot)/u.test(title);
      form.querySelector("input").placeholder =
        hasTool || textOnly ? "Ask for another one here, e.g. \"with negative numbers\"…" : `Ask more about ${title || "this"}…`;
      sameChildren(section, [/** @type {HTMLElement} */ (section.firstElementChild), ...(textOnly ? [banner] : []), ...inSection, form]);
    }
    (section = undefined), (inSection = []);
  };
  for (const b of blocks) {
    if (b.kind === "text" && /^<h[12][\s>]/.test(b.html)) {
      close();
      const known = existing.get(`section:${b.key}`);
      section = known ?? newSection(b);
      if (!known) added ??= section;
      top.push(section);
      // The heading is the section's title now, so the block shows only what follows it.
      if (!existing.has(b.key)) {
        const el = blockEl(b);
        el.querySelector(".block-body > :first-child")?.remove();
        existing.set(b.key, el);
      }
    }
    (section ? inSection : top).push(blockEl(b));
  }
  close();
  if (sameChildren(answer, top)) drawDiagrams();
  // A section (or a follow-up) arriving under what you're reading scrolls into view; the first answer doesn't move.
  if (added && !firstDraw) added.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Makes `parent`'s children exactly `children`, moving nothing if they already are. Returns whether it changed them. */
function sameChildren(/** @type {HTMLElement} */ parent, /** @type {HTMLElement[]} */ children) {
  if (children.length === parent.children.length && children.every((el, i) => el === parent.children[i])) return false;
  parent.replaceChildren(...children);
  return true;
}

/** A fold-away section titled by the heading of block `b`; the heading itself moves into the title. */
function newSection(/** @type {any} */ b) {
  const section = document.createElement("details");
  section.className = "answer-section";
  section.open = true;
  section.dataset.key = `section:${b.key}`;
  const title = document.createElement("summary");
  const probe = document.createElement("div");
  probe.innerHTML = b.html;
  const heading = probe.firstElementChild;
  title.innerHTML = heading?.innerHTML ?? "";
  title.className = heading?.tagName === "H1" ? "level-1" : "level-2";
  section.append(title);
  /** @type {any} */ (section).askForm = askForm(section);
  /** @type {any} */ (section).liveBanner = liveBanner(section);
  return section;
}

/** The section's number among the answer's sections: how the extension finds it in the markdown. */
const sectionIndex = (/** @type {HTMLElement} */ section) => [...$("answer").querySelectorAll(":scope > details.answer-section")].indexOf(section);

/** For a Playground or Plot section saved as text only: a note and the button that builds the live one here. */
function liveBanner(/** @type {HTMLElement} */ section) {
  const banner = document.createElement("div");
  banner.className = "make-live";
  const note = Object.assign(document.createElement("span"), {
    textContent: "Saved as text, before the controls were live: no examples to load, no stepping.",
  });
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: "▶ Make it live", title: "Ask the AI for it again and add the live controls here" });
  button.addEventListener("click", () => {
    vscode.postMessage({ type: "ask", section: sectionIndex(section), question: "", makeLive: true });
    banner.classList.add("asking");
  });
  banner.append(note, button);
  return banner;
}

/**
 * A section's prompt box: continue this kind of study (more Math, another diagram, another Playground). The answer
 * is added at the end of this section. The section is identified by its place among the answer's sections.
 */
function askForm(/** @type {HTMLElement} */ section) {
  const form = document.createElement("form");
  form.className = "ask";
  const input = Object.assign(document.createElement("input"), { type: "text", maxLength: 500 });
  const button = Object.assign(document.createElement("button"), { type: "submit", textContent: "Ask", title: "Answer it in this section" });
  form.append(input, button);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    const index = sectionIndex(section);
    vscode.postMessage({ type: "ask", section: index, question });
    input.value = "";
    form.classList.add("asking");
  });
  return form;
}

/**
 * For Export: the answer as drawn (diagrams are SVG only here), every section unfolded, without toolbars, each live
 * tool replaced by its written summary, each diagram on its own, and the theme.
 */
function collectForExport() {
  const answer = /** @type {HTMLElement} */ ($("answer").cloneNode(true));
  answer.querySelectorAll(".block-tools, .block-lang, form.ask, .make-live").forEach((el) => el.remove());
  answer.querySelectorAll("details").forEach((d) => d.setAttribute("open", ""));
  answer.querySelectorAll(".block-tool").forEach((el) => {
    const index = Number(/** @type {HTMLElement} */ (el).querySelector(".block-body")?.dataset.index ?? -1);
    el.innerHTML = tools[index]?.summaryHtml ?? "";
  });
  const svgs = [...answer.querySelectorAll("pre.mermaid svg")].map((svg) => {
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    return svg.outerHTML;
  });
  vscode.postMessage({ type: "collected", html: answer.innerHTML, svgs, dark });
}

/** The header badge and the Usage table: one row per run, plus a total when there's more than one. */
function drawUsage(/** @type {{badge: string, rows: any[], total?: any}} */ usage) {
  $("usageBadge").textContent = usage.badge;
  $("usageBox").hidden = !usage.rows.length;
  const tr = (/** @type {any} */ r, /** @type {string} */ cls = "") => {
    const row = el("tr", { className: cls });
    row.append(...[r.title, r.input, r.cached, r.output, r.cost].map((t) => el("td", { textContent: t })));
    return row;
  };
  $("usage").tBodies[0].replaceChildren(...usage.rows.map((r) => tr(r)), ...(usage.total ? [tr(usage.total, "total")] : []));
}

const el = (/** @type {string} */ tag, props = {}) => Object.assign(document.createElement(tag), props);

/** Draws diagrams not drawn yet, then reports how many diagrams exist (the integration tests check it). */
function drawDiagrams() {
  const pending = [...document.querySelectorAll("pre.mermaid:not([data-processed])")];
  if (!window.mermaid || !pending.length) return;
  mermaid
    .run({ nodes: pending })
    .catch((/** @type {unknown} */ e) => console.error("mermaid", e))
    .finally(() => vscode.postMessage({ type: "rendered", diagrams: document.querySelectorAll("pre.mermaid svg").length }));
}

vscode.postMessage({ type: "ready" });
