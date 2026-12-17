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
- [10. Ask Claude about a review](#10-ask-claude-about-a-review)
- [11. The notebook](#11-the-notebook)
- [12. Sharing reviews with your team](#12-sharing-reviews-with-your-team)
- [13. Using CodeStudy from your own Claude chat (MCP)](#13-using-codestudy-from-your-own-claude-chat-mcp)
- [14. Settings](#14-settings)
- [15. Every command and where to find it](#15-every-command-and-where-to-find-it)
- [16. What Claude can and can't do](#16-what-claude-can-and-cant-do)
- [17. Troubleshooting](#17-troubleshooting)
- [18. Limitations](#18-limitations)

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

Reviews, comments and diffs work without Claude. The Claude buttons need **Claude Code**, Anthropic's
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
| ＋ New Review… | Choose Branch, Commit, File history or Uncommitted changes |
| ⟳ Refresh | Reload the list (it also refreshes by itself when reviews change) |
| View as List / View as Tree | Show a review's files in their folders (the default) or as one list of paths |

**Review rows** show the title, then the id, state, number of commits and how many AI suggestions are waiting. The
icon tells you where the review stands:

| Icon | Meaning |
|---|---|
| teal ✨ | Claude's suggestions are waiting for you to accept or dismiss |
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

**Files in folders.** A review's files show in their folders, like the Explorer; a chain of folders with nothing else
in them shows as one row (`src/core`). Mark as Reviewed and Reset Change Reviews on a folder act on every file in it.
To see full paths in one list instead, use **View as List** in the title bar (setting `codestudy.files.viewAs`).

### Tracking and the trash

Hover a review row for two more buttons, also in its right-click menu:

| Button | Does |
|---|---|
| 📌 Track / Stop Tracking | Pins the review into a **Tracking** group at the top of the list |
| 🗄 Archive | Moves it into a collapsed **Archive** group, out of the way but kept (Move Out of Archive brings it back) |
| 🗑 Move to Trash | Moves it into a collapsed **Trash** group at the bottom |

Right-click a review for **✏️ Rename…** too.

The sidebar works like a mailbox: five folders, always shown, each with its count: **📌 Tracking**, **📋 Reviews**,
**📚 Study sessions**, **🗄 Archive** and **🗑 Trash**. Study sessions can be archived too (right-click → **Archive**).

**Study sessions:** every finished AI answer is saved automatically as a Markdown file and kept until you delete it
from the Trash. Questions about a review aren't study sessions: they're kept in the review itself (see
[Ask Claude about a review](#10-ask-claude-about-a-review)); answers about code (Explain, Examples &
Playground, Plot) are listed under **📚 Study sessions**. If a review is deleted, its answers move to Study
sessions. Click one to reopen the notebook with every cell, its diagrams, formulas, live Playgrounds and Plotters
and token usage, without running the AI again, and keep asking. Right-click: **Rename**,
**Move to Trash**; in the Trash, **Restore** or **Delete Permanently**. The setting **CodeStudy › Study sessions ›
Location** decides where the files live: `.codestudy/sessions/` in the repository (commit them, or add the folder to
`.gitignore`), or private VS Code storage.

- **Tracking is personal.** It's stored per git user name (`git config user.name`), so pinning a review doesn't
  change anyone else's list.
- **The archive is personal**, like tracking: archiving a review moves it only in your list.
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

Use ＋ in the sidebar title, or the command palette (`Ctrl+Shift+P`, type `CodeStudy`).

**Branch.** Choose the base branch (for example `main`), then the branch with the changes. The review covers every
commit on the second branch that isn't on the first, compared against their merge base.

**Commit.** Choose a commit from the recent history. The review covers that one commit.

**Uncommitted changes.** Reviews what you haven't committed yet: staged, unstaged and new (untracked) files, as they
are at that moment (files in `.gitignore` are left out). CodeStudy records them as a snapshot commit on top of HEAD
without touching your branch, your staged changes or your files, so you can keep editing. The snapshot is kept with the review, and Sync shares it with the review.

**Updating it.** Kept working since? Click **⟳ Update** on the review's row (or right-click it). The changes as they are
now become the review's next **revision**, and a **Revisions** section appears at the top of the review. Click a row in
it to choose what the files below show:

- **All changes** (the default): everything, from before the first revision to the last one.
- **Revision 1**: the original changes, as when you created the review.
- **Revision 2**, 3…: only what changed since the revision before.

Mark changes as reviewed in **All changes**. After an update, changes that are still the same stay marked; a file that
changed again goes back to the files to review, with only its new changes open. Comments move along with their lines.
Commits you made in between (or pulled) are part of the new revision too.

With submodules, **Uncommitted changes** first offers **Everything**: one review with the uncommitted changes of the
repository and all its checked-out submodules (nested ones too), each submodule's files under its folder
(`engine/src/renderer.cpp`). Diffs, change marks, comments, Claude and edit suggestions work across all of them;
approving an edit to `engine/…` changes the file inside the `engine` submodule. Only the changed files of a
submodule are copied into the review (its other files aren't part of the snapshot), and changes to which commit a
submodule points at aren't shown. You can also pick one repository to review only its changes.

**File history.** Open the file first, then run **Create Review from File History**. The review covers every commit
that touched the file, following renames.

The new review appears in the sidebar, titled automatically (for example `feature/drift → main`).

**Submodules.** If the repository has submodules (checked out, nested ones included), **Commit** and **Branch** first
ask which repository: the workspace repository or a submodule. **File history** uses the repository the open file
belongs to. A submodule's reviews are stored in that submodule's git, so the sidebar shows one repository at a time:
its name appears in the sidebar header, and the submodule button in the title bar (**Switch Repository…**) changes it.
Creating a review in a submodule switches to it. While a submodule is shown, diffs, comments, Review with Claude and
Ask work inside it; study sessions stay in the workspace repository's `.codestudy/sessions`.

> Reviews of very large branches (hundreds of files) work, but they're hard to read and too big for Claude to review
> in one go. Prefer smaller branches, or review the files that matter one by one (see
> [Review with Claude](#8-review-with-claude)).

## 6. Reading a review: diffs

Click a file in the sidebar. A side-by-side diff opens: the base on the left, the review's last commit on the right.
The tab title shows both short commit ids.

These diff documents are read-only snapshots of the files at those commits, served straight from git. They don't
change when you edit your working tree.

### Reviewing change by change

Each change in a file's diff (a run of removed and added lines) can be marked as reviewed on its own:

- **Hover** a change and click **✓ Mark change as reviewed** (or **Mark all changes in this file**).
- **Select** lines of one or more changes (several selections work too), then right-click → **✅ Mark Selected Changes
  as Reviewed**, the ✓ button in the diff's title bar, or `Alt+R`.

A reviewed change stops being highlighted: it no longer shows as a difference. Its lines keep a green ✓ in the gutter;
hover them for **Mark as not reviewed**, or select them and use **↩ Mark Selected Changes as Not Reviewed**
(`Alt+Shift+R`). The file row shows how many changes you've reviewed (`✓ 2 changes`), and once every change of a file
is reviewed the file moves to **✓ Reviewed**. To start a file over, right-click it (or a folder, or several files) in
the sidebar → **↺ Reset Change Reviews**: its change marks and its reviewed mark are cleared. Like file marks, change
marks are personal.

**Several reviewers.** Everyone who works on the repository can review: each person's file marks, change marks and
approvals are stored under their git user name, side by side. A change only teammates have reviewed shows a grey ✓
in the gutter; hover any change to see **who reviewed it**. File rows show who marked the file as reviewed
(`👥 ann, bob`), and a review's tooltip lists each reviewer's progress. Share reviews as described in
[Sharing reviews with your team](#12-sharing-reviews-with-your-team).

Change marks apply to a file's main diff (base → last commit), not to Compare Revisions….

### Suggesting edits

In a review of **uncommitted changes**, the right side of a diff can be edited. Change the code there and save
(`Ctrl+S`): everything you changed in that file becomes one **✏️ Edit suggestion**, a comment on those lines showing
the edit as a diff, and the right side goes back to the snapshot. Your working-tree files aren't touched yet.

**Claude can suggest edits too.** In any review's chat (Ask about the review, Continue in Chat on a comment, Review
with Claude), pick the **✏️ Change** tag and say what to change: "rename it to maxSpeed", "add a null check here". Claude
adds it to the review as an edit suggestion, like yours, with a line on why, and the cell shows its diff. (Asking in a
Chat cell works too; Change makes sure the answer is a suggestion.) It changes no file: you approve and apply it the same way. Claude can
suggest edits in any review, not only uncommitted ones; applying needs the lines to still be in your working tree.

Edit suggestions are approved per person: **👍 Approve** adds your approval (click again to withdraw it), and the
suggestion's label lists everyone who approved. Approving doesn't change any file. **📝 Apply to My Files** writes the
edit into the file in *your* working tree (also if it's open with unsaved changes), marks it applied by you and
resolves the thread; usually the person whose uncommitted changes these are applies it once enough people approved.
**Dismiss** drops a suggestion. If the lines the edit replaces have changed in your working tree since, CodeStudy says
so and changes nothing. The review row shows how many edits haven't been applied yet.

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

Comment avatars show who wrote what: a teal sparkle for Claude, a blue person for humans. Claude's comments are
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
2. Reads surrounding code and history where it helps (`get_file`, `get_commit`, and Read/Grep on your
   working tree).
3. Leaves comments only for real issues: bugs as 🐞 Defect, risky or unclear code as ❓ Question or 📝 Note. No style
   nitpicks.
4. Writes the summary (`set_review_summary`) with three parts: **What changed**, **Risks**, **Where to look
   first**.

The notebook shows each step while it works, then the summary as its first cell. Ask about the findings in the cells
below it; Claude can also ask you back. The comments appear in the review's diffs as
✨ AI suggestions for you to accept or dismiss; the review row turns teal until you have.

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

**The answer is a notebook.** The code is pinned to it, and the first cell is a short 💬 Chat answer: one line, then
a few points linked to the code. You carry on by asking the next cell, of whichever type you want (see
[The notebook](#11-the-notebook)): Math, Pseudocode, Diagram, Where used, Playground or Plot. Each cell is a separate
Claude run, so you only wait for (and spend on) what you ask for.

Very large classes (over about 12,000 characters) aren't pasted into the prompt; Claude is told the line range and
reads it itself.

### Examples & Playground: step through worked examples

Ask a **🧪 Playground** cell in a notebook, or run **Examples & Playground with Claude** from the command palette.

CodeStudy runs **your own code**, in a simulator that follows its language's rules, and records each step. Claude only
writes the few lines around it: how to call the code, worked examples, and what the functions it calls return. It appears in the notebook as a cell of its
own, live:

- **Examples** as cards: typical, edge and failure cases, each with what it shows and the result it gave. Click one
  to load it (the first is loaded for you).
- **Inputs:** sliders for numbers, checkboxes for true/false, dropdowns for choices, with realistic ranges from the
  code. Change any of them; the outputs and the steps update at once.
- **Outputs** of the current run.
- **Step through, in your editor:** stepping happens in your real source file, like a debugger. The current line is
  highlighted with an arrow in the gutter, and each line that has run shows the values it set (`d = 4000`) faintly
  after it. The file opens beside the answer if it isn't open. If lines were
  added or removed above the code since, stepping still finds it. If the code itself changed, the steps show only in
  the notebook: run the Playground again to step through it as it is now. There are three buttons, and a slider:

  | Button | Key | What it does |
  |---|---|---|
  | **Back** | ← | one step back |
  | **Step** | F10 or → | the next line |
  | **Stop** | Esc | stops stepping and clears the editor |

  The keys work while the pointer or focus is in the Playground (VS Code may keep F10 for its own debugger).
  As in a debugger, the highlighted line is the one about to run. The Playground shows what it **works out to**
  (`arr[0] > key → 5 > 2 → true`), the **variables** at that point (those that just changed highlighted), and a
  **warning** where the language does something easy to miss: an integer division that drops the remainder, an overflow,
  a variable read before it's set, a method that isn't `virtual`.
- **What the calls return.** Only the code you picked is stepped through. The repository functions it calls aren't
  entered or run: each returns the value Claude suggested for these examples, and the list shows which. Operators,
  constructors, simple getters and the standard library do run.
- **What the simulation simplifies**, and **the setup around your code**: the lines Claude wrote, so you can check them.

**What runs is your source text.** Types, functions, constants and macros it uses are found in your repository by name
and loaded, so `vec3` is your `vec3`. If the setup doesn't run, Claude gets the exact error once and corrects it. Things
that can't run here (engine calls, files, the screen) get a small stand-in, listed under "What the simulation
simplifies".

**Each language keeps its rules:** C and C++ (references, pointers, templates, virtual calls, integer sizes, 32-bit
floats, macros), C#, Java, JavaScript and TypeScript, and shader code run as they are. Python, Go, Rust, Kotlin, Swift, Lua
and GDScript are first translated line by line by Claude, and then run with their own rules (Python's floor division,
Go's copied structs); the steps still point at your lines.

**It's not a compiler.** The simulator covers the language and the common part of the standard library, not threads,
files or inline assembly. When it meets something it doesn't know, it says so instead of guessing. Undefined behaviour
(reading past an array, a null pointer) stops the run and is named. Only the first 1,500 steps are kept.

**It's safe.** Nothing is compiled or started on your computer. A run that takes longer than a second (an endless loop)
is stopped and the panel says so.

If the code can't be run like this (nothing an input would change), Claude says why instead.
Playgrounds saved before 0.3 ran a JavaScript copy by Claude; they still open and work as they did.
A saved study session keeps the Playground: reopen it and it works again, without asking Claude. An export lists the
examples instead.

### Plot: see what the code computes

Right-click inside a method → **📈 Plot with Claude**, or ask a **📈 Plot** cell in a notebook.

Claude looks at the code and **suggests 2 to 4 plots worth seeing**, each with a one-line reason ("shows the peak and
the slide-off after it"). The Plotter appears in the notebook as a cell of its own:

- **Suggested plots** on the left. Nothing is drawn until you pick one; click one to draw it.
- **The chart:** one or more outputs against a number input over its range. A suggestion can draw **one curve per
  option** of a setting (per surface, with and without boost).
- **Other inputs** as sliders below the chart; move one and the curves redraw.
- **Hover** the chart for a crosshair with each curve's value at that point.
- **📌 Keep curve** freezes the current curves (dashed) so you can compare after moving a slider; **Clear kept**
  removes them.

The curves come from your own code, run by the same simulator as the Playground, with the same limits.

### They stay live while you keep exploring

The Playground and the Plotter are cells like Math or Diagram, and they stay live: ask more questions below them
(even while one is still being answered) and they keep their example, inputs, step and kept curves, with every
control working. Fold a cell to make room; a folded Playground keeps its state.

To get another one, ask a new Playground or Plot cell with your request, e.g. "with negative numbers" or "plot it
against the load": Claude builds it around that.

Study sessions saved before the Playground and the Plotter were live show them as text only. Ask a new Playground or
Plot cell to get a live one.

### Ask anything

**💬 Ask Claude…** (right-click menu, the CodeStudy side bar's title bar, or Ctrl+Shift+P → **CodeStudy: Ask
Claude…**) starts a notebook from a question of your own about the repository. Claude looks things up in the
repository and answers in a 💬 Chat cell, with links to the code.

Select some code first and every next cell works on that code. With nothing selected, Claude names the method or
class its answer is about, and that's pinned to the notebook for the next cells. With a local model the command is
**💬 Ask AI…**.

## 10. Ask Claude about a review

Questions about a review are kept **in the review**, as comments, so everyone who syncs the review sees them.

**About the review as a whole.** Right-click a review row → **Ask Claude about This Review**, then type any question
("Which of these changes could break save games?", "Summarise what commit 3 did"). Claude answers in a notebook
while it works; the question and answer are saved as a **conversation** in the review's **💬 Conversations** folder
(Review with Claude and Review This File keep their summaries there too). Click a conversation to open it as a
notebook again, without running Claude, and type into its input box to continue it: your questions and the answers are
added to the same conversation. Hover it for **✨ Ask a Follow-up** (opens it and asks) and **💬 Reply** (a reply of your
own, for teammates). Replies added elsewhere show up in the open notebook.

**Reviewing the same thing twice.** Review This File (or Review with Claude) on something Claude reviewed before opens
that saved conversation instead of starting over. Choose **Review Again** in the message to have Claude read the diff
afresh, in the same conversation.

**About specific lines.** In a review diff, select the lines (or put the cursor on one), right-click → **💬 Ask about
These Lines**. The question becomes a ❓ comment thread on those lines with Claude's answer as a reply, visible to
everyone in the diff. Reply in the thread like any comment.

**Continue in Chat.** Every thread Claude wrote in, and every ❓ question, has a 💬 button in its header. It opens the thread
as a notebook again, without running Claude, pinned to the method the lines are in. All the cell types work there: Chat,
Math, Pseudocode, Diagram, Where used, Playground and Plot. What you ask and the answers are added to the thread. A live
Playground or Plot stays in the notebook; the thread keeps it in writing. Other threads have ✨ **Ask a Follow-up** instead.

Answers saved before this version stay listed in the review's **Questions & AI reviews** folder.

## 11. The notebook

Every Claude command opens a notebook beside your code, with a sparkle on its tab. Like Mathematica's, it's a list
of cells: **In [n]** a question and its type, **Out [n]** the answer.

**Asking.** The box at the bottom asks the next cell:

- **Cell types:** click one above the box. Or start the question with `/` and the type: `/math How is the angle
  held?`, `/diagram`, `/pseudo`, `/used`, `/playground`, `/plot`.

  | Type | Answers with |
  |---|---|
  | 💬 Chat | A one-line answer, then a few points, each linked to its line of code |
  | 🧮 Math | The formulas in LaTeX, each with a table of its symbols and the variables they are in the code. If there's no real math, it says so and gives the steps and complexity |
  | 📝 Pseudocode | The logic as plain pseudocode (IF / FOR EACH / RETURN), keeping the code's own names, with notes on what it simplifies |
  | 🧩 Diagram | A Mermaid diagram of how the classes involved interact: a class diagram of their relations, or a sequence diagram of who calls whom. Not a flowchart of the algorithm |
  | 📍 Where used | The call sites found with a search, each linked, with why it's called there |
  | 🧪 Playground | Worked examples to load, tweak and step through ([above](#examples--playground-step-through-worked-examples)) |
  | 📈 Plot | Suggested plots of what the code computes ([above](#plot-see-what-the-code-computes)) |

- **Proposals:** under the types are questions worth asking next, for the picked type. Every answer refreshes them.
  Click one to run it, or Alt+click to put it in the box to edit first.
- **Enter** runs the question; **Shift+Enter** starts a new line. One cell runs at a time.
- **A notebook is one conversation with Claude.** The first cell starts it; every next cell continues it, so Claude
  remembers your earlier questions and its own answers ("and why two?" works). A follow-up sends your question word
  for word, first, then a short note on the kind of answer the cell type wants. A reopened notebook starts a new
  conversation, told what the earlier cells asked and answered. (These conversations appear in Claude Code's own
  history, e.g. `claude --resume`.) With LM Studio, every cell gets that summary instead.
- **Sent to Claude** (folded, under each answer): exactly what CodeStudy sent for that cell, and whether it continued
  the conversation. Open it when an answer misses your point, to see if the question got lost on the way.

**Answers** are made of typed blocks that CodeStudy draws: a one-line answer, points (each with why and a code
link), steps, formulas with a symbol table, diagrams, code, review findings by severity, tables and folded details.
If the AI's answer isn't in that form, it's kept as text, so nothing is lost.

- **Code links** are chips (`sorting.ts:16`): click one to open the file at that line. CodeStudy resolves a file name
  or part of a path to the real file; if several files match, you pick one. Links to files that don't exist are left
  out.
- **Claude can ask back.** When a question is ambiguous, the answer is a question with reply buttons. Click one: it
  runs as the next Chat cell.
- **Fold** (▾) or **delete** (✕) a cell from the top-right of its In line.

**Header and tools:**

- **While working:** a spinner, the current status and a **Stop** button. The running cell lists what Claude is
  doing ("Reading diff of car.cpp", "Commenting on car.cpp:42", "Searching for …"). Closing the notebook also stops
  it.
- **Pinned code:** "📌 About" under the header shows the code the notebook is about, as a link.
- **Length** slider: Brief, Short, Normal or Detailed. It sets how long the *next* answers are, and it's the same as
  the **Response Length** setting. Brief is the default; shorter answers are also cheaper.
- **Σ Tokens:** how many tokens this notebook's runs used, and what that would cost at API prices. Click it for one
  row per cell: input tokens, how much of the input came from the prompt cache, output tokens and cost. Each
  round trip sends about 6,000 input tokens plus the code and what was read before, partly from the cache; a Playground
  or Plot that starts a notebook takes one of about 3,000.
  On a Claude subscription the cost isn't billed; it counts toward your plan's limits.
- **Close-up view:** click any diagram or display formula to open it full screen. Zoom with the mouse wheel or
  **+** / **−**, drag to pan, **Fit** (or `0`) to reset, **✕** (or `Esc`) to close.
- **Block toolbars:** hover a block for its buttons:
  - **Diagram:** ⤢ close-up · ⬇ save as SVG · ⧉ copy the Mermaid source
  - **Formula:** ⤢ close-up · ⧉ copy the LaTeX
  - **Code** (pseudocode, examples): ⧉ copy
- **Colours:** the accent colour (buttons, badges, sliders) is set by **CodeStudy › UI › Accent Colour**.
- **Export…** (in the header, once there's an answer): saves the notebook (every cell, diagrams, formulas and token
  usage) as:
  - **Markdown (.md):** diagrams stay as Mermaid and formulas as LaTeX, so it renders on GitHub and in most editors.
  - **Web page (.html):** diagrams already drawn; opens in any browser (it loads the math font from the web).
  - **Diagrams (.svg):** each diagram as its own file, for docs and slides.

  You choose the folder; it starts in `docs/codestudy/` when that exists, else the repository root.

Each command opens its own notebook, so you can keep several open side by side.

## 12. Sharing reviews with your team

Reviews are git refs in the repository (`refs/codestudy/reviews/*`), next to branches but not on any branch: pushing
or merging a branch doesn't move its reviews. Everyone who can push to the repository can take part.

**⇅ Sync Reviews with Team** (title bar) fetches everyone's reviews, merges them with yours and pushes the result.
**Fetch Reviews from Team** (title bar `…` menu) only fetches and merges. Merging keeps everyone's work: each person's
reviewed files and changes, tracking, archive and approvals merge item by item (a mark someone removed stays
removed), comments, replies and conversations are joined, and for single values (title, state, a thread's resolved
state) the side that changed them wins, or the more recent one if both did. If someone pushed in between, Sync says
so: sync again. It uses `origin` (setting **CodeStudy › Sharing › Remote** to pick another). The commits a review is
about must be pushed too (push the branch), or teammates can't open its diffs.

The same with git directly (fetching this way replaces your copies instead of merging):

```bash
git push origin "refs/codestudy/reviews/*:refs/codestudy/reviews/*"
git fetch origin "+refs/codestudy/reviews/*:refs/codestudy/reviews/*"
```

To fetch them automatically with every `git fetch`, add the refspec to the remote once:

```bash
git config --add remote.origin.fetch "+refs/codestudy/reviews/*:refs/codestudy/reviews/*"
```

The sidebar picks up fetched reviews by itself.

> Deleting a review permanently removes only your copy; Sync brings it back while the remote still has it.

To look at a review's raw data:

```bash
git for-each-ref refs/codestudy
git show refs/codestudy/reviews/<id>:review.json
git log refs/codestudy/reviews/<id>          # the review's own history
```

## 13. Using CodeStudy from your own Claude chat (MCP)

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
| `get_commit` | A commit's message, changed files and patch, plus the summaries and threads of reviews that covered it |
| `add_comment` | Add a comment on a line range; it's stored as an AI suggestion |
| `set_review_summary` | Set a review's markdown summary |

### Licence

CodeStudy is free for everyone, for personal and commercial use, under the MIT License (`LICENSE` in the
repository). There's nothing to buy, no licence key, and nothing locked.

## 14. Settings

Open **Settings** and search for `CodeStudy`.

| Setting | Default | What it does |
|---|---|---|
| `codestudy.ui.accentColor` | Teal | The accent colour of the notebook, the Playground and the Plotter: Teal, Purple, Blue, Green, Orange, Pink, or Follow my colour theme. Applies at once |
| `codestudy.ai.responseLength` | Brief | How long AI answers are: Brief (a few sentences), Short, Normal or Detailed. Also the **Length** slider in the notebook |
| `codestudy.ai.provider` | Claude Code | Which AI runs the AI commands: **Claude Code** or **LM Studio** (a local model). The menus follow it: with Claude Code they say "Review with Claude", "Explain with Claude"…; with LM Studio, "Review with AI", "Explain with AI"… |
| `codestudy.lmStudio.url` | `http://localhost:1234/v1` | LM Studio's server address |
| `codestudy.lmStudio.model` | *(empty)* | The LM Studio model to use; empty uses the first one loaded |
| `codestudy.claudePath` | `claude` | The Claude Code program to run. Use a full path if `claude` isn't on your PATH |
| `codestudy.claudeModel` | *(empty)* | The model for CodeStudy's Claude runs, passed as `--model`. Empty uses your Claude Code default. Set a faster model for quick explanations or a stronger one for reviews |

## 15. Every command and where to find it

| Command | Sidebar | Editor right-click | Title bars | Comment UI |
|---|---|---|---|---|
| New Review… | ＋ title | | | |
| Create Review from Commit / Branch Range / Uncommitted Changes / File History | ＋ title (New Review…) | | | |
| Review with Claude | ✨ review row, right-click | in review diffs | | |
| Review This File with Claude | ✨ file row, right-click | in review diffs | ✨ review diff | |
| Ask Claude about This Review | review right-click | | | |
| Explain with Claude | | | ✨ editor | |
| Explain This Method / Class / Line with Claude | | ✓ | | |
| Examples & Playground with Claude, Plot with Claude | 🧪 📈 cells in a notebook | | | |
| Update (a review of uncommitted changes) | ⟳ review row, Revisions row, right-click | | | |
| Mark as Reviewed / Not Reviewed | ✅ file row, right-click | | | |
| Compare Revisions… | file row, right-click | | | |
| Mark Selected Changes as Reviewed / Not Reviewed | | in review diffs | ✓ review diff | |
| Reset Change Reviews | file / folder row, right-click | | | |
| Approve / Withdraw My Approval, Apply to My Files | | | | on edit suggestions |
| Refresh | ⟳ title | | | |
| Sync Reviews with Team / Fetch Reviews from Team | ⇅ title, title `…` menu | | | |
| Rename…, Archive / Move Out of Archive | review row right-click; 🗄 on review and session rows | | | |
| Ask about These Lines | | in review diffs | | |
| Ask a Follow-up, Reply | conversation rows | | | ✨ thread header |
| Continue in Chat | | | | 💬 thread header, where Claude wrote or it's a question |
| Switch Repository (Submodules)… | submodule icon in title (only with submodules) | | | |
| Track / Stop Tracking, Move to Trash | 📌 🗑 review row, right-click | | | |
| Restore from Trash, Delete Permanently | ↺ ✕ review row in Trash, right-click | | | |
| Empty Trash | Trash group | | | |
| Add Comment, Reply | | | | ✓ |
| Change Type, Resolve, Reopen | | | | thread header |
| Accept / Dismiss Suggestion | | | | on Claude's comments and edit suggestions |

All of them are also in the command palette under **CodeStudy:**, except the comment actions, which need a thread.

VS Code doesn't draw command icons in right-click menus, so CodeStudy's commands carry an emoji in their names
instead (💡 Explain, 🧪 Examples & Playground, 📈 Plot, 🗑 Move to Trash…). The same names show in the command palette.

## 16. What Claude can and can't do

CodeStudy runs Claude Code with a fixed, limited set of tools:

| Allowed | Not allowed |
|---|---|
| The CodeStudy tools (reviews, diffs, files at any revision, commits, add comment, set summary) | Running commands (Bash) |
| Read, Grep and Glob on your working tree | Editing or writing files |
| | Web fetch and web search |

So Claude can read your repository and its history, and write review comments (as suggestions) and summaries. It
can't change your code, run anything, or go online. Each run is a fresh session with no memory of earlier ones, and
it isn't saved in your Claude Code history.

Your code is sent to Anthropic by Claude Code, under your own Claude account, the same as when you use Claude Code
directly. CodeStudy itself has no server and sends nothing anywhere.

Claude is told to get facts from the tools, never to invent call sites or history, and to say when it couldn't
verify something. Still, treat its answers like a colleague's: usually right, worth checking when it matters.

## 17. Troubleshooting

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
your normal files. A review row with a teal ✨ has suggestions waiting. Open one of its files.

**Explain picked the wrong code.** Select exactly the code you want and use **Explain with Claude**. In languages
without a language extension, method detection uses braces and can be fooled by unusual formatting or by braces in
block comments.

**A Claude run takes long.** Reviews of many files and Where used cells in large codebases take the
longest. Use **Stop**, or review one file at a time. A faster `codestudy.claudeModel` helps for explanations.

**A diagram doesn't draw.** The Mermaid code Claude wrote has an error. The cell still shows the diagram source; ask
another Diagram cell, or ask for it in your own chat.

## 18. Limitations

- Comments stay on the line numbers of the revision they were written on; they don't follow the code into newer
  revisions yet.
- Review states (draft, open, closed) and "read" marks are stored but have no buttons yet.
- For renamed files, only the base side of a diff uses the old path.
- Explanations aren't cached: asking again runs Claude again.
- Example traces are written by Claude from reading the code, not recorded from a real run.
- With submodules, the sidebar shows one repository's reviews at a time; review diffs left open from another
  repository go blank after switching (reopen them from the sidebar).
