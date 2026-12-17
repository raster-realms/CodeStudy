<!-- Made from the main README by store-readme.mjs for the Marketplace page. Edit that one instead. -->
<p align="center"><img src="https://raw.githubusercontent.com/raster-realms/CodeStudy/main/packages/vscode/media/logo.png" width="96" alt="CodeStudy logo"></p>

<h1 align="center">CodeStudy</h1>

<p align="center">Code review and code understanding for VS Code, with AI on top.</p>

<p align="center">
Review commits, branches and uncommitted changes. Study any method in a notebook of questions: chat, math, pseudocode, diagrams. Step through worked examples like a debugger. Plot what the code does
</p>

<p align="center">
<a href="https://marketplace.visualstudio.com/items?itemName=raster-realms.codestudy"><img src="https://img.shields.io/visual-studio-marketplace/v/raster-realms.codestudy?label=VS%20Code%20Marketplace&color=0d9488" alt="VS Code Marketplace version"></a>
<a href="https://github.com/raster-realms/CodeStudy/releases/latest"><img src="https://img.shields.io/github/v/release/raster-realms/CodeStudy?label=Download&color=0891b2" alt="Latest release"></a>
<a href="https://github.com/raster-realms/CodeStudy/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e" alt="MIT License"></a>
</p>

While the world races toward more vibe coding and hands-off automation, CodeStudy takes the other road: it helps
you grasp the code in front of you and review it the old-school way. Review it, study it in depth, and let AI be
your assistant again, rather than an autopilot.

It's a **thin layer over your own AI** (Claude Code, or a local model in LM Studio): CodeStudy asks the questions
well and shows the answers well; the AI does the thinking. See [Who does what](#who-does-what).

---

## Contents

- [Who does what](#who-does-what)
- [Explain with Claude](#explain-with-claude)
- [The notebook](#the-notebook)
- [🧪 Examples \& Playground](#-examples--playground)
- [How the simulator works](#how-the-simulator-works)
- [📈 Plot](#-plot)
- [💬 Ask anything](#-ask-anything)
- [Code reviews](#code-reviews)
- [Comments](#comments)
- [The sidebar](#the-sidebar)
- [Review with Claude](#review-with-claude)
- [Ask about a review](#ask-about-a-review)
- [More in the notebook](#more-in-the-notebook)
- [📚 Study sessions](#-study-sessions)
- [AI: Claude Code or a local model](#ai-claude-code-or-a-local-model)
- [Use it from your own Claude chat (MCP)](#use-it-from-your-own-claude-chat-mcp)
- [Sharing reviews with your team](#sharing-reviews-with-your-team)
- [Settings](#settings)
- [Privacy and safety](#privacy-and-safety)
- [Requirements and install](#requirements-and-install)
- [License](#license)

---

## Who does what

| Claude (or your local model)                                          | CodeStudy                                                                                          |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| reads your code, history and diffs, with read-only tools              | finds the method or class you mean, and writes a focused prompt for the kind of answer you picked  |
| writes the answer's content: text, formulas, diagram source, findings | asks for the answer as typed blocks, checks them, and keeps any answer that isn't in that form as text |
| writes review comments and summaries through CodeStudy's tools        | turns `file:line` references into links that open the right file, and drops ones that don't exist  |
| writes how to call a method and worked examples for Playgrounds       | renders everything (Markdown, KaTeX, Mermaid), and runs your own code in its simulator             |
|                                                                       | stores reviews in git refs and study sessions as Markdown files                                    |

CodeStudy has no server and no AI of its own. It runs your own Claude Code, or talks to LM Studio on your machine.

## Explain with Claude

Right-click in any file, or in a review diff.

<p align="center"><img src="https://raw.githubusercontent.com/raster-realms/CodeStudy/main/docs/media/explain.png" alt="A CodeStudy notebook about binarySearch: a Chat answer with points linked to the code, a Math cell with a formula and a symbol table, and the input box with cell types and proposed questions"></p>

| Command                                      | Explains                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| 💡 **Explain with Claude**                    | your selection; with no selection, the method around the cursor, else the class |
| 🔧 **Explain This Method** / 🏛 **This Class** | the whole method or class around the cursor                                     |
| 📏 **Explain This Line**                      | just one line                                                                   |

The code being explained is **found and highlighted** for you, using the language's symbols, or matching braces
where there's no language support (e.g. C++ inside a review diff). It's **pinned** to the notebook that opens: every
question you ask next is about that code.

The first answer is a short **💬 Chat** cell: the gist in one line, then a few points, each linked to its line of
code. From there you ask for what you want to see, as the next cell.

## The notebook

Every AI answer opens as a notebook beside your code, like Mathematica's: **In [1]** your question, **Out [1]** the
answer, then the next question below it.

| Cell type         | Answers with                                                                     |
| ----------------- | -------------------------------------------------------------------------------- |
| 💬 **Chat**        | a one-line answer and a few points, each linked to the code                      |
| 🧮 **Math**        | the formulas in LaTeX, with a table mapping every symbol to the code's variable  |
| 📝 **Pseudocode**  | the logic in plain IF / FOR EACH / RETURN steps, keeping the code's own names    |
| 🧩 **Diagram**     | a Mermaid diagram of how the classes interact (not a flowchart of the algorithm) |
| 📍 **Where used**  | every call site as a link, with why it's called there                            |
| 🧪 **Playground**  | worked examples you can load, tweak and step through like a debugger (see below) |
| 📈 **Plot**        | suggested plots of what the code computes (see below)                            |
| ✏️ **Change**      | in a review's chat only: the change you ask for, as an edit suggestion with its diff |

- **Pick a type, then ask.** Click a type under the input box, or start your question with `/math`, `/diagram`…
  Enter runs it.
- **Proposals:** each answer suggests the next questions worth asking, per type ("How is the midpoint computed?" for
  Math, "Who calls binarySearch?" for Where used). Click one to run it; Alt+click to edit it first.
- **Claude can ask back.** When your question is ambiguous, the answer is a question with reply buttons; click one
  to answer.
- **One conversation per notebook:** Claude remembers your earlier questions and its own answers, so "and why two?"
  works. Each follow-up sends your question word for word, plus a short note on the kind of answer you picked.
- **See what was sent:** every cell has a folded **Sent to Claude** with exactly what went to Claude.
- **Fold or delete** any cell from its top-right corner.

## 🧪 Examples & Playground

<p align="center"><img src="https://raw.githubusercontent.com/raster-realms/CodeStudy/main/docs/media/playground.png" alt="Examples and Playground for insertAt: worked examples, the inputs, the Back, Step and Stop buttons, and the current line with its values shown in the editor"></p>

Ask a 🧪 **Playground** cell in a notebook, or run **Examples & Playground with Claude** from the command palette.

- **Worked examples** as cards: typical, edge and failure cases, each with what it shows and the result it gave.
  Click one to load it.
- **Controls** for the method's inputs (sliders, checkboxes, dropdowns) with realistic ranges from the code. Set
  your own values any time; the outputs update instantly.
- **Step through it in your editor, like a debugger:** Step (F10), Back, or the step slider. Your real source file shows the
  **current line** highlighted with an arrow, and the **values** each executed line set (`d = 4000`) as faint text
  after it. The Playground shows what the line works out to and the variables (those that just changed highlighted).
  **Stop** clears the editor.
  If you've added lines above it since, it still finds the code. If the code itself changed, run the Playground again.
- **Your own code, not a copy:** CodeStudy's simulator runs the method's real source text, with the types, functions and
  macros it uses found in your repository. Claude writes only the few lines that call it, which you can read.
- **One method at a time:** only the code you picked is stepped through. The functions it calls return what Claude
  suggests for the examples, and the Playground lists those values. See [How the simulator works](#how-the-simulator-works).
- **True to your language:** C++ references, pointers, templates, integer sizes and 32-bit floats; C# structs; Java
  overflow; JavaScript numbers; shader vectors. It warns where the language does something easy to miss. Python, Go,
  Rust and others are translated line by line first, and keep their own rules.
- **Honest about itself:** it isn't a compiler. What it doesn't know it says, undefined behaviour stops the run and is
  named, and stand-ins for engine calls are listed.
- **Safe:** nothing is compiled or started on your computer, and a run that takes more than a second is stopped.
- **Lives in the notebook:** it's a cell, folds away like the others, and stays live while you ask more questions
  below it. A saved study session brings it back working, without asking the AI again. The same goes for the Plotter.
- **Ask for a particular one:** a Playground cell with your own request ("with negative numbers") builds a
  Playground around it.

## How the simulator works

The Playground doesn't compile your program or start it. CodeStudy has an **interpreter** of its own: it reads your
source text and carries it out one statement at a time, writing down what happened at each line.

Say you pick this method:

```cpp
float grip(float speed) {
  float h = height_at(speed);
  if (h > 10) return 0;
  return speed * 0.5f - h;
}
```

**1. Claude writes a short setup.** Not a copy of your method, only what's needed to call it:

```cpp
float run(float speed) { return grip(speed); }
// range: speed 0..300 step 5 km/h
// example: Typical | normal road | 120
// example: Edge | standing still | 0
// returns: height_at | speed / 20
```

`run`'s parameters become the sliders, and each `example` line becomes a card. A `returns` line says what a function your
code calls gives back.

**2. CodeStudy finds the rest of your code.** When the run meets a type, constant or macro it doesn't know (`vec3`,
`MAX_GRIP`), CodeStudy searches your repository for the definition, loads that file and tries again, until everything is there.
So `vec3` is your `vec3`, not a guess. This uses no AI.

**3. It runs, line by line, with your language's rules.** In C++, `7 / 2` is `3`, a `float` has 32 bits, references and
pointers point at real variables, and constructors and operators are yours. Other languages keep their own rules.

**4. Every line of the method you picked is recorded:** the variables before it, and what it works out to
(`6.0 > 10 → false`). Step and Back walk through that recording, so going back is as easy as going forward. Moving a
slider runs it all again, in an instant and without the AI.

**5. If the setup doesn't run,** Claude gets the exact error and corrects it once. If that fails too, you see why.

**Calls aren't entered.** `height_at(speed)` is one step, and gives what the `returns` line says. These values are
**Claude's suggestions, not results**: the Playground lists them, so you can judge them. If Claude leaves one out, your real
function runs instead, as one step. Operators, constructors, simple getters and the standard library always run.

| What you see | Where it comes from |
|---|---|
| The lines, conditions, sums and order of steps | Your source code, run by the simulator |
| Types, constants, macros, operators | Your repository |
| The example inputs and slider ranges | Suggested by Claude |
| What the called functions return | Suggested by Claude, and listed |

**Shaders** work the same way. The setup fills in the inputs and uniforms, and a texture is a colour or a small function
of the coordinates. Nothing is drawn: you step through one pixel or vertex. There are no neighbouring pixels, so `dFdx`,
`dFdy` and `fwidth` are 0.

**What it can't do:** threads, files, the GPU, assembly, and unusual corners of a language or its library. It tells you what it
didn't understand instead of making something up. Reading past an array or through a null pointer stops the run and is
named. A run stops after one second, and the first 1,500 steps are kept.

## 📈 Plot

<p align="center"><img src="https://raw.githubusercontent.com/raster-realms/CodeStudy/main/docs/media/plot.png" alt="Plot of a damped spring: suggested plots, position over time with a kept curve to compare with, and sliders for the other inputs"></p>

Ask a 📈 **Plot** cell in a notebook, or run **Plot with Claude** from the command palette. Claude **suggests what's worth
plotting**: "grip against slip angle, per surface", "force against load". Nothing is drawn until you pick a
suggestion:

- **Several curves**, including one per option of a setting (e.g. per surface, with and without boost).
- **Sliders** for the inputs the plot doesn't sweep.
- **Hover** for a crosshair with each curve's value.
- **📌 Keep curve** to compare before and after moving a slider.

The curves come from your own code, run by the same simulator as the Playground.

## 💬 Ask anything

Start a study session from your own question: **💬 Ask Claude…** in the right-click menu, the CodeStudy side bar's
title bar, or the command palette. Type anything about the repository ("How does a saved car get loaded back?").
Code you have selected goes with the question.

It opens a notebook whose first cell is a **💬 Chat** answer. Carry on with any cell type: they work on the code you
selected, or, with nothing selected, on the method or class the first answer was about (it's pinned for you). It's
saved under 📚 Study sessions.

## Code reviews

A review is a named set of changes to go through, stored in your own git repository.

<p align="center"><img src="https://raw.githubusercontent.com/raster-realms/CodeStudy/main/docs/media/review.png" alt="A review in CodeStudy: the side bar with reviews and study sessions, a side-by-side diff with a human question and an AI suggestion"></p>

| Review a…        | What it covers                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------- |
| **Commit**       | one commit against its parent                                                                 |
| **Branch**       | everything a branch changed since it split from another (e.g. `feature/drift` against `main`) |
| **File history** | every commit that ever touched one file, following renames                                    |
| **Uncommitted changes** | what you haven't committed yet, with your submodules' changes if you like               |

- **Side-by-side diffs** for every changed file: base on the left, the review's latest version on the right.
- **Compare any two revisions** inside a review, e.g. what commit 3 of a branch did to one file.
- **Update a review of uncommitted changes** (⟳ on its row) when you've kept working. The new changes become the next
  revision, and **Revisions** at the top of the review switches between the original changes, each later round, and all
  changes together. What you already reviewed stays reviewed unless it changed again.
- Diffs show snapshots from git, so they never change under you while you work.

## Comments

- **Line comments** on any line or range in a review diff, in markdown.
- **Threads** with replies, typed as 📝 **Note**, ❓ **Question** or 🐞 **Defect**.
- **Resolve and reopen** threads; replying to a resolved thread reopens it.
- **AI suggestions:** comments Claude writes arrive as ✨ suggestions. **Accept** turns one into a normal comment;
  **Dismiss** hides it but keeps it in the review's history.
- **✏️ Edit suggestions:** edit the right side of an uncommitted review and save: your change becomes one suggestion to
  approve and apply. In a review's chat, a ✏️ **Change** cell has Claude suggest the change you ask for, the same way. No file
  changes until you apply it.
- **💬 Continue in Chat:** the button on any thread Claude wrote in, or any question, opens it as a notebook on that code,
  with every tool: Math, Diagram, Playground, Plot… What you ask there is added to the thread.
- Every change is saved to the review in git immediately. Others see it after you [sync](#sharing-reviews-with-your-team).

## The sidebar

Click the CodeStudy icon in the activity bar. It works like a mailbox: five folders, always shown with counts.

```
📌 Tracking          1
📋 Reviews           4
   └─ feature/drift → main     cr-1a2b · 3/10 reviewed · 5 commits
      ├─ Car/Steering.cs       M · 💬 3 · 1 open
      ├─ Car/Tire.cs           M
      ├─ ✓ Reviewed            3
      └─ 💬 Questions & AI reviews  2
📚 Study sessions   12
🗄 Archive           3
🗑 Trash             2
```

- **＋ New Review**, 💬 **Ask Claude…**, ⟳ **Refresh** and **⇅ Sync Reviews with Team** in the title bar. With submodules, the
  sidebar shows one repository at a time, and **Switch Repository** picks which.
- **Colour-coded reviews:** teal ✨ = AI suggestions waiting, yellow = open threads, green = all resolved.
- **✅ Mark files as reviewed:** they move into the review's **✓ Reviewed** folder, so the files still to look at stay
  on top. The review shows your progress ("3/10 reviewed"). Marks are personal: they don't change anyone else's view.
- **💬 Comment counts** on every file, and how many of its threads are still open.
- **💬 Questions & AI reviews:** a review's own Claude answers (Review with Claude, Review This File, Ask) are kept
  inside that review, ready to reopen. 📚 Study sessions holds the answers about code (Explain, Playground, Plot).
- **📌 Track** a review to pin it in **Tracking**, or **🗄 Archive** one you've finished. Both are personal too.
- **🗑 Trash** reviews and study sessions you're done with. From the Trash: **Restore**, **Delete Permanently**
  (after a confirmation), or **Empty Trash**.
- Select several rows with Ctrl/Shift+click to mark, track, trash or restore them together.

## Review with Claude

Claude reads the review's diffs, the surrounding code and the history, then:

- **Comments only on real issues** (bugs, risky changes, unclear code), not style nitpicks.
- **Writes the review summary:** what changed, the risks, and where a human should look first.
- **Big branches:** over 40 files, you choose between Claude picking the 15–25 riskiest files or you picking one
  file to review in depth.
- **Review one file:** from a file in the sidebar or from its open diff.

You watch each step live: "Reading diff of car.cs", "Commenting on car.cs:42"… The summary opens as a notebook, so
you can ask Claude about its findings next, and it can ask you back.

## Ask about a review

Right-click a review → **Ask Claude about This Review** and ask anything: "Which of these changes could break save
games?", "What did commit 3 do?"

## More in the notebook

- **Live steps** while the AI works, and a **Stop** button.
- **Typed answers,** drawn by CodeStudy: one-line answers, points, steps, formulas with symbol tables, diagrams, code,
  review findings by severity, tables and folded details.
- **Code references as chips:** each opens the file at that line, even when the AI gave only the file name or part of
  the path. References to files that don't exist are dropped.
- **Block tools:** hover a diagram for ⤢ close-up, ⬇ save as SVG, ⧉ copy the source; a formula for ⤢ close-up,
  ⧉ copy LaTeX; code for ⧉ copy. The close-up is full screen: zoom with the mouse wheel, drag to pan.
- **Length slider:** Brief (the default), Short, Normal or Detailed, for every following answer.
- **Σ Token usage:** tokens and equivalent API cost for each cell and in total.
- **Export:** save the notebook as **Markdown** (renders on GitHub), a **web page** with the diagrams drawn, or
  **SVG** diagram files.
- **Your colours:** pick the accent colour (teal by default, or blue, green, orange, pink, purple, or your theme's).

## 📚 Study sessions

Every notebook is saved as a readable Markdown file and listed under **📚 Study sessions** until you delete it. Click
one to reopen it (every cell, diagrams, token usage, working Playgrounds and Plotters) without running the AI again,
and keep asking. Sessions saved by older versions open as notebooks too. Rename it, or move it to the Trash. Sessions live in the repository (`.codestudy/sessions/`, to commit
and share, or to add to `.gitignore`) or in private VS Code storage, your choice.

## AI: Claude Code or a local model

- **Claude Code:** your own Claude Code, under your own Claude account. Menus say "…with Claude".
- **LM Studio:** a model running on your own computer: free, private, offline. CodeStudy runs the tool loop for it,
  giving it the same review tools and read-only access to your repository. Menus say "…with AI". Answers depend on
  the model; pick one that supports tool use.

## Use it from your own Claude chat (MCP)

CodeStudy includes an MCP server, so any Claude Code session (or Claude Desktop) can work with your reviews directly:
list reviews, read diffs, files at any revision and commits, add comments, write summaries.

```bash
claude mcp add codestudy -- node /path/to/codestudy/packages/mcp/dist/cli.js --repo .
```

Then ask: "Review CodeStudy review cr-1a2b3c4d". Comments made this way show up in VS Code like any others.

## Sharing reviews with your team

Press **⇅ Sync Reviews with Team** in the sidebar's title bar. It brings in everyone's reviews, adds yours, and that's it:
no server, no account, no database. Your git remote (GitHub, GitLab, any other) is the meeting point.

**Where a review lives.** In your repository's git data, under its own name (`refs/codestudy/reviews/<id>`), next to your
branches but on none of them. So reviews never show up in your files or your commits, and a normal `git push` or `git pull` **doesn't
move them**: only Sync does. Every comment, reply and mark is saved there as you make it, with its history.

**What Sync does,** in order:

1. **Fetches** the reviews on the remote. Nothing of yours changes yet.
2. **Merges** them, one review at a time:

   | The review… | What happens |
   |---|---|
   | is new to you | it appears in your sidebar |
   | changed only on their side | yours is brought up to date |
   | changed only on your side | yours is kept, and sent |
   | changed on both sides | the two are merged |

3. **Pushes** the result, so your team gets it at their next Sync. It never overwrites: if someone else pushed in that moment,
   it says so, and you sync again.

**Merging keeps everyone's work.** Comments and replies from both sides are joined. Reviewed marks, approvals, tracking and
archive are kept per person. Where there can only be one value, such as a review's title or whether a thread is resolved, the side that
changed it wins; if both did, the newer one.

**Fetch Reviews from Team** (in the title bar's `…` menu) does steps 1 and 2 only: you get their reviews and send nothing.

Good to know:

- **Nothing syncs by itself.** Until you press Sync, your reviews and comments stay on your computer.
- **It sends all the reviews** of the repository the sidebar shows, not only the open one. A submodule has reviews of its own: switch to it
  and sync there too.
- **Reviews of uncommitted changes include that code.** Sync sends the snapshot with the review, so anyone who can read the remote
  can read it, even though you haven't committed it. To keep it to yourself, don't sync that repository, or delete the review for good first.
- **For commit and branch reviews, push the branch too,** or your teammates can't open the diffs.
- **The trash is shared; deleting isn't.** A review in the Trash is in everyone's Trash. **Delete Permanently** removes only your
  copy: if it was synced before, the next Sync brings it back.
- **Study sessions aren't part of it.** They're files in `.codestudy/sessions/`: commit them to share them.
- **Which remote:** `origin`, or your only one. The setting **Sharing › Remote** picks another.

Your teammates need CodeStudy, and access to the repository: read access to get reviews, push access to send theirs.

## Settings

| Setting                       | What it does                                                              |
| ----------------------------- | ------------------------------------------------------------------------- |
| **AI Provider**               | **Claude Code**, or **LM Studio** for a local model. Menu names follow it |
| **Response Length**           | Brief (default) / Short / Normal / Detailed; also the panel's slider     |
| **Claude Path / Model**       | where the `claude` program is, and the model for CodeStudy's runs         |
| **LM Studio URL / Model**     | where LM Studio's server runs, and which loaded model to use              |
| **Accent Colour**             | the colour of the notebook, Playground and Plotter                        |
| **Sharing › Remote**          | the git remote Sync uses (empty: `origin`, or your only one)              |
| **Study sessions › Location** | in the repository, or private to you                                      |

## Privacy and safety

- **Your own AI:** CodeStudy runs your own Claude Code under your own account, or a local model. CodeStudy has no
  server. Your reviews leave your computer only when you press Sync, to your own git remote.
- **Read-only AI:** the AI can read your code and history and write review comments and edit suggestions, but it can't edit files, run
  commands or browse the web.
- **AI comments are suggestions** until you accept them.
- **Nothing is compiled or started:** Playgrounds and Plots run in CodeStudy's own simulator, which can't reach your
  files, VS Code or the network, with a time limit.

## Requirements and install

**Install from the Visual Studio Marketplace:** in VS Code, open the Extensions view (Ctrl+Shift+X), search for
**CodeStudy**, and click **Install**. Or open its
[Marketplace page](https://marketplace.visualstudio.com/items?itemName=raster-realms.codestudy).

Each version is also on the [Releases](https://github.com/raster-realms/CodeStudy/releases) page, with its notes and the `codestudy.vsix` file to
download (see *Other ways to install* below).

Then open a project in VS Code and click the CodeStudy icon in the activity bar. CodeStudy works in projects that
are git repositories (it keeps reviews in git, and reads history from it).

- VS Code 1.95 or newer
- For the AI features, either:
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code), installed and signed in (`claude`, then `/login`), or
  - [LM Studio](https://lmstudio.ai) with its server started and a model loaded (ideally one that supports tool use)

<details>
<summary><b>Other ways to install</b></summary>

**From a release file:** download `codestudy.vsix` from the latest [release](https://github.com/raster-realms/CodeStudy/releases/latest), then in the
Extensions view click **⋯** at the top and choose **Install from VSIX…**, or run:

```bash
code --install-extension codestudy.vsix
```

**From source:** clone this repository, then:

```bash
npm install
npm run build
npm run package -w codestudy
code --install-extension packages/vscode/codestudy.vsix
```

</details>

**More:** the [user guide](https://github.com/raster-realms/CodeStudy/blob/main/docs/user-guide.md) covers every command, setting and troubleshooting step; the
[architecture notes](https://github.com/raster-realms/CodeStudy/blob/main/docs/architecture.md) are for contributors.

## License

**Free for everyone**, for personal and commercial use, under the [MIT License](https://github.com/raster-realms/CodeStudy/blob/main/LICENSE). Every feature is
included; there's nothing to buy, no licence key, and nothing locked.
