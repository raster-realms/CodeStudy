# How CodeStudy works inside

This is for people working on CodeStudy. For using it, see the [user guide](user-guide.md).

- [Overview](#overview)
- [Repository layout](#repository-layout)
- [Core: the review engine](#core-the-review-engine)
- [Storage format](#storage-format)
- [The MCP server](#the-mcp-server)
- [The VS Code extension](#the-vs-code-extension)
- [Running Claude Code](#running-claude-code)
- [The answer panel](#the-answer-panel)
- [Finding the method or class to explain](#finding-the-method-or-class-to-explain)
- [Prompts](#prompts)
- [Testing](#testing)
- [Building and packaging](#building-and-packaging)
- [Design rules](#design-rules)

## Overview

```mermaid
flowchart LR
  subgraph VSCode["VS Code extension"]
    Tree[Reviews sidebar]
    Diff[Diff documents<br/>codestudy: scheme]
    Comments[Comments UI]
    Cmds[Claude commands]
    Panel[Answer panel<br/>webview]
  end
  subgraph Claude["Claude Code (user's own, headless)"]
    CC[claude -p]
  end
  MCP["MCP server<br/>dist/mcp.mjs"]
  Core["@codestudy/core"]
  Git[(git repository<br/>refs/codestudy/reviews/*)]

  Tree --> Core
  Diff --> Core
  Comments --> Core
  Cmds -- spawns --> CC
  CC -- stream-json --> Cmds
  Cmds --> Panel
  CC -- stdio --> MCP
  MCP --> Core
  Core -- git CLI --> Git
```

Three packages share one engine:

- **core** knows what a review is and stores it in git. It shells out to the `git` CLI; there is no database.
- **mcp** exposes core to Claude as tools.
- **vscode** is the UI. For Claude features it runs the user's own Claude Code headless, giving it the MCP server
  bundled inside the extension.

Claude never talks to VS Code directly. It changes reviews through MCP tools; the extension notices the review refs
changed and re-renders.

## Repository layout

```
packages/
  core/     @codestudy/core: types, git wrapper, history, store, blame, threads, anchors
  mcp/      @codestudy/mcp
    src/
      server.ts          builds the server from the tool groups, plus the review-changes prompt
      cli.ts             stdio entry point (--repo)
      tools/             context.ts (shared helpers) · reviews.ts · history.ts · comments.ts
  vscode/   codestudy: the extension
    src/
      extension.ts       activation only: wires the features together
      repo.ts            the workspace's repository, the user's name, where a document's text comes from
      uris.ts            codestudy: URI format
      reviews/           the sidebar and everything on it
        tree.ts          the mailbox tree: folders, reviews, files, the Reviewed folder, icons
        shelf.ts         Track, Trash, Restore, Delete Permanently, Empty Trash
        fileMarks.ts     Mark as Reviewed / Not Reviewed
        create.ts        New Review and the three ways to create one
        diff.ts          diff documents, Open diff, Compare Revisions
        blame.ts         Blame This Line
      comments/
        reviewComments.ts  Comments API controller: renders threads, handles comment actions
        threadView.ts    how one thread is drawn (labels, avatars, state)
      sessions/          saved study sessions
        sessionFile.ts   the file format (pure)
        sessionStore.ts  reading and writing them, in the repo or private storage
        sessionItem.ts   a session's sidebar row
        commands.ts      Rename, Trash, Restore, Delete
      licensing/         config.ts · lemonSqueezy.ts (pure) · licence.ts
      ai/
        index.ts         registers every AI command (+ provider-neutral twins, Open session, test hooks)
        runner.ts        AiRunner: runs the chosen provider into an answer panel, saves the session
        settings.ts      provider registry, response length, accent colour
        length.ts        response lengths and their prompt rules
        systemPrompt.ts  CodeStudy's rules for every run
        source.ts        which file/commit the active editor shows
        providers/       provider.ts (the contract) · claudeCode.ts · claudeStream.ts · lmStudio.ts ·
                         openAiLoop.ts (tool loop for local models) · localTools.ts
        panel/           answerPanel.ts · markdown.ts · blocks.ts · sections.ts · toolHost.ts (live tools) · usage.ts ·
                         exportFormats.ts · exportSession.ts
        review/          commands.ts · prompts.ts      Review, Review This File, Ask
        explain/         commands.ts · prompts.ts · sections.ts · target.ts · scope.ts
        followUp/        commands.ts · prompts.ts: the prompt at the bottom of every section
        why/             commands.ts · prompts.ts      Why Is This Line Like This?
        port/            portSpec.ts · prompts.ts · runSpec.ts: what the Playground and the Plotter share
        playground/      commands.ts · prompts.ts · spec.ts · editorStepper.ts
        plot/            commands.ts · prompts.ts · spec.ts
    webview/             the answer panel's page
      answer.css · answer.js · zoom.js · blocks/   the page and its block modules (tool.js hosts the live tools)
      tools/             playground.js · plot.js · tools.css: the live tools drawn inside an answer
      shared/            ui.js (helpers, controls) · port.js (the sealed-off worker) · chart.js
    test/                integration tests run inside VS Code, plus a fake Claude
    media/               icons
    build.mjs            esbuild bundling + copying KaTeX and Mermaid assets
docs/
```

npm workspaces; TypeScript (NodeNext, strict); vitest for unit tests; esbuild for the extension bundle.

**Conventions.** One job per file, roughly 150 lines at most. A feature gets its own folder; an AI feature has
`commands.ts` (returns its `vscode.Disposable[]`, takes the shared `AiRunner`) and `prompts.ts` (pure functions, no
`vscode` import), and is added in `ai/index.ts`. Webview pages are real `.css`/`.js` files in `webview/`, loaded by
nonce.

## Core: the review engine

| Module | Responsibility |
|---|---|
| `git.ts` | `Git` class: runs `git` with arguments, optional stdin and env, `allowFailure`; `revParse`, `toplevel`; `GitError` |
| `types.ts` | The data model (below) |
| `history.ts` | Resolve a target into base, revisions and files; file content at a revision; diffs; commit details |
| `store.ts` | `ReviewStore`: create, list, load, update (compare-and-swap), push, fetch |
| `threads.ts` | Pure functions on a review: add thread, reply, resolve, severity, accept/dismiss, visible threads, pending suggestions |
| `anchor.ts` | `contextHash` of the anchored lines |
| `blame.ts` | `git blame --porcelain -M -C` parsing; `reviewsByCommit` index |

### Resolving targets

| Target | Base | Revisions | Files |
|---|---|---|---|
| `{kind: "commit", commit}` | the commit's first parent (`null` for a root commit) | the commit | `git diff-tree -r -M --name-status --root` |
| `{kind: "range", base, head}` | `git merge-base base head` | `git log --reverse base..head` | `git diff -M --name-status` of merge base against head |
| `{kind: "fileHistory", path, ref?}` | parent of the oldest commit touching the file (`null` if it's the root) | `git log --reverse --follow ref -- path` | the file |

`diffFile(git, from, to, path)` treats `from = null` as the empty tree, so added files diff against nothing.

### Data model

```ts
interface Review {
  schema: 1;
  id: string;                 // "cr-" + 8 hex chars
  title: string;
  author: string;
  createdAt: string;          // ISO
  updatedAt: string;
  state: "draft" | "open" | "summarized" | "closed";
  target: ReviewTarget;
  base: string | null;        // sha; null when the first commit is the repository's root
  revisions: Revision[];      // {sha, parents, author, date, subject}, oldest first
  files: ReviewFile[];        // {path, status: A|M|D|R…, oldPath?}
  threads: Thread[];
  summary?: string;           // markdown
  readBy: Record<string, string[]>;
  trashed?: boolean;          // in the shared trash
  trashedAt?: string;
  trackedBy?: string[];       // git user names who pinned it (personal)
}

interface Thread {
  id: string;
  anchor: { path; revision; startLine; endLine; contextHash };
  severity: "note" | "question" | "defect";
  resolved: boolean;
  comments: Comment[];
}

interface Comment {
  id: string;
  author: string;
  authorKind: "human" | "ai";
  body: string;               // markdown
  createdAt: string;
  status: "active" | "suggested" | "dismissed";
}
```

AI comments are created with status `suggested`; humans accept (→ `active`) or dismiss (→ `dismissed`). Dismissed
comments are kept; a thread whose visible comments are all dismissed is hidden. `addThread` throws `RangeError` when
the line range is outside the file.

`contextHash` is a sha1 of the anchored lines with whitespace normalised. It's stored now so comments can be
re-anchored onto later revisions in future.

## Storage format

Each review is a git ref, `refs/codestudy/reviews/<id>`, pointing at a commit whose tree holds one blob,
`review.json`. Each save:

1. `git hash-object -w --stdin` writes the JSON.
2. `git mktree` builds a tree with it.
3. `git commit-tree` makes a commit whose parent is the previous review commit, with a message like
   `comment by Claude`.
4. `git update-ref <ref> <new> <old>` moves the ref only if it still points at `<old>`.

Step 4 is a compare-and-swap. `ReviewStore.update(id, mutate, message)` loads, applies `mutate` and saves; if
another writer (the MCP server in another process, a fetch) moved the ref in between, the save fails with an error
instead of overwriting their change. It doesn't retry yet, so the losing writer's action reports an error.

If no git identity is configured, saves fall back to a CodeStudy identity through `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

Nothing here touches branches, the index or the working tree. Sync uses explicit refspecs (`push`/`fetch` in the
store, or by hand; see the user guide). Fetch currently uses a `+` refspec, which overwrites; merging divergent
reviews is future work.

## The MCP server

`packages/mcp/src/server.ts` builds an `McpServer` from the tool groups in `tools/` (`@modelcontextprotocol/sdk`, zod schemas) for one repository.
`cli.ts` takes `--repo <path>` (default: current directory), resolves the git top level and serves over stdio.

| Tool | Notes |
|---|---|
| `list_reviews` | read-only; skips trashed reviews unless `includeTrash` |
| `get_review` | the whole `Review` JSON |
| `get_diff` | `reviewId`, `path`, optional `fromRevision`/`toRevision`; defaults to base → last commit |
| `get_file` | `revision`, `path` |
| `get_blame` | `revision`, `path`, optional range; includes, per commit, the reviews that covered it |
| `get_commit` | message, files and patch (truncated at 60,000 characters), plus covering reviews' summaries and non-dismissed threads |
| `add_comment` | anchors at `revision` (default: the review's last commit); author defaults to "Claude"; always `authorKind: "ai"`, so always a suggestion; out-of-range lines return a tool error |
| `set_review_summary` | markdown |

Prompt: `review-changes` (takes a review id).

Read-only tools carry `readOnlyHint`. Errors are returned as tool results with `isError`, so Claude sees them and
can recover, rather than as protocol errors.

## The VS Code extension

Activation: `workspaceContains:.git`. The repository is the git top level of the first workspace folder.

### Diff documents

`codestudy:` URIs are served by a `TextDocumentContentProvider`:

```
codestudy:/path/in/repo.ts?rev=<sha or empty>&review=<review id>
```

An empty `rev` means "doesn't exist" (empty content), for added or deleted files. The `review` parameter tells the
comments controller which review's threads to show. `uris.ts` builds and parses these. Diffs are opened with the
built-in `vscode.diff` command: base on the left, the review's last commit on the right.

### Sidebar

A `TreeDataProvider` (`reviews/tree.ts`) in its own activity bar container (`codestudy`), view `codestudy.reviews`.
It's laid out like a mailbox: the roots are always the four folders `group.tracked`, `group.active`,
`group.sessions` and `group.trash` (the Trash holds reviews and study sessions). Under a folder come reviews
(`review.<shelf>`) and sessions (`session.active` / `session.trash`); under a review, its files still to review
(`file`), then a `reviewedGroup` folder holding the ones marked reviewed (`file.reviewed`), then a `reviewSessions`
folder ("Questions & AI reviews") with the sessions whose `reviewId` is that review (the review commands pass
`reviewId` to `AiRunner.run`, which stores it on the panel and so in the session). Sessions whose review no longer
exists are listed under Study sessions. The menus in
`package.json` key off these context values. Icons are `ThemeIcon`s with chart colours chosen by review status.

**Reviewed files** use the review's `readBy` field, per git user name, through `isFileReviewed`, `setFilesReviewed`
and `reviewedCount` in `core/src/shelf.ts`. A review row shows "n/m reviewed"; a file row shows its comment count
(visible comments across its visible threads) and its open threads. `reviews/fileMarks.ts` marks or unmarks the
picked files, a whole Reviewed folder, or a multi-selection.

### Comments

`comments/reviewComments.ts` owns a `CommentController` (`codestudy`).

- `commentingRangeProvider` allows comments on every line of a review diff document that has a revision and a
  review id.
- When such a document opens, its review's visible threads on that path and revision are rendered as
  `CommentThread`s; they're cleared when it closes.
- Thread `contextValue` is `open`/`resolved`; comment `contextValue` is `suggested`/`active`. The `comments/*` menus
  in `package.json` use these to show Resolve/Reopen and Accept/Dismiss.
- Every action goes through `ReviewStore.update` and then re-renders.
- A `WeakMap` maps each rendered `CommentThread` to its review and thread ids.

### Refreshing

A file watcher on `**/.git/refs/codestudy/**`, plus explicit calls after Claude runs, trigger a debounced (250 ms)
refresh of the tree and of every rendered thread. Packed refs don't fire the watcher; the ⟳ button covers that.

## AI providers

The commands don't call Claude Code directly. They ask `currentProvider()` (`ai/settings.ts`) for the provider
chosen in `codestudy.ai.provider`, read fresh on every run; an unknown value falls back to Claude Code.

```ts
interface AiProvider {
  id: string;            // setting value, e.g. "claudeCode"
  label: string;         // "Claude Code"; used in status lines and errors
  pathSetting: string;   // opened by the "Set Path" button when the tool isn't found
  run(req: AiRunRequest): Promise<{ exitCode; stderr }>;
  notFoundHelp(): string;      // markdown
  notSignedInHelp(): string;   // markdown
}
```

`run` gets the repository root, the task prompt, CodeStudy's system prompt, the path of the bundled MCP server, an
abort signal, and an `onEvent` callback for `AiEvent`s: `init` (whether the review tools connected), `tool` (with a
human-readable `step`), `toolError`, `text`, and `result` (with `notSignedIn` when the tool refused for that
reason). It throws `AiToolNotFoundError` when the tool can't be started.

A provider must give the AI the CodeStudy MCP tools and read-only access to the repository, and must not let it
edit files, run commands or go online.

**Adding a provider:** implement `AiProvider` in `ai/providers/`, add it to `PROVIDERS` in `ai/settings.ts`, and add its
value and label to the `codestudy.ai.provider` enum (and any settings it needs) in `package.json`. Tools that speak
MCP and have a headless mode (other agent CLIs) fit directly; a plain model API would need CodeStudy to run the
tool loop itself.

**Menu names follow the provider.** Command titles are fixed in the manifest, so every AI command exists twice:
`codestudy.claude.<name>` ("Review with Claude") and `codestudy.ai.<name>` ("Review with AI"), which just runs the
first. Each menu entry is duplicated with `config.codestudy.ai.provider == 'claudeCode'` on the Claude one and
`!= 'claudeCode'` on the neutral one, so switching the setting switches the names at once. A new provider that wants
its own names ("Review with Codex") adds a third set the same way. `test/manifest.test.ts` checks that every Claude
menu entry has its twin, and that no `when` clause uses `||` (it binds looser than `&&` and would escape the provider
condition; use `=~` regexes instead).

### LM Studio and other local models

`providers/lmStudio.ts`. A local model only answers, so CodeStudy runs the agent loop itself
(`providers/openAiLoop.ts`, pure, unit-tested against a stand-in server): it posts the conversation to the
OpenAI-compatible `/chat/completions` with tool definitions, runs each `tool_calls` entry, appends the results as
`tool` messages, and repeats until the model answers in text (at most 25 calls). Tool results are cut at 20,000
characters; `<think>…</think>` reasoning is stripped; a server that rejects tools gets the question again without
them. Token usage is summed from each reply's `usage`.

The tools (`providers/localTools.ts`) are the CodeStudy review tools, reached as an MCP client of the bundled
`dist/mcp.mjs` (started with VS Code's runtime, as for Claude Code), plus `read_file`, `search_code` (git grep) and
`list_files` (git ls-files with a glob), all refusing paths outside the repository. There is nothing that writes
files, runs commands or goes online. The model is the configured one, or the first non-embedding model from
`/models`; an unreachable server becomes `AiToolNotFoundError`, which shows LM Studio's own setup help. Other
OpenAI-compatible servers (Ollama, llama.cpp, vLLM) can reuse `openAiLoop.ts` and `localTools.ts` with a small
provider class of their own.

## Running Claude Code

The Claude Code provider (`ai/providers/claudeCode.ts`) runs the user's Claude Code headless:

```
claude -p
  --output-format stream-json --verbose
  --no-session-persistence
  --strict-mcp-config --mcp-config <tmp>/mcp.json
  --append-system-prompt-file <tmp>/system.md
  --allowedTools "mcp__codestudy__*,Read,Grep,Glob"
  --disallowedTools "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch"
  [--model <codestudy.claudeModel>]
```

- The task prompt goes in on stdin; the working directory is the repository root.
- `mcp.json` declares one server, `codestudy`, started as VS Code's own runtime (`process.execPath`) with
  `ELECTRON_RUN_AS_NODE=1` running the bundled `dist/mcp.mjs --repo <root>`. Users don't need Node installed.
- `--strict-mcp-config` means the user's other MCP servers aren't loaded into these runs.
- `--no-session-persistence` keeps these runs out of the user's Claude Code history.
- On Windows, an `npm`-installed `claude` is a `.cmd` shim, which needs `shell: true` and quoted arguments; a real
  `.exe` is spawned directly.
- `ENOENT`, or a shell's "is not recognized" message, becomes `ClaudeNotFoundError`, which the panel turns into
  install help. A result saying "not logged in" becomes sign-in help.
- An `AbortSignal` (the Stop button, or closing the panel) kills the process.

`ai/providers/claudeStream.ts` parses stream-json lines into events:

| Event | From |
|---|---|
| `init` | the system init message; carries whether the `codestudy` MCP server connected |
| `tool` | an assistant `tool_use` block; `describeTool` turns it into a step like "Reading diff of car.ts" |
| `toolError` | a `tool_result` with `is_error` |
| `text` | assistant text (kept as a fallback answer) |
| `result` | the final result: ok/error, text, duration |

`ai/runner.ts` ties it together. `AiRunner.run(title, prompt, {panel?, changesReviews?})` creates a panel (or appends
to an existing one), runs Claude, streams steps into it, and returns `{panel, ok}`. For review commands it calls
`onReviewsChanged` as soon as Claude calls `add_comment`/`set_review_summary`, so comments appear while Claude is
still working.

## The answer panel

`ai/panel/answerPanel.ts` is a `WebviewPanel` with scripts enabled under a strict Content Security Policy:

```
default-src 'none'; style-src <webview> 'unsafe-inline'; font-src <webview>;
img-src <webview> https: data:; script-src 'nonce-<random>'; worker-src blob:
```

- Markdown is rendered in the extension host with `markdown-it` (`html: false`, so nothing in Claude's answer can
  inject markup or script) and `@vscode/markdown-it-katex` for `$…$`/`$$…$$`.
- Inline code matching `path:line` or `path:start-end` becomes a link; clicking posts `open` to the extension, which
  opens the file at that line.
- Fenced `mermaid` blocks become `<pre class="mermaid">` with escaped text. The webview loads the bundled
  `mermaid.min.js` (by nonce) and calls `mermaid.run` with `securityLevel: "strict"` and a dark or light theme. It
  re-renders only when the answer HTML changes, then posts back how many diagrams it drew.
- KaTeX CSS and fonts and Mermaid are served from `dist/katex` and `dist/mermaid` (the only `localResourceRoots`).
- Updates are batched (100 ms) and posted as one `update` message: status, steps, HTML and action buttons.
- **Action buttons** (`setActions`) render under the answer; a click posts `action` with the id, which calls
  `panel.onAction` (ignored while a run is in progress). Explain uses this for its sections.
- `appendMarkdown` adds a section under the current answer; `snapshot()` exposes the state to tests.
- **Section prompts** (`ai/followUp/`). Every section on the page ends with a prompt box (`answer.js`'s `askForm`).
  Submitting posts `ask` with the section's number among the answer's sections; the panel calls `onAsk`, which
  `wireSectionPrompts` sets on every new or reopened panel (through `runner.onPanel`). `panel/sections.ts` (pure,
  unit-tested) finds the sections in the markdown exactly as the page groups them (top-level `#`/`##` headings) and
  `insertIntoSection` adds text at a section's end, turning its `#`/`##` headings into `###` so it can't start new
  sections. A question in a Playground or Plot section runs `runSpec` as a follow-up (the request added to the tool's
  prompt, a `###` heading, the new tool's marker inserted into that section); any other section runs
  `followUp/prompts.ts`'s `sectionPrompt` (the section's heading and text, the code or the review, the question) with
  `place` set so the answer lands in that section.
- **Reopening old sessions.** A session with code but no live Playground or Plot (saved before tools were live, or
  whose run failed) gets those buttons offered again by `codestudy.session.open`.
- **Token usage.** Claude Code's result message carries `usage` (uncached input, cache read, cache write, output) and
  `total_cost_usd`; `claudeStream.ts` parses them into an `AiUsage`, the runner calls `panel.addUsage(title, usage)`
  per run, and `panel/usage.ts` (pure, unit-tested) formats the header badge and the per-run table with a total.
- **Close-up view** (`webview/zoom.js`): clicking a drawn diagram or a `.katex-display` clones it into a full-screen
  overlay with CSS-transform zoom and pan. The clone keeps its id, because Mermaid scopes each diagram's styles and
  arrow markers to it. `window.CodeStudyZoom.open(el)` lets block toolbars open it.
- **Blocks.** `panel/blocks.ts` (pure, unit-tested) splits the answer's markdown into blocks: `formula` (display
  math), `diagram` (```mermaid), `code` (other fences) and `text` (everything else, a new block at each top-level
  heading), and `tool` (a live tool, see below). Each block carries its rendered HTML, its own source and a key made
  of its kind, a hash of its HTML and source, and how many identical blocks came before it. Keys don't depend on
  position, so text inserted into an earlier section leaves every other block's key alone. On the page, `webview/blocks/registry.js` draws each block
  through the module registered for its kind (`blocks/text.js`, `diagram.js`, `formula.js`, `code.js`, `tool.js`),
  which adds that kind's hover toolbar. `answer.js` groups the blocks into **sections**: each top-level `#`/`##`
  heading starts a `<details>` box titled by that heading (the heading moves into its `<summary>`). It keeps the
  element of every block and section whose key is unchanged, so earlier diagrams aren't redrawn, folded sections
  stay folded, and live tools keep running when a section is added.
  Toolbar actions go to the extension as `copy` (to the clipboard) and `saveSvg` (save dialog) messages.
  **Adding a block kind:** recognise it in `blocks.ts`, add `webview/blocks/<kind>.js` calling
  `CodeStudyBlocks.register(kind, { tools, decorate })`, and list the script in `BLOCK_SCRIPTS` in `answerPanel.ts`.
- **Accent colour.** The pages use CSS variables `--cs-a`, `--cs-b` (gradient) and `--cs-solid`. `currentAccent()` in
  `ai/settings.ts` maps `codestudy.ui.accentColor` to them; the answer panel sends them with every update, and when
  they change the page asks its live tools to redraw (the Plotter's curves are drawn in them).
- **Export** (`panel/exportFormats.ts` pure and unit-tested, `panel/exportSession.ts` the dialogs and file writes):
  the panel asks the page to `collect` the answer as drawn (HTML with inline SVG diagrams, each SVG on its own, and
  the theme), then writes Markdown (the panel's markdown plus a usage table), a standalone HTML page (KaTeX
  stylesheet of the bundled version from a CDN, injected at build time as `__KATEX_VERSION__`) or one `.svg` per
  diagram.

## Finding the method or class to explain

`ai/explain/scope.ts`, `enclosingBlock(doc, position, "method" | "class")`:

1. **Symbols.** `vscode.executeDocumentSymbolProvider`. The innermost symbol containing the cursor whose kind is
   Method/Function/Constructor (or Class/Struct/Interface/Enum) wins. If the document has symbols but none
   matches, the answer is "none".
2. **Braces**, only when the document has no symbols at all (review diffs, languages without an extension):
   - Scan from the top to the cursor, keeping a stack of unclosed `{`, after stripping strings and `//` comments.
   - If the cursor is on a header line before its `{` (or the `{` is alone on the next line), include that brace.
   - From the innermost brace outwards, find its header line (the `{` line, or the line above when `{` stands
     alone, walking up through multi-line parameter lists).
   - For a method: the header must not start with a control keyword (`if`, `for`, `while`, `switch`, `catch`,
     `namespace`, …), must not be a class header, and must contain `identifier(`. For a class: `class|struct|
     interface|enum|record Name`.
   - The block ends at the matching `}`.

`highlight(editor, range)` selects the range, reveals it, and flashes a whole-line purple decoration for 2.5 s.

Explain's scope rules (`pickTarget()` in `ai/explain/commands.ts`):

| Situation | Scope |
|---|---|
| Selection within one line | `line` |
| Selection over several lines | `selection` (trimmed to whole lines) |
| No selection, **Explain with Claude** | `method`, else `class`, else `line` |
| **Explain This Method/Class** | that kind, or a message if there's none |
| **Explain This Line** | `line` |

`line` gets one short paragraph and no buttons. Other scopes get one paragraph, then the five section buttons.

## Prompts

Prompts live next to their feature (`ai/<feature>/prompts.ts`); the system prompt is `ai/systemPrompt.ts`, which is appended to Claude Code's own and says: there's no chat, the final message is
shown as markdown, use `$` math, get facts from tools and say when something couldn't be verified, cite
`path:line`, don't edit files, no preamble.

| Prompt | Used by | Shape |
|---|---|---|
| `reviewPrompt(id, fileCount)` | Review with Claude | read diffs (or pick 15–25 files when over 40), comment only on real issues, write the summary: What changed / Risks / Where to look first |
| `reviewFilePrompt(id, path)` | Review This File | one file's diff and context, comments on that file, no summary |
| `explainPrompt(selection, length)` | Explain | one paragraph, its sentence count set by the length |
| `explainSectionPrompt(selection, id)` | section buttons | `pseudo`, `math`, `examples`, `used`, `uml` (class diagram for classes, sequence diagram otherwise) |
| `whyLinePrompt(path, line, text, rev)` | Why is this line | blame → commit → follow moves → review comments |
| `askPrompt(id, question)` | Ask | free question about a review |

Code over 12,000 characters isn't inlined; the prompt gives the range and Claude reads it.

**Response length.** `codestudy.ai.responseLength` (`brief` | `short` | `normal` | `detailed`) is read by
`currentLength()` in `ai/settings.ts` on every run. `run()` appends `lengthRule(length)` to the task prompt (nothing
for `normal`), and Explain's first paragraph uses the matching sentence count (Brief: 2–3, Normal: 3–5, Detailed:
6–8). The answer panel's **Length** slider writes the same setting through `setLength()`, and every open panel
redraws its slider when the setting changes.

## Ports: Examples & Playground, and the Plotter

Both tools are built on a **port**: a JavaScript copy of some code the AI writes, defining `function run(input)`.

**Shared parts** (`ai/port/`):
- `portSpec.ts` (pure, unit-tested): reads the last ```json block of the answer and validates the port's part:
  `title`, `inputs` (number with min/max/step/default/unit, boolean, or choice), `outputs`, `notes`, `code`.
  Identifiers, ranges (defaults clamped), sizes (12 inputs, 10 outputs, 20,000 characters of code).
- `prompts.ts`: the port's fields and rules, shared by both prompts.
- `runSpec.ts`: a `SpecTool` describes one tool (kind, headings, prompt, parse, describe, summarize, label).
  `runSpec()` runs the AI with `present`, so the answer shows the tool's heading and a line on it (or why no spec
  could be made) instead of the JSON, then adds the live tool to the answer with `panel.addTool()`.
- **Live tools in the answer.** `addTool()` stores the tool (kind, label, spec, code, written summary) in the panel's
  `ToolHost` (`panel/toolHost.ts`) and appends a marker line, `<!-- codestudy-tool N -->`, to the answer's markdown.
  `blocks.ts` turns a marker that is a paragraph of its own into a `tool` block; answers render without raw HTML, so
  an AI can't fake one (it shows as text, and a number with no tool behind it draws nothing). The page gets the
  tools' specs with every update; `webview/blocks/tool.js` mounts `window.CodeStudyTools[kind]` (`tools/playground.js`
  or `tools/plot.js`) into the block. Each tool builds its own DOM and looks everything up inside its root, so several
  can share the page. Tools post `toolState` (what they show, for the tests), `toolStep` and `toolStepOff`
  (stepping in the editor) and `toolCursor` (To cursor) with their number; the extension sends `toolCall` messages to drive them in the tests. The tools
  are saved with the study session (`meta.tools`), so a reopened session has them live again. Exports replace each
  marker with the tool's written summary (Markdown) or its rendered summary (web page), and unfold every section.
- `webview/shared/port.js`: runs the port in a **Web Worker** made from a Blob of the spec's code plus a small
  harness. The answer page's CSP is `default-src 'none'; script-src 'nonce-…'; worker-src blob:` (plus styles, fonts and images), so the port gets no DOM,
  no VS Code API, no network and no `eval`. Every call has a time limit (1 s in the Playground, 3 s in the Plotter,
  which computes many points per call); a call that exceeds it terminates the worker, fails every pending call, and
  starts a new worker. Results are matched to calls by id. `shared/ui.js` builds the input controls.

**Examples & Playground** (`ai/playground/`). The spec adds `examples` (name, kind typical/edge/failure,
description, values, expected; older answers' `presets` are read the same way), and the port's `run` returns
`trace`: one `{line, fn, depth, note, vars}` per executed step, `line` numbered as in the file, `depth` 0 for the
code itself and one deeper inside each call into a function of the same file. `webview/tools/playground.js` loads
the first example, runs the port, and shows the step's note, the variables (those the step set highlighted) and the
call stack (rebuilt from the depths so far). Moves: Into = the next step; Over = the next step at the same or a
lower depth; Out = the next step at a lower depth; Back; To cursor (the page posts `toolCursor`, the extension
answers with a `runTo` call carrying the editor's cursor line); Stop. A newer input change drops a stale result.
Stepping happens only in the editor: once the user steps, each step is posted to the extension (`ToolHost` keeps
one stepper per tool, and only the one stepped last decorates; Stop posts `toolStepOff`) and `editorStepper.ts`
queues the draws (so the file opens once and a late step can't undo a clear) and decorates the real
file: the visible editor showing it (a working-tree file or a review diff of that path), else the working-tree file
opened beside, with a whole-line highlight, a gutter arrow (`media/step.svg`), and `after` text for the values.

**Plotter** (`ai/plot/`). The spec adds `plots`: title, why, `x` (a number input), `ys` (number outputs) and an
optional `compare` (a boolean or choice input). The Plotter draws nothing until the user picks a suggestion. `spec.ts` drops suggestions that name unknown or unsuitable inputs or
outputs and refuses a spec with none left. `webview/tools/plot.js` samples 120 points of `x` for each `compare` value in one
worker call, the other inputs at their sliders, and draws them with `shared/chart.js` (axes, legend, hover crosshair;
kept curves dashed).

Entry points: the 🧪 Examples & Playground and 📈 Plot section buttons (`explain/commands.ts` routes them to
`runPlayground` and `runPlot`), and **Examples & Playground with Claude** / **Plot with Claude**
(`codestudy.claude.playground`, `codestudy.claude.plot`), which use `explain/target.ts`'s `selectCode("auto")` and
refuse a single line.

## Study sessions

`src/sessions/`. Every finished AI run saves its answer panel as a study session: `AiRunner.saveSession()` after each
successful run, and again when an explanation's section buttons change. `AnswerPanel.toSession()` gives the session:
the panel's markdown, plus details (id, title, kind, created/updated, AI, the code an explanation is about, the
section buttons still shown, token usage).

- **Format** (`sessionFile.ts`, pure, unit-tested): one Markdown file per session. The first line is an HTML
  comment holding the details as JSON (with `--` escaped so it can't end the comment early); then `# title` and the
  answer, readable on GitHub or in any editor. Files are named `date-title-id.md`.
- **Store** (`sessionStore.ts`): the folder is `.codestudy/sessions` in the repository, or the workspace's private
  VS Code storage, per `codestudy.sessions.location`; it forgets its file index when the setting changes. It lists,
  loads, saves, updates (rename, trash) and deletes, and fires `onDidChange` so the sidebar redraws.
- **Reopening** (`codestudy.session.open` in `ai/index.ts`): `AiRunner.restore()` makes a panel with the session's id,
  answer and usage, and, for an explanation, `offerSections()` offers the buttons not used yet. Using one runs the AI
  and updates the same file.

## Licensing

`src/licensing/`. Free for personal use, a one-time licence for commercial use (terms in `LICENSE`, buying in
`COMMERCIAL.md`). Nothing is ever locked; the code only asks and reminds.

- `config.ts`: the shop's checkout URL and product id (empty until the Lemon Squeezy store exists; with no product id
  any Lemon Squeezy key for the store is accepted, so set it before selling), the API base (overridable with
  `CODESTUDY_LICENSE_API` for the tests), the price and the reminder interval.
- `lemonSqueezy.ts` (pure, unit-tested): `activateKey()` posts the key and an anonymous install id to
  `/v1/licenses/activate`; `interpretActivation()` accepts only an activated, active key for the configured product
  and turns everything else (including network errors) into a readable reason.
- `licence.ts`: `Licensing` keeps the chosen use (`personal` | `commercial`) and the licence details in
  `globalState`, the key itself in `context.secrets`, and a status bar item shown only for commercial use without a
  licence. `greet()` on startup asks the use once, and reminds an unlicensed commercial user at most every
  `REMINDER_DAYS`. Commands: Enter Licence Key, Buy Commercial Licence, Licence Status, Choose Personal or Commercial
  Use, Remove Licence Key. The key is checked once at entry; there's no recurring check, so it works offline.

## Testing

```bash
npm test               # unit tests: core, mcp, extension stream parser
npm run test:ext -w codestudy   # integration tests inside a real VS Code
```

**Unit tests** (vitest):
- core: creating each kind of review in a temporary repository, updates and history, push/fetch between two
  clones, file history, diffs, blame, thread operations.
- mcp: spawns the built CLI and drives it with a real MCP client.
- core also: tracking, trash and permanent delete.
- vscode: the stream-json parser, the manifest (menu commands exist, provider twins, no `||` in menus, settings
  match the code), and the Playground spec validator.

**Integration tests** (`test/runTest.mjs`, `test/suite.cjs`). `@vscode/test-electron` launches VS Code (the installed
one if found, otherwise a download) with a fresh user-data directory and `--disable-extensions`, on a temporary repo
with one review holding two AI suggestions. The suite checks, through the real command handlers:

1. AI suggestions render in the diff document, with the right labels and buttons.
2. A new human comment is saved and rendered.
3. Accept, reply and resolve are saved and re-rendered.
4. Reopen.
5. Dismiss hides the thread but keeps it stored.
6. Review with Claude: the comment and summary land in the review through the bundled MCP server; the panel shows the
   steps and the answer; the Claude Code flags are right.
7. Explain: one paragraph, section buttons; Pseudocode, Math and UML append sections and the diagram really draws;
   token usage adds up; export writes Markdown, HTML and SVG; Examples & Playground loads its first example, records
   steps, goes to a step's line, recomputes when an input changes, and stops a port that hangs; the Plotter draws its
   first suggestion (one curve per compared value) and switches to another; the method is found by braces and
   highlighted; a single line gets no buttons; response length reaches the prompt; Review This File comments without
   touching the summary; the "…with AI" twins work; LM Studio runs a local model with both kinds of tools.
8. The sidebar: the four folders and their counts; track, trash, restore; mark files reviewed and back; study
   sessions saved, reopened without running the AI, trashed and restored. Licensing: personal, commercial, bad and
   good keys.
9. A missing Claude Code shows install help.

Claude is replaced by `test/fake-claude.cjs` (via `codestudy.claudePath`), which reads the prompt, connects to the
MCP server from the `--mcp-config` the extension wrote, makes real tool calls, prints stream-json, and logs its
arguments and prompt for the assertions. Hidden commands (`codestudy._renderedThreads`, `_treeRoots`,
`_reviewRows`, `_lastAnswer`, `_answerAction`, `_exportAnswer`, `_playground`, `_playgroundSet`, `_playgroundStep`, `_plot`,
`_plotChoose`, `_sessions`, `_licence`…) let the suite see and drive the UI. `runTest.mjs` also starts stand-ins for
the Lemon Squeezy licence API and LM Studio's server.

Close any VS Code that is in the middle of an update before running the integration tests; the installer's lock
blocks a second instance.

## Building and packaging

```bash
npm run build              # core and mcp with tsc, then the extension with build.mjs
npm run package -w codestudy
```

`build.mjs`:
1. Bundles `src/extension.ts` to `dist/extension.js` (CommonJS, `vscode` external).
2. Bundles `packages/mcp/src/cli.ts` to `dist/mcp.mjs` (ESM, with a `require` shim), so the extension carries its own
   MCP server.
3. Copies KaTeX's CSS and fonts to `dist/katex` and `mermaid.min.js` to `dist/mermaid`.

`vsce package --no-dependencies` packs `dist`, `media`, the manifest, README and LICENSE (`.vscodeignore` drops
sources, tests and maps).

## Design rules

- **Facts from tools, narration from Claude.** Call sites, history and blame come from git and search; Claude is told
  to say when it couldn't verify something.
- **Claude can't change code.** No Bash, Edit, Write or web tools in CodeStudy runs; review changes go through MCP.
- **AI comments are suggestions** until a human accepts them.
- **No server.** Reviews live in git; Claude is the user's own.
- **Ask, then expand.** Explanations start with one paragraph and grow only in the directions the user asks for.
