# How CodeStudy works inside

This is for people working on CodeStudy. For using it, see the [user guide](user-guide.md).

- [Overview](#overview)
- [Repository layout](#repository-layout)
- [Core: the review engine](#core-the-review-engine)
- [Storage format](#storage-format)
- [The MCP server](#the-mcp-server)
- [The VS Code extension](#the-vs-code-extension)
- [Running Claude Code](#running-claude-code)
- [The notebook](#the-notebook)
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
  core/     @codestudy/core: types, git wrapper, history, store, threads, anchors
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
      comments/
        reviewComments.ts  Comments API controller: renders threads, handles comment actions
        threadView.ts    how one thread is drawn (labels, avatars, state)
      sessions/          saved study sessions
        sessionFile.ts   the file format (pure)
        sessionStore.ts  reading and writing them, in the repo or private storage
        sessionItem.ts   a session's sidebar row
        commands.ts      Rename, Trash, Restore, Delete
      ai/
        index.ts         registers every AI command (+ provider-neutral twins, Open session, test hooks)
        runner.ts        AiRunner: runs the chosen provider into a notebook cell, saves the session
        settings.ts      provider registry, response length, accent colour
        length.ts        response lengths and their prompt rules
        systemPrompt.ts  CodeStudy's rules for every run
        source.ts        which file/commit the active editor shows
        providers/       provider.ts (the contract) · claudeCode.ts · claudeStream.ts · lmStudio.ts ·
                         openAiLoop.ts (tool loop for local models) · localTools.ts
        notebook/        blocks.ts (typed blocks, parseReply) · cells.ts (cell types, Markdown, history, older
                         sessions) · prompts.ts (a cell's prompt) · render.ts · refs.ts · focus.ts · commands.ts
        panel/           answerPanel.ts (the notebook panel) · markdown.ts · blocks.ts · sections.ts · toolHost.ts
                         (live tools) · usage.ts · exportFormats.ts · exportSession.ts
        review/          commands.ts · prompts.ts      Review, Review This File, Ask
        explain/         commands.ts · prompts.ts · target.ts · scope.ts
        ask/             commands.ts      Ask Claude…: a notebook from your own question
        citations.ts     opening `path:line` references (citationPath.ts: cleaning the path up, pure)
        port/            portSpec.ts (inputs and outputs of a live tool) · language.ts (the file's language)
        playground/      commands.ts · prompts.ts · runSim.ts · spec.ts · finder.ts · editorStepper.ts · snapshot.ts · rebuild.ts
          sim/           the simulator (no VS Code imports): lexer · parser · ast · values · interp · builtins ·
                         simulate.ts (the API) · build.ts (finds the repository's definitions)
        plot/            commands.ts
    webview/             the notebook's page
      answer.css · notebook.css · answer.js · zoom.js · blocks/   the page and its block modules (tool.js hosts the live tools)
      tools/             playground.js · plot.js · tools.css: the live tools drawn inside an answer
      shared/            ui.js (helpers, controls) · port.js (Playgrounds saved before 0.3) · chart.js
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

### Revisions of uncommitted changes

**Update** (`codestudy.review.update` → `ReviewStore.addRevision` → `nextSnapshot`) snapshots the working tree again. The new
commit's parent is what it's compared with: the last snapshot. `revisions` gets it, `files` is the base against it, and
the review's next ref commit has it as a parent, so it's kept and pushed. With submodules, a submodule file that changes
for the first time is first added, as it was before, to copies of the last snapshot and of the base (`review.base` moves
to that copy). `carryMarks` keeps the reviewed changes whose hunk ids are still there. Comments keep their own revision;
`anchorIn` says where their lines are in a later one. The tree's Revisions rows choose what the file list shows; a single
revision's diff has `single=1` in its URIs, which turns change marks off.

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
  --session-id <new uuid> | --resume <uuid> | --no-session-persistence
  --strict-mcp-config --mcp-config <tmp>/mcp.json
  --system-prompt-file <tmp>/system.md
  --tools "Read,Grep,Glob"
  --allowedTools "mcp__codestudy__*,Read,Grep,Glob"
  --disallowedTools "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch"
  [--model <codestudy.claudeModel>]
```

`--tools` defines only those built-in tools. Without it Claude Code sends all ~30 tool definitions with every
request (about 36k tokens of context instead of about 9k, measured on a notebook cell), even though the forbidden
ones can't be used.

**Tokens.** Measured on a one-line question: 7.9k input tokens with Claude Code's own system prompt, 4.1k with ours in its
place (`--system-prompt-file`), about 1.6k more for the CodeStudy tools, 1.4k with no tools at all. So:
`AiRunRequest.noTools` leaves every tool out of a Playground or Plot that starts a conversation (its prompt outlines the
types it needs), and the prompts are kept short (`test/notebook.test.ts` and `test/language.test.ts` hold them to a size).

- The task prompt goes in on stdin; the working directory is the repository root.
- `mcp.json` declares one server, `codestudy`, started as VS Code's own runtime (`process.execPath`) with
  `ELECTRON_RUN_AS_NODE=1` running the bundled `dist/mcp.mjs --repo <root>`. Users don't need Node installed.
- `--strict-mcp-config` means the user's other MCP servers aren't loaded into these runs.
- **Review conversations are notebooks too.** `reviews/conversations.ts` keeps every question and answer about a review
  as a thread in it, and `openConversation` turns a saved thread back into cells (`fromComments`) without an AI run.
  `Thread.topic` (`review` or `review:<path>`) says what an AI review covers, so `findReviewConversation` finds it when
  the same thing is reviewed again. A reopened one starts a new AI conversation with the earlier cells sent along.
- **One conversation per notebook.** `AiRunRequest.conversation` starts a Claude Code session under a new id
  (`--session-id`) or continues the panel's (`--resume`); `AnswerPanel.conversation` holds the id in memory only, so a
  reopened notebook starts afresh. A cell that continues sends `followUpPrompt` (the question first, the cell type's
  guide, the length; the guide and the JSON format only until the conversation has had such a cell:
  `AnswerPanel.conversationKnows`), and `freshPrompt`
  (the full `cellPrompt` with the earlier cells summarised) when it starts one. If Claude Code answers "No
  conversation found", the runner retries once as a new conversation with the full prompt. Providers that don't
  continue (`continues: false`, LM Studio) always get the full prompt. Each cell keeps what was sent (`Cell.sent`),
  shown folded under it as "Sent to Claude" and left out of exports. A run with no conversation uses
  `--no-session-persistence`. Measured: a Math follow-up sends 751 characters instead of 3,395; the request's
  context is about the same size (~10k tokens: the conversation so far, mostly read from the prompt cache).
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

`ai/runner.ts` ties it together. `AiRunner.run(title, prompt, {panel?, cellType?, question?, structured?, changesReviews?})`
adds a cell to a notebook (a new one without `panel`), runs Claude, streams steps into the cell, puts the answer in
it (parsed into typed blocks when `structured`), and returns `{panel, cellId, ok, text, reply}`. For review commands it calls
`onReviewsChanged` as soon as Claude calls `add_comment`/`set_review_summary`, so comments appear while Claude is
still working.

## The notebook

The decisions behind it are in [ADR 0001](adr/0001-notebook-answers.md).

`ai/panel/answerPanel.ts` is a `WebviewPanel` with scripts enabled under a strict Content Security Policy:

```
default-src 'none'; style-src <webview> 'unsafe-inline'; font-src <webview>;
img-src <webview> https: data:; script-src 'nonce-<random>'; worker-src blob:
```

**Cells.** A notebook is a list of cells (`notebook/cells.ts`): `{id, type, question, status, output, usage}`. The
types are `chat`, `math`, `pseudo`, `uml` (labelled Diagram), `used`, `playground`, `plot`, and `review` (a review's
own run; not offered in the input box). New cells always go at the end. The page posts `run` with a type and a
question; `wireNotebook` (set on every new or reopened panel through `runner.onPanel`) makes `panel.onRun` call
`runCell` in `notebook/commands.ts`:

- **Playground and Plot** go to `runPlayground`/`runPlot` with the pinned code (without pinned code the cell says
  what to do instead). The cell ends as an intro text block and a `tool` block.
- **Every other type** builds `cellPrompt()` (`notebook/prompts.ts`, pure): the cell type and its guidance, the
  pinned code or the review, a summary of the cells so far (`history()`, the last 4,000 characters), the length
  rule, and `FORMAT`: reply with one JSON block `{"blocks": [...], "proposals": {type: [questions]}, "focus": ...}`.
  `focus` (the code the answer is about) is asked for only when nothing is pinned; `pinFocus` then pins it.

**Typed blocks** (`notebook/blocks.ts`, pure): `answer`, `points` (text, why, ref), `flow` (steps), `formula` (LaTeX
and a symbol table), `diagram` (Mermaid), `code`, `findings` (severity high/medium/low), `table`, `details`,
`question` (with up to four reply options), `text` (Markdown) and `tool`. `parseReply` reads bare JSON or the last
```json block, drops unknown blocks, caps list lengths and the proposals; anything else becomes one `text` block,
so nothing is lost. Runs that aren't cells of this format (reviews, Why, Ask about a review) end as a `text` block
too.

**References** (`notebook/refs.ts`): every `ref` goes through `resolvePath(root, written)` in `ai/citations.ts`
(exact path, else the shortest `findFiles` match of its suffix). `:238` takes the file of the ref before it;
references to files that don't exist are dropped.

**Drawing.** `notebook/render.ts` turns blocks into HTML in the extension host: strings escaped, Markdown through
`markdown-it` (`html: false`) with `@vscode/markdown-it-katex`, references as `<a class="cite chip" data-open>`,
reply options as `<button class="reply" data-reply>`. A `text` block is split by `panel/blocks.ts` into its own
text, formula, diagram and code blocks. Every block gets a key (`cellId:kind:hash:n`). Updates are batched (100 ms)
and posted as one `update`: the cells (with labels, steps while running, blocks), the cell types, the proposals
(defaults until the first answer), the pinned code, the tools, usage and status.

**The page** (`webview/answer.js`, `notebook.css`): the cells, each an In line (number, type, question, fold and
delete buttons) and an Out part, then the input box (type chips, proposals, the question; `/type` at the start of
the question picks the type). It keeps every cell's and block's element while its key is unchanged, so diagrams
aren't redrawn, folded cells stay folded and live tools keep running. `webview/blocks/registry.js` draws each block
through the module registered for its kind, which adds its hover toolbar; Mermaid draws new diagrams (`strict`,
dark or light theme) and the page reports how many are drawn.

- KaTeX CSS and fonts and Mermaid are served from `dist/katex` and `dist/mermaid` (the only `localResourceRoots`).
- **Token usage.** Claude Code's result message carries `usage` (uncached input, cache read, cache write, output) and
  `total_cost_usd`; `claudeStream.ts` parses them into an `AiUsage`, the runner records them per cell, and
  `panel/usage.ts` (pure, unit-tested) formats the header badge and the per-cell table with a total.
- **Close-up view** (`webview/zoom.js`): clicking a drawn diagram or a `.katex-display` clones it into a full-screen
  overlay with CSS-transform zoom and pan. The clone keeps its id, because Mermaid scopes each diagram's styles and
  arrow markers to it.
- **Adding a block kind:** add it to `TypedBlock` and `readBlock` in `notebook/blocks.ts`, its Markdown in
  `blockMarkdown`, its HTML in `notebook/render.ts`, and describe it in `FORMAT`. For new page behaviour add
  `webview/blocks/<kind>.js` calling `CodeStudyBlocks.register(kind, { tools, decorate })` and list it in
  `BLOCK_SCRIPTS` in `answerPanel.ts`.
- **Accent colour.** The pages use CSS variables `--cs-a`, `--cs-b` (gradient) and `--cs-solid`. `currentAccent()` in
  `ai/settings.ts` maps `codestudy.ui.accentColor` to them; the panel sends them with every update, and when they
  change the page asks its live tools to redraw.
- **Export** (`panel/exportFormats.ts` pure and unit-tested, `panel/exportSession.ts` the dialogs and file writes):
  the panel asks the page to `collect` the notebook as drawn (HTML with inline SVG diagrams, without buttons, every
  cell unfolded, live tools replaced by their written summary, each SVG on its own, and the theme), then writes
  Markdown (`notebookMarkdown` plus a usage table), a standalone HTML page (KaTeX stylesheet of the bundled version
  from a CDN, injected at build time as `__KATEX_VERSION__`) or one `.svg` per diagram.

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

`highlight(editor, range)` selects the range, reveals it, and flashes a whole-line teal decoration for 2.5 s.

Explain's scope rules (`pickTarget()` in `ai/explain/commands.ts`):

| Situation | Scope |
|---|---|
| Selection within one line | `line` |
| Selection over several lines | `selection` (trimmed to whole lines) |
| No selection, **Explain with Claude** | `method`, else `class`, else `line` |
| **Explain This Method/Class** | that kind, or a message if there's none |
| **Explain This Line** | `line` |

Every scope opens a notebook with the code pinned and a first 💬 Chat cell asking what it does.

## Prompts

Prompts live next to their feature (`ai/<feature>/prompts.ts`); the system prompt is `ai/systemPrompt.ts`, which is appended to Claude Code's own and says: there's no chat, the final message is
shown as markdown, use `$` math, get facts from tools and say when something couldn't be verified, cite
`path:line`, don't edit files, no preamble.

| Prompt | Used by | Shape |
|---|---|---|
| `reviewPrompt(id, fileCount)` | Review with Claude | read diffs (or pick 15–25 files when over 40), comment only on real issues, write the summary: What changed / Risks / Where to look first |
| `reviewFilePrompt(id, path)` | Review This File | one file's diff and context, comments on that file, no summary |
| `cellPrompt({type, question, pinned, reviewId, history, length})` | every notebook cell but Playground and Plot | see [The notebook](#the-notebook) |
| `askPrompt(id, question)` | Ask | free question about a review |

Code over 12,000 characters isn't inlined; the prompt gives the range and Claude reads it.

**Response length.** `codestudy.ai.responseLength` (`brief` | `short` | `normal` | `detailed`) is read by
`currentLength()` in `ai/settings.ts` on every run. `run()` appends `lengthRule(length)` to a plain task prompt (nothing
for `normal`); a cell's prompt has a cap on list lengths instead (Brief: at most 3 items, Detailed: up to 8). The
notebook's **Length** slider writes the same setting through `setLength()`, and every open panel
redraws its slider when the setting changes.

## The simulator: Examples & Playground, and the Plotter

Both tools run the repository's **real source text** in CodeStudy's own interpreter. The AI writes a *setup*, nothing else.

**The interpreter** (`ai/playground/sim/`, pure TypeScript, bundled twice: in the extension, and as `dist/sim.js` for the
page, global `CodeStudySim`):
- `lexer.ts` splits source into tokens and applies macros and `#if`; `parser.ts` reads C-family declarations leniently
  (what it can't read is skipped until something needs it) and parses a function's body at its first call.
- `interp.ts` walks the tree. Values live in `Cell`s, so references, pointers and `(float*)&v` behave. `SEMANTICS` in
  `values.ts` says what differs per language: integer sizes and overflow, what division does, whether structs are copied,
  what reading out of bounds does. Unknown things throw `Unsupported` with the missing names, never a guess.
- Only the studied lines are steps; what they call runs without them. A step is a line about to run: the variables then, a `note` of what it evaluates to, and `warn` for language effects.
  Limits: 1,500 steps, 1 s per run. Reading the code is cached per `sources` array, so a slider costs only the run.
- `test/sim.test.ts` compares it with recorded output of the same programs compiled with clang
  (`test/fixtures/sim-cpp.json`) and with JavaScript run by node.

**The setup** (`readSetup`): one code block with stand-ins, a `run(…)` whose parameters are the inputs, and comment lines:
`// title:`, `// range: speed 0..300 step 5 km/h`, `// example: Name | what | args`,
`// plot: Title | why | x -> y, z | compare`, `// note:`, and `// returns: name | value` (Playground): a call to `name` in the
studied lines isn't run but gives that expression (`Interp.suggested`), which may use its parameters and run's inputs. Languages outside the C family are translated by the AI to
C++-like code whose lines end in `//@N`, the original line; the semantics stay the original language's.

**Building one** (`runSim.ts`):
1. `studiedSource()` takes the selected code with its file; `usedDefinitions()` outlines the classes it uses, so the prompt
   has what the AI would otherwise search for.
2. The AI answers with a setup. `buildSimulation()` runs every example; a missing name is looked up with `git grep`
   (`finder.ts`, at the review's revision if there is one), its file loaded, and the run repeated. A built-in or a base class
   that stood in for something is replaced by the repository's own when it has one.
3. If it still fails, `runner.run`'s `check` sends the exact error back once, in the same cell.
4. `prune()` keeps only the declarations and methods the run can reach, if the results stay identical, and `simSpec()` makes
   the spec that is saved with the session: the sources, setup, inputs, examples with their results, plots and notes.

- **Live tools in the answer.** `addTool()` stores the tool (kind, label, spec, code, written summary) in the panel's
  `ToolHost` (`panel/toolHost.ts`) and appends a marker line, `<!-- codestudy-tool N -->`, to the answer's markdown.
  `blocks.ts` turns a marker that is a paragraph of its own into a `tool` block; answers render without raw HTML, so
  an AI can't fake one (it shows as text, and a number with no tool behind it draws nothing). The page gets the
  tools' specs with every update; `webview/blocks/tool.js` mounts `window.CodeStudyTools[kind]` (`tools/playground.js`
  or `tools/plot.js`) into the block. Each tool builds its own DOM and looks everything up inside its root, so several
  can share the page. Tools post `toolState` (what they show, for the tests), `toolStep` and `toolStepOff`
  (stepping in the editor) with their number; the extension sends `toolCall` messages to drive them in the tests. The tools
  are saved with the study session (`meta.tools`), so a reopened session has them live again. Exports replace each
  marker with the tool's written summary (Markdown) or its rendered summary (web page), and unfold every section.

**Examples & Playground** (`webview/tools/playground.js`) loads the first example, runs it and shows the line's note,
warnings and variables. Moves: Step, Back, Stop. Specs saved before 0.3 have `code`, a JavaScript port by the AI, which
`webview/shared/port.js` runs in a Web Worker without DOM or network.
Stepping happens only in the editor: once the user steps, each step is posted to the extension (`ToolHost` keeps
one stepper per tool, and only the one stepped last decorates; Stop posts `toolStepOff`) and `editorStepper.ts`
queues the draws (so the file opens once and a late step can't undo a clear) and decorates the real
file: the visible editor showing it (a working-tree file or a review diff of that path), else the working-tree file
opened beside, with a whole-line highlight, a gutter arrow (`media/step.svg`), and `after` text for the values.
`movedBy` (`snapshot.ts`) finds the code when lines were added or removed above it; if the code itself changed, nothing is opened.
Opening a saved notebook builds its Playgrounds again from their setup, without the AI, if every example stops (`rebuild.ts`).

**Plotter** (`webview/tools/plot.js`). `simSpec` keeps plots of a number input against number results, with an optional
boolean or enum input to compare; an answer with none is sent back. Nothing is drawn until the user picks one. It samples
120 points of `x` per compared value (`simulateMany`, no steps recorded, 3 s at most), the other inputs at their sliders,
and draws them with `shared/chart.js`.

Entry points: Playground and Plot cells (`notebook/commands.ts`'s `runCell` routes them to `runPlayground` and
`runPlot`, with the cell's question as the request when it isn't the default one), and **Examples & Playground with Claude** / **Plot with Claude**
(`codestudy.claude.playground`, `codestudy.claude.plot`), which use `explain/target.ts`'s `selectCode("auto")` and
refuse a single line.

## Study sessions

`src/sessions/`. Every finished AI run saves its notebook as a study session: `AiRunner.saveSession()` after each
successful run, and when a cell is deleted. `AnswerPanel.toSession()` gives the session: the notebook as Markdown
(`notebookMarkdown`), plus details (id, title, kind, created/updated, AI, the pinned code, the live tools' specs,
token usage, and `notebook`: `{version: 2, cells, proposals}` with every cell's typed blocks).

- **Format** (`sessionFile.ts`, pure, unit-tested): one Markdown file per session. The first line is an HTML
  comment holding the details as JSON (with `--` escaped so it can't end the comment early); then `# title` and the
  answer, readable on GitHub or in any editor. Files are named `date-title-id.md`.
- **Store** (`sessionStore.ts`): the folder is `.codestudy/sessions` in the repository, or the workspace's private
  VS Code storage, per `codestudy.sessions.location`; it forgets its file index when the setting changes. It lists,
  loads, saves, updates (rename, trash) and deletes, and fires `onDidChange` so the sidebar redraws.
- **Reopening** (`codestudy.session.open` in `ai/index.ts`): `AiRunner.restore()` makes a notebook with the session's
  id, cells, tools and usage, without running the AI. A session saved before notebooks has no `notebook`; `fromLegacy`
  turns its Markdown into cells, one per `##` section (the type guessed from the heading), tool markers into tool
  blocks. A new cell runs the AI and updates the same file.

## Licence

MIT (`LICENSE`, also packed into the extension). CodeStudy is free for everyone; there's no licensing code.

## Testing

```bash
npm test               # unit tests: core, mcp, extension stream parser
npm run test:ext -w codestudy   # integration tests inside a real VS Code
```

**Unit tests** (vitest):
- core: creating each kind of review in a temporary repository, updates and history, push/fetch between two
  clones, file history, diffs, thread operations.
- mcp: spawns the built CLI and drives it with a real MCP client.
- core also: tracking, trash and permanent delete.
- vscode: the stream-json parser, the manifest (menu commands exist, provider twins, no `||` in menus, settings
  match the code), the simulator (against recorded clang output), and the
  Playground and Plot specs.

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
7. Explain opens a notebook with a typed Chat cell (references resolved, missing ones dropped, an ask-back question);
   Math, Diagram, Pseudocode and Where used cells, with the diagram really drawn; cells deleted; a reply that isn't
   JSON kept as text; token usage adds up; export writes Markdown, HTML and SVG; Examples & Playground loads its first example, records
   steps, goes to a step's line, recomputes when an input changes, and stops an endless loop; the Plotter draws its
   first suggestion (one curve per compared value) and switches to another; the method is found by braces and
   highlighted; a single line gets no buttons; response length reaches the prompt; Review This File comments without
   touching the summary; the "…with AI" twins work; LM Studio runs a local model with both kinds of tools.
8. The sidebar: the four folders and their counts; track, trash, restore; mark files reviewed and back; study
   sessions saved, reopened without running the AI, trashed and restored.
9. A missing Claude Code shows install help.

Claude is replaced by `test/fake-claude.cjs` (via `codestudy.claudePath`), which reads the prompt, connects to the
MCP server from the `--mcp-config` the extension wrote, makes real tool calls, prints stream-json, and logs its
arguments and prompt for the assertions. Hidden commands (`codestudy._renderedThreads`, `_treeRoots`,
`_reviewRows`, `_lastAnswer`, `_cellRun`, `_cellDelete`, `_exportAnswer`, `_playground`, `_playgroundSet`, `_playgroundStep`, `_plot`,
`_plotChoose`, `_sessions`…) let the suite see and drive the UI. `runTest.mjs` also starts a stand-in for
LM Studio's server.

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

- **Facts from tools, narration from Claude.** Call sites and history come from git and search; Claude is told
  to say when it couldn't verify something.
- **Claude can't change code.** No Bash, Edit, Write or web tools in CodeStudy runs; review changes go through MCP.
- **AI comments are suggestions** until a human accepts them.
- **No server.** Reviews live in git; Claude is the user's own.
- **Ask, then expand.** Explanations start with one paragraph and grow only in the directions the user asks for.
