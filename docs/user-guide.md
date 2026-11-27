# CodeStudy user guide

CodeStudy is a code review tool for VS Code in the style of Atlassian Crucible, with Claude on top. You review a
commit, a whole branch, or the full history of one file. You comment on lines, and Claude can review the changes,
explain any method or class with math, examples, call sites and UML diagrams, and tell you why a line is the way it
is.

Everything is stored in your git repository. There is no server and no account, and Claude is your own Claude Code.

- [1. Install](#1-install)
- [2. Set up Claude](#2-set-up-claude)
- [3. Ideas you need to know](#3-ideas-you-need-to-know)
- [4. The Reviews sidebar](#4-the-reviews-sidebar)
- [5. Creating a review](#5-creating-a-review)
- [6. Reading a review: diffs](#6-reading-a-review-diffs)
- [7. Comments](#7-comments)
- [8. Review with Claude](#8-review-with-claude)
- [9. Explain with Claude](#9-explain-with-claude)
- [10. Why is this line like this?](#10-why-is-this-line-like-this)
- [11. Blame](#11-blame)
- [12. Ask Claude about a review](#12-ask-claude-about-a-review)
- [13. The answer panel](#13-the-answer-panel)
- [14. Sharing reviews with your team](#14-sharing-reviews-with-your-team)
- [15. Using CodeStudy from your own Claude chat (MCP)](#15-using-codestudy-from-your-own-claude-chat-mcp)
- [16. Settings](#16-settings)
- [17. Every command and where to find it](#17-every-command-and-where-to-find-it)
- [18. What Claude can and can't do](#18-what-claude-can-and-cant-do)
- [19. Troubleshooting](#19-troubleshooting)
- [20. Limitations](#20-limitations)

---

## 1. Install

CodeStudy isn't on the Marketplace yet. Install it from a `.vsix` package:

1. Build it (see [Building from source](#building-from-source)), or download `codestudy.vsix` from a release.
2. Install it:
   ```bash
   code --install-extension codestudy.vsix
   ```
   Or, in VS Code: **Extensions** view → `…` menu → **Install from VSIX…**.
3. Reload VS Code (`Ctrl+Shift+P` → **Developer: Reload Window**).
4. Open a folder that is a git repository. The CodeStudy icon (a magnifying glass over `< >`) appears in the
   activity bar on the left.

CodeStudy needs `git` on your PATH and VS Code 1.95 or newer.

### Building from source

Needs Node.js 20 or newer.

```bash
git clone <this repository>
cd codestudy
npm install
npm run build
npm run package -w codestudy      # writes packages/vscode/codestudy.vsix
```

## 2. Set up Claude

Reviews, comments, diffs and blame work without Claude. The Claude buttons need **Claude Code**, Anthropic's
command-line tool, installed and signed in on your computer. CodeStudy runs it in the background; it uses your own
Claude account and plan.

1. Install Claude Code (see Anthropic's Claude Code documentation). On Windows, in PowerShell:
   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```
   Or with npm: `npm install -g @anthropic-ai/claude-code`.
2. Sign in once, in a terminal:
   ```bash
   claude
   ```
   then type `/login`, sign in, and `/exit`.
3. Check it's on your PATH:
   ```bash
   claude --version
   ```
4. Restart VS Code fully, so it sees the new PATH.

If `claude --version` says the command isn't found, find the program (`where claude` on Windows; it's often in
`%USERPROFILE%\.local\bin\claude.exe`) and put its full path in the setting **CodeStudy: Claude Path**.

The Claude Desktop app ships its own copy of Claude Code, but that copy isn't on your PATH and isn't signed in for
use outside the app. Install the command-line tool as above.

### Or: a local model with LM Studio

You can run the AI features on a model on your own computer instead: free, private, and offline.

1. Install [LM Studio](https://lmstudio.ai), download a model, and load it. Pick one that supports **tool use**
   (LM Studio marks these); a coding model with a large context works best.
2. In LM Studio's **Developer** tab, click **Start Server** (it runs on `http://localhost:1234` by default).
3. In VS Code: **Settings → CodeStudy › AI › AI Provider → LM Studio**. Optionally set **LM Studio Model**; empty
   uses the first model loaded. If the server runs elsewhere, set **LM Studio URL**.

The menus then say "Explain with AI", "Review with AI" and so on. The model gets the same review tools and read-only
access to your repository as Claude (CodeStudy runs the tool calls for it). Answers depend a lot on the model: small
models are fast but less reliable, especially for reviews, UML and Playgrounds. The Σ usage shows tokens; there's no
cost. A model without tool support still answers, from the code in the question alone.

## 3. Ideas you need to know

**Review.** A named set of changes to look at, with its own id like `cr-1a2b3c4d`. A review has:

| Part | What it is |
|---|---|
| Target | What is reviewed: one commit, a branch range, or a file's history |
| Base | The commit everything is compared against |
| Revisions | The commits in the review, oldest first |
| Files | Every file the review changes, with its status (`A` added, `M` modified, `D` deleted, `R` renamed) |
| Threads | Comment threads on line ranges |
| Summary | An overall markdown summary, usually written by Claude |

**Three kinds of review:**

| Kind | Compares | Good for |
|---|---|---|
| Commit | the commit against its parent | one change |
| Branch | everything a branch changed since it split from another branch (`git merge-base`) | a feature branch before merging |
| File history | every commit that touched one file (following renames) | understanding how a file grew |

**Thread.** A comment conversation anchored to a line range at a particular revision. A thread has a type
(📝 Note, ❓ Question or 🐞 Defect) and is either open or ✅ resolved.

**AI suggestion.** A comment written by Claude. It starts as a *suggestion*: you **accept** it (it becomes a normal
comment) or **dismiss** it (it's hidden, but kept in the history). Claude never adds normal comments directly.

**Stored in git.** Each review lives in your repository under the ref `refs/codestudy/reviews/<id>`. Every change
to a review is a new git commit on that ref, so a review has its own history. Your branches, working tree and index
are never touched.

## 4. The Reviews sidebar

Click the CodeStudy icon in the activity bar.

**Title bar buttons:**

| Button | Does |
|---|---|
| ＋ New Review… | Choose Branch, Commit or File history |
| ✨ Review with Claude | Pick a review and have Claude review it |
| ⟳ Refresh | Reload the list (it also refreshes by itself when reviews change) |

**Review rows** show the title, then the id, state, number of commits and how many AI suggestions are waiting. The
icon tells you where the review stands:

| Icon | Meaning |
|---|---|
| purple ✨ | Claude's suggestions are waiting for you to accept or dismiss |
| yellow 💬 | Open comment threads |
| green ✔ | All threads resolved, or Claude has written a summary |
| blue commit / branch / history | Nothing commented yet; the icon shows the review kind |

Hover a review row for the ✨ Review with Claude button, and its tooltip for the commit list and summary.
Right-click it for **Review with Claude** and **Ask Claude about This Review**.

**File rows** (expand a review) show the file's change type, **how many comments it has** (💬 3) and how many of its
threads are still open. Click a file to open its diff. Hover for ✅ **Mark as Reviewed**, ✨ **Review This File with
Claude** and **Compare Revisions…**.

**Reviewed files.** ✅ **Mark as Reviewed** moves a file into a **✓ Reviewed** folder at the bottom of its review, so
the files you still have to look at stay on top. The review row shows your progress ("3/10 reviewed"). **Mark as Not
Reviewed** (on the file, or on the whole Reviewed folder) brings files back. Marks are personal: they're stored per git
user name, so they don't change anyone else's view. Select several files to mark them together.

When the repository has no reviews yet, the sidebar shows buttons to create one.

### Tracking and the trash

Hover a review row for two more buttons, also in its right-click menu:

| Button | Does |
|---|---|
| 📌 Track / Stop Tracking | Pins the review into a **Tracking** group at the top of the list |
| 🗑 Move to Trash | Moves it into a collapsed **Trash** group at the bottom |

The sidebar works like a mailbox: four folders, always shown, each with its count: **📌 Tracking**, **📋 Reviews**,
**📚 Study sessions** and **🗑 Trash**.

**Study sessions:** every finished AI answer is saved automatically as a Markdown file and kept until you delete it
from the Trash. Answers about a review (**Review with Claude**, **Review This File**, **Ask about This Review**) are
listed inside that review, in its **💬 Questions & AI reviews** folder; answers about code (Explain, Examples &
Playground, Plot, Why) are listed under **📚 Study sessions**. If a review is deleted, its answers move to Study
sessions. Click one to reopen it with its diagrams, formulas,
token usage and the section buttons you hadn't used yet, without running the AI again. Right-click: **Rename**,
**Move to Trash**; in the Trash, **Restore** or **Delete Permanently**. The setting **CodeStudy › Study sessions ›
Location** decides where the files live: `.codestudy/sessions/` in the repository (commit them, or add the folder to
`.gitignore`), or private VS Code storage.

- **Tracking is personal.** It's stored per git user name (`git config user.name`), so pinning a review doesn't
  change anyone else's list.
- **The trash is shared.** A review in the trash is in the trash for everyone who fetches it. It keeps all its
  comments, and the Claude commands skip it.

In the **Trash** group:

| Button | Does |
|---|---|
| ↺ Restore from Trash | Puts the review back in the main list |
| ✕ Delete Permanently | Deletes the review and its history from this repository, after you confirm |
| Empty Trash (on the Trash group) | Deletes everything in the trash permanently, after you confirm |

Only reviews already in the trash can be deleted, so nothing is lost by one mis-click.

Select several reviews with `Ctrl`/`Shift`+click to track, trash, restore or delete them together.

> Deleting removes the review from your repository only. If you had pushed it, the copy on the remote stays, and the
> next fetch brings it back. Delete it there too: `git push origin :refs/codestudy/reviews/<id>`.

## 5. Creating a review

Use ＋ in the sidebar title, the welcome buttons, or the command palette (`Ctrl+Shift+P`, type `CodeStudy`).

**Branch.** Choose the base branch (for example `main`), then the branch with the changes. The review covers every
commit on the second branch that isn't on the first, compared against their merge base.

**Commit.** Choose a commit from the recent history. The review covers that one commit.

**File history.** Open the file first, then run **Create Review from File History**. The review covers every commit
that touched the file, following renames.

The new review appears in the sidebar, titled automatically (for example `feature/drift → main`).

> Reviews of very large branches (hundreds of files) work, but they're hard to read and too big for Claude to review
> in one go. Prefer smaller branches, or review the files that matter one by one (see
> [Review with Claude](#8-review-with-claude)).

## 6. Reading a review: diffs

Click a file in the sidebar. A side-by-side diff opens: the base on the left, the review's last commit on the right.
The tab title shows both short commit ids.

These diff documents are read-only snapshots of the files at those commits, served straight from git. They don't
change when you edit your working tree.

**Compare Revisions…** (hover a file row) lets you pick any two points in the review: the base or any of its
commits. Use it to see what one commit in the middle of a branch did to a file.

## 7. Comments

Comments live in review diffs, on the right side (the review's latest version of the file).

**Add a comment.** Hover the gutter next to a line and click the `+`, or select several lines first. Type markdown
and press **Add Comment**. The author is your `git config user.name`.

**On a thread:**

| Action | Where |
|---|---|
| Reply | Type in the thread's reply box |
| 🏷 Change Type | Thread header: Note, Question or Defect |
| ✓ Resolve / Reopen | Thread header |
| ✓ Accept / ✕ Dismiss | On a Claude suggestion |

Replying to a resolved thread reopens it. Dismissing the only comment of a thread hides the whole thread.

Comment avatars show who wrote what: a purple sparkle for Claude, a blue person for humans. Claude's comments are
labelled **✨ AI suggestion** until you accept them, then **✨ AI**.

Every change is saved to the review in git immediately, and the sidebar counts update.

## 8. Review with Claude

Claude reads the review's diffs, the surrounding code and the history, then leaves comments on real problems and
writes the review summary.

**Start it from:**
- the ✨ button on a review row, or right-click → **Review with Claude**
- ✨ **Review with Claude** in the sidebar title (it asks which review)
- right-click inside a review diff → **Review with Claude**

**What Claude does:**
1. Reads the review (`get_review`) and the diff of each changed file (`get_diff`).
2. Reads surrounding code and history where it helps (`get_file`, `get_blame`, `get_commit`, and Read/Grep on your
   working tree).
3. Leaves comments only for real issues: bugs as 🐞 Defect, risky or unclear code as ❓ Question or 📝 Note. No style
   nitpicks.
4. Writes the summary (`set_review_summary`) with three parts: **What changed**, **Risks**, **Where to look
   first**.

The answer panel shows each step while it works, then the summary. The comments appear in the review's diffs as
✨ AI suggestions for you to accept or dismiss; the review row turns purple until you have.

**Big reviews.** If a review changes more than 40 files, CodeStudy asks first:
- **Review the Most Important Files**: Claude picks the 15 to 25 files where bugs are most likely and says which
  areas it didn't read.
- **Choose One File…**: you pick one file for an in-depth review.

**Review one file.** From a file row (hover ✨), from the ✨ button in a review diff's title bar, or right-click in
the diff → **Review This File with Claude**. Claude reviews just that file, comments on it, and doesn't touch the
review summary.

## 9. Explain with Claude

Right-click in any file of your repository, or in a review diff.

| Command | Explains |
|---|---|
| **Explain with Claude** | Your selection. With no selection: the method around the cursor, or the class if the cursor isn't in a method, or else the current line |
| **Explain This Method with Claude** | The method or function around the cursor |
| **Explain This Class with Claude** | The class, struct, interface or enum around the cursor |
| **Explain This Line with Claude** | Just the current line |

The code being explained is selected and glows briefly, so you can see exactly what Claude is looking at.

**How the method or class is found.** CodeStudy asks VS Code's language support for the symbols in the file. Where
there are none (review diffs, or languages without a language extension installed), it falls back to matching
braces: it walks out from the cursor through the enclosing `{ … }` blocks, skipping `if`/`for`/`while` and the
like, until it finds a method header (`name(…)`) or a `class`/`struct` header.

**The answer comes in steps.** Claude first writes one paragraph: what the code is, what it's for and how it works
at a high level. Under it are buttons:

| Button | Adds |
|---|---|
| 📝 Pseudocode | The logic as plain, language-neutral pseudocode (IF / FOR EACH / RETURN), keeping the code's own names, then a note on anything it simplifies |
| 🧮 Math | The algorithm step by step, its formulas in LaTeX with each symbol mapped to a variable, complexity and invariants. If there's no real math, it says so and gives the steps and complexity |
| 🧪 Examples & Playground | Opens worked examples you can load, tweak and step through like a debugger (see below) |
| 📈 Plot | Opens the Plotter with Claude's suggestions of what's worth plotting (see below) |
| 📍 Where it's used | The call sites found with a search, each as a clickable `path:line` with why it's called there |
| 🧩 UML diagram | For a class: a class diagram of its fields, methods, base classes and the classes it talks to. For a method: a sequence diagram of what it calls and what calls it. Drawn with Mermaid, followed by a few notes |

Each button adds its section below what's already there, and disappears once used. If a section fails or you stop
it, its button comes back. Each section is a separate Claude run, so you only wait for (and spend on) what you ask
for.

**A single line** (the cursor on a line with Explain This Line, or a selection within one line) gets just a short
explanation, with no buttons.

Very large classes (over about 12,000 characters) aren't pasted into the prompt; Claude is told the line range and
reads it itself.

### Examples & Playground: step through worked examples

Click **🧪 Examples & Playground** under an explanation, or right-click inside a method → **Examples & Playground with
Claude**.

Claude writes a small JavaScript copy ("port") of the code that records each step it takes, plus 3 to 5 worked
examples. It appears in the answer as a section of its own, live:

- **Examples** as cards: typical, edge and failure cases, each with what it shows and the expected result. Click one
  to load it (the first is loaded for you).
- **Inputs:** sliders for numbers, checkboxes for true/false, dropdowns for choices, with realistic ranges from the
  code. Change any of them; the outputs and the steps update at once.
- **Outputs** of the current run.
- **Step through, in your editor:** stepping happens in your real source file, like a debugger. The current line is
  highlighted with an arrow in the gutter, and each line that has run shows the values it set (`d = 4000`) faintly
  after it. The file opens beside the answer if it isn't open. If the file was renamed, or its lines changed since
  the Playground was made, stepping opens a read-only copy of the code as it was explained ("… (as explained)"),
  so the lines still match. The buttons:

  | Button | Key | What it does |
  |---|---|---|
  | ↓ **Into** | → or F11 | the next step, going into a function the line calls |
  | → **Over** | F10 | the next step in this function, running over calls |
  | ↑ **Out** | Shift+F11 | runs to the end of this function, back to its caller |
  | ◀ **Back** | ← | one step back |
  | ⇥ **To cursor** | | runs to the line your cursor is on in the editor |
  | ⏮ / ⏭ | | first / last step (or drag the step slider) |
  | ■ **Stop** | Esc | stops stepping and clears the editor |

  The keys work while the pointer or focus is in the Playground (VS Code may keep F10 and F11 for its own debugger).
  The Playground shows a **note** on what the step did, the **variables** so far (those this step changed
  highlighted) and the **call stack**, innermost first. Into, Over and Out know about calls only when Claude's copy
  traces into functions defined in the same file; calls into other files are a single step.
- **What the port simplifies** and **the port's source**, with a link to the original code, so you can check they
  match.

**It's a simulation.** The panel runs Claude's copy, not your code. Pure, math-like code (physics, interpolation,
scoring, steering) ports well. Where the code depends on things a copy can't have (engine calls, global game state),
Claude turns them into inputs with sensible defaults and lists them under "What the port simplifies".

**It's safe.** The copy runs in a sealed-off worker: it can't reach VS Code, your files or the network. If one run
takes longer than a second (for example an endless loop), it's stopped and the panel says so; change an input to
try again.

If the code can't be run like this (nothing an input would change), Claude says why instead of opening the panel.
A saved study session keeps the Playground: reopen it and it works again, without asking Claude. An export lists the
examples instead.

### Plot: see what the code computes

Right-click inside a method → **📈 Plot with Claude**, or click **📈 Plot** under an explanation.

Claude looks at the code and **suggests 2 to 5 plots worth seeing**, each with a one-line reason ("shows the peak and
the slide-off after it"). The Plotter appears in the answer as a section of its own:

- **Suggested plots** on the left. Nothing is drawn until you pick one; click one to draw it.
- **The chart:** one or more outputs against a number input over its range. A suggestion can draw **one curve per
  option** of a setting (per surface, with and without boost).
- **Other inputs** as sliders below the chart; move one and the curves redraw.
- **Hover** the chart for a crosshair with each curve's value at that point.
- **📌 Keep curve** freezes the current curves (dashed) so you can compare after moving a slider; **Clear kept**
  removes them.

It uses the same kind of sealed-off JavaScript copy as the Playground, with the same caveats.

### They stay live while you keep exploring

The Playground and the Plotter are sections of the answer like Math or UML, and they stay live: add more sections
below them (even while one is still being written) and they keep their example, inputs, step and kept curves, with
every control working. Fold any section away by clicking its title to make room; a folded Playground keeps its
state.

To get another one, type into the prompt box at the bottom of its section, e.g. "with negative numbers" or "plot it
against the load": Claude builds a new Playground or Plotter around that and adds it to the same section, under the
first one.

Study sessions saved before the Playground and the Plotter were live show them as text only. When you reopen one,
the **🧪 Examples & Playground** and **📈 Plot** buttons are offered again so you can build live ones.

### Ask anything

**💬 Ask Claude…** (right-click menu, the CodeStudy side bar's title bar, or Ctrl+Shift+P → **CodeStudy: Ask
Claude…**) starts a study session from a question of your own about the repository. Claude looks things up in the
repository, cites code as `path:line`, and answers in a **💬 Chat** section: fold it like any other, and use its
prompt to carry the conversation on. Explanations start with a Chat section too.

Under the answer are the same buttons as under an explanation (Pseudocode, Math, Examples & Playground, Plot,
Where it's used, UML), each adding a section of its own. Select some code first and they work on that code; with
nothing selected, Claude names the method or class its answer is about, and they work on that. With a local model
the command is **💬 Ask AI…**.

## 10. Why is this line like this?

Right-click a line → **Why Is This Line Like This?**

Claude blames the line, reads the commit that last changed it, follows it further back if that commit only moved or
reformatted it, and reads any CodeStudy review comments on those commits. The answer has a **Short answer**, the
**History** (each relevant commit with its author, date and reason) and any **Related review discussion**.

In a normal file the line is blamed at `HEAD`, so uncommitted edits aren't part of the history. In a review diff,
it's blamed at that diff's commit.

## 11. Blame

Right-click a line → **Blame This Line**. A message shows the commit, author, date and commit subject, and whether
that commit was covered by a CodeStudy review (and which one). It has two buttons:

- **Ask Claude Why**: runs [Why is this line like this?](#10-why-is-this-line-like-this) on the same line.
- **Copy Commit**: copies the full commit id.

Blame follows lines that were moved or copied between files (`git blame -M -C`). In a review diff, it blames at
that diff's commit.

## 12. Ask Claude about a review

Right-click a review row → **Ask Claude about This Review**, then type any question ("Which of these changes could
break save games?", "Summarise what commit 3 did"). Claude reads what it needs with the CodeStudy tools and answers
in the answer panel. It doesn't leave comments.

## 13. The answer panel

Every Claude command opens an answer panel beside your code, with a sparkle on its tab.

- **While working:** a spinner, the current status and a **Stop** button. The **Steps** list shows what Claude is
  doing ("Reading diff of car.cpp", "Commenting on car.cpp:42", "Searching for …").
- **When done:** the answer as rendered markdown, with math (KaTeX) and diagrams (Mermaid). The steps fold away.
- **Sections:** each part of the answer (Math, Pseudocode, UML, a Playground, a Plot…) is a box with its title on
  top. Click the title to fold it away or open it again. Sections you add later appear below, and the ones above stay
  as they were, including a running Playground or Plotter.
- **A prompt in every section:** the box at the bottom of each section continues that kind of study. Ask "why two?"
  in Math for more math, "show the error path" in UML for another diagram, "with negative numbers" in a Playground
  for another Playground. The answer is added at the end of that section, not at the bottom of the panel, and is
  saved with the study session. One question runs at a time; the box you asked in says "Working on it…".
- **Code references** written as `path:line` are links: click one to open the file at that line.
- **Stop** ends the Claude run. Closing the panel also stops it.
- **Length** slider (in the header): Brief, Short, Normal or Detailed. It sets how long the *next* answers are,
  including the section buttons in this panel, and it's the same as the **Response Length** setting. Brief is a few
  sentences; Detailed covers edge cases and reasoning. Shorter answers are also cheaper.
- **Σ Tokens** (in the header): how many tokens this panel's runs used, and what that would cost at API prices.
  Click it, or open **Usage** under the steps, for one row per run (the explanation, then each section): input
  tokens, how much of the input came from the prompt cache, output tokens and cost. Most of the input is Claude
  Code's own instructions and tool list (roughly 40,000 tokens per run), mostly served from the cache. On a Claude
  subscription the cost isn't billed; it counts toward your plan's limits.
- **Close-up view:** click any diagram or display formula to open it full screen. Zoom with the mouse wheel or
  **+** / **−**, drag to pan, **Fit** (or `0`) to reset, **✕** (or `Esc`) to close.
- **Block toolbars:** an answer is made of blocks (text, formulas, diagrams, code). Hover a block for its buttons:
  - **Diagram:** ⤢ close-up · ⬇ save as SVG · ⧉ copy the Mermaid source
  - **Formula:** ⤢ close-up · ⧉ copy the LaTeX
  - **Code** (pseudocode, examples): ⧉ copy
- **Colours:** the panel's accent colour (buttons, badges, sliders) is set by **CodeStudy › UI › Accent Colour**.
- **Export…** (in the header, once there's an answer): saves the whole study session (the explanation, every
  section, diagrams, formulas and token usage) as:
  - **Markdown (.md):** diagrams stay as Mermaid and formulas as LaTeX, so it renders on GitHub and in most editors.
  - **Web page (.html):** diagrams already drawn; opens in any browser (it loads the math font from the web).
  - **Diagrams (.svg):** each diagram as its own file, for docs and slides.

  You choose the folder; it starts in `docs/codestudy/` when that exists, else the repository root.

Each command opens its own panel, so you can keep several answers open side by side.

## 14. Sharing reviews with your team

Reviews are git refs, so they travel with push and fetch, but a plain `git push`/`git clone` doesn't include them.
Push and fetch them explicitly:

```bash
git push origin "refs/codestudy/reviews/*:refs/codestudy/reviews/*"
git fetch origin "+refs/codestudy/reviews/*:refs/codestudy/reviews/*"
```

To fetch them automatically with every `git fetch`, add the refspec to the remote once:

```bash
git config --add remote.origin.fetch "+refs/codestudy/reviews/*:refs/codestudy/reviews/*"
```

The sidebar picks up fetched reviews by itself.

> Fetching replaces your local copy of a review with the remote one. If two people changed the same review without
> pushing in between, the last fetch wins. Merging reviews isn't supported yet.

To look at a review's raw data:

```bash
git for-each-ref refs/codestudy
git show refs/codestudy/reviews/<id>:review.json
git log refs/codestudy/reviews/<id>          # the review's own history
```

## 15. Using CodeStudy from your own Claude chat (MCP)

The buttons are the easy way. You can also give any Claude Code session (or Claude Desktop) the CodeStudy tools, and
talk to Claude about your reviews in your own chat.

Build first (`npm run build`), then, from inside the repository you want to review:

```bash
claude mcp add codestudy -- node /path/to/codestudy/packages/mcp/dist/cli.js --repo .
```

Or add it to a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "codestudy": {
      "command": "node",
      "args": ["/path/to/codestudy/packages/mcp/dist/cli.js", "--repo", "/path/to/your/repo"]
    }
  }
}
```

Then ask things like "list the CodeStudy reviews", "review CodeStudy review cr-1a2b3c4d", or use the
`review-changes` prompt. Comments Claude leaves this way show up in VS Code like any others.

**The tools:**

| Tool | What it does |
|---|---|
| `list_reviews` | The reviews in the repository: id, title, state, size. Leaves out the trash unless asked (`includeTrash`) |
| `get_review` | One review: target, base, commits, files, comment threads |
| `get_diff` | Unified diff of one file in a review (or between two revisions) |
| `get_file` | A file's full content at any revision |
| `get_blame` | Blame for a line range at a revision, with the reviews that covered each commit |
| `get_commit` | A commit's message, changed files and patch, plus the summaries and threads of reviews that covered it |
| `add_comment` | Add a comment on a line range; it's stored as an AI suggestion |
| `set_review_summary` | Set a review's markdown summary |

### Licence

CodeStudy is free for everyone, for personal and commercial use, under the MIT License (`LICENSE` in the
repository). There's nothing to buy, no licence key, and nothing locked.

## 16. Settings

Open **Settings** and search for `CodeStudy`.

| Setting | Default | What it does |
|---|---|---|
| `codestudy.ui.accentColor` | Purple | The accent colour of the answer panel, the Playground and the Plotter: Purple, Blue, Green, Orange, Pink, Teal, or Follow my colour theme. Applies at once |
| `codestudy.ai.responseLength` | Brief | How long AI answers are: Brief (a few sentences), Short, Normal or Detailed. Also the **Length** slider in the answer panel |
| `codestudy.ai.provider` | Claude Code | Which AI runs the AI commands: **Claude Code** or **LM Studio** (a local model). The menus follow it: with Claude Code they say "Review with Claude", "Explain with Claude"…; with LM Studio, "Review with AI", "Explain with AI"… |
| `codestudy.lmStudio.url` | `http://localhost:1234/v1` | LM Studio's server address |
| `codestudy.lmStudio.model` | *(empty)* | The LM Studio model to use; empty uses the first one loaded |
| `codestudy.claudePath` | `claude` | The Claude Code program to run. Use a full path if `claude` isn't on your PATH |
| `codestudy.claudeModel` | *(empty)* | The model for CodeStudy's Claude runs, passed as `--model`. Empty uses your Claude Code default. Set a faster model for quick explanations or a stronger one for reviews |

## 17. Every command and where to find it

| Command | Sidebar | Editor right-click | Title bars | Comment UI |
|---|---|---|---|---|
| New Review… | ＋ title | | | |
| Create Review from Commit / Branch Range / File History | welcome buttons | | | |
| Review with Claude | ✨ title, ✨ review row, right-click | in review diffs | | |
| Review This File with Claude | ✨ file row, right-click | in review diffs | ✨ review diff | |
| Ask Claude about This Review | review right-click | | | |
| Explain with Claude | | ✓ | ✨ editor | |
| Explain This Method / Class / Line with Claude | | ✓ | | |
| Examples & Playground with Claude, Plot with Claude | | ✓ | | |
| Mark as Reviewed / Not Reviewed | ✅ file row, right-click | | | |
| Why Is This Line Like This? | | ✓ | | |
| Blame This Line | | ✓ | | |
| Compare Revisions… | file row, right-click | | | |
| Refresh | ⟳ title | | | |
| Track / Stop Tracking, Move to Trash | 📌 🗑 review row, right-click | | | |
| Restore from Trash, Delete Permanently | ↺ ✕ review row in Trash, right-click | | | |
| Empty Trash | Trash group | | | |
| Add Comment, Reply | | | | ✓ |
| Change Type, Resolve, Reopen | | | | thread header |
| Accept / Dismiss Suggestion | | | | on Claude's comments |

All of them are also in the command palette under **CodeStudy:**, except the comment actions, which need a thread.

VS Code doesn't draw command icons in right-click menus, so CodeStudy's commands carry an emoji in their names
instead (💡 Explain, 🧪 Examples & Playground, 📈 Plot, 👤 Blame, 🗑 Move to Trash…). The same names show in the command palette.

## 18. What Claude can and can't do

CodeStudy runs Claude Code with a fixed, limited set of tools:

| Allowed | Not allowed |
|---|---|
| The CodeStudy tools (reviews, diffs, files at any revision, blame, commits, add comment, set summary) | Running commands (Bash) |
| Read, Grep and Glob on your working tree | Editing or writing files |
| | Web fetch and web search |

So Claude can read your repository and its history, and write review comments (as suggestions) and summaries. It
can't change your code, run anything, or go online. Each run is a fresh session with no memory of earlier ones, and
it isn't saved in your Claude Code history.

Your code is sent to Anthropic by Claude Code, under your own Claude account, the same as when you use Claude Code
directly. CodeStudy itself has no server and sends nothing anywhere.

Claude is told to get facts from the tools, never to invent call sites or history, and to say when it couldn't
verify something. Still, treat its answers like a colleague's: usually right, worth checking when it matters.

## 19. Troubleshooting

**I don't see the CodeStudy icon.** Check the extension is installed (`code --list-extensions | findstr codestudy`
on Windows, `grep` elsewhere), reload the window, and make sure the folder you opened is inside a git repository.

**I don't see the Claude buttons.** The ✨ buttons on rows only show when you hover the row. The sidebar title
always has ✨ Review with Claude, and the editor right-click menu always has the Explain commands.

**"Claude Code not found".** CodeStudy couldn't start `claude`. Install it (section 2), or set
**CodeStudy: Claude Path** to the full path of the program. After installing, restart VS Code completely.

**"Claude Code is not signed in".** Run `claude` in a terminal, type `/login` and sign in. Check with
`claude auth status`.

**"CodeStudy tools did not start".** The bundled review server didn't start. Reinstall the extension. The panel's
steps show the error from Claude Code.

**Claude's comments don't show.** They only appear in a review's diff documents (opened from the sidebar), not in
your normal files. A review row with a purple ✨ has suggestions waiting. Open one of its files.

**Explain picked the wrong code.** Select exactly the code you want and use **Explain with Claude**. In languages
without a language extension, method detection uses braces and can be fooled by unusual formatting or by braces in
block comments.

**A Claude run takes long.** Reviews of many files and the "Where it's used" section in large codebases take the
longest. Use **Stop**, or review one file at a time. A faster `codestudy.claudeModel` helps for explanations.

**A diagram doesn't draw.** The Mermaid code Claude wrote has an error. The section still shows the diagram source;
ask again with the 🧩 button (it comes back after a failure) or ask for it in your own chat.

## 20. Limitations

- Comments stay on the line numbers of the revision they were written on; they don't follow the code into newer
  revisions yet.
- Review states (draft, open, closed) and "read" marks are stored but have no buttons yet.
- Fetching a review replaces your local copy (no merging of reviews changed in two places).
- For renamed files, only the base side of a diff uses the old path.
- Explanations aren't cached: asking again runs Claude again.
- Example traces are written by Claude from reading the code, not recorded from a real run.
