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
  mcp/      @codestudy/mcp: MCP server (server.ts) and CLI (cli.ts)
  vscode/   codestudy: the extension
    src/
      extension.ts       activation, sidebar tree, diff documents, review creation, blame
      comments.ts        Comments API controller: render threads, handle comment actions
      uris.ts            codestudy: URI format
      claude/
        commands.ts      Claude commands: review, review file, explain, why line, ask
        runner.ts        spawns Claude Code and parses its stream
        stream.ts        stream-json event parser, human-readable step names
        prompts.ts       system prompt and task prompts
        panel.ts         answer panel webview (markdown, KaTeX, Mermaid, buttons)
        scope.ts         finds the enclosing method/class; highlights it
    test/                integration tests run inside VS Code, plus a fake Claude
    media/               icons
    build.mjs            esbuild bundling + copying KaTeX and Mermaid assets
docs/
```

npm workspaces; TypeScript (NodeNext, strict); vitest for unit tests; esbuild for the extension bundle.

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

Step 4 is a compare-and-swap. `ReviewStore.update(id, mutate, message)` loads, applies `mutate`, and retries if
another writer (the MCP server in another process, a fetch) moved the ref in between. This is what lets the
extension and Claude's MCP server write the same review safely.

If no git identity is configured, saves fall back to a CodeStudy identity through `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.

Nothing here touches branches, the index or the working tree. Sync uses explicit refspecs (`push`/`fetch` in the
store, or by hand; see the user guide). Fetch currently uses a `+` refspec, which overwrites; merging divergent
reviews is future work.

## The MCP server

`packages/mcp/src/server.ts` builds an `McpServer` (`@modelcontextprotocol/sdk`, zod schemas) for one repository.
`cli.ts` takes `--repo <path>` (default: current directory), resolves the git top level and serves over stdio.

| Tool | Notes |
|---|---|
| `list_reviews` | read-only |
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

A `TreeDataProvider` in its own activity bar container (`codestudy`), view `codestudy.reviews`. Roots are reviews
(`contextValue = "review"`), children are files (`"file"`). Icons are `ThemeIcon`s with chart colours chosen by
review status. `viewsWelcome` provides the create buttons for an empty repository.

### Comments

`comments.ts` owns a `CommentController` (`codestudy`).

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

## Running Claude Code

`claude/runner.ts` runs the user's Claude Code headless for every Claude command:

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

`claude/stream.ts` parses stream-json lines into events:

| Event | From |
|---|---|
| `init` | the system init message; carries whether the `codestudy` MCP server connected |
| `tool` | an assistant `tool_use` block; `describeTool` turns it into a step like "Reading diff of car.ts" |
| `toolError` | a `tool_result` with `is_error` |
| `text` | assistant text (kept as a fallback answer) |
| `result` | the final result: ok/error, text, duration |

`claude/commands.ts` ties it together. `run(title, prompt, {panel?, changesReviews?})` creates a panel (or appends
to an existing one), runs Claude, streams steps into it, and returns `{panel, ok}`. For review commands it calls
`onReviewsChanged` as soon as Claude calls `add_comment`/`set_review_summary`, so comments appear while Claude is
still working.

## The answer panel

`claude/panel.ts` is a `WebviewPanel` with scripts enabled under a strict Content Security Policy:

```
default-src 'none'; style-src <webview> 'unsafe-inline'; font-src <webview>;
img-src <webview> https: data:; script-src 'nonce-<random>'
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

## Finding the method or class to explain

`claude/scope.ts`, `enclosingBlock(doc, position, "method" | "class")`:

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

Explain's scope rules (`explain()` in `commands.ts`):

| Situation | Scope |
|---|---|
| Selection within one line | `line` |
| Selection over several lines | `selection` (trimmed to whole lines) |
| No selection, **Explain with Claude** | `method`, else `class`, else `line` |
| **Explain This Method/Class** | that kind, or a message if there's none |
| **Explain This Line** | `line` |

`line` gets one short paragraph and no buttons. Other scopes get one paragraph, then the four section buttons.

## Prompts

`claude/prompts.ts`. The system prompt (appended to Claude Code's own) says: there's no chat, the final message is
shown as markdown, use `$` math, get facts from tools and say when something couldn't be verified, cite
`path:line`, don't edit files, no preamble.

| Prompt | Used by | Shape |
|---|---|---|
| `reviewPrompt(id, fileCount)` | Review with Claude | read diffs (or pick 15–25 files when over 40), comment only on real issues, write the summary: What changed / Risks / Where to look first |
| `reviewFilePrompt(id, path)` | Review This File | one file's diff and context, comments on that file, no summary |
| `explainPrompt(selection)` | Explain | one paragraph (line: 2–4 sentences; otherwise 3–5) |
| `explainSectionPrompt(selection, id)` | section buttons | `math`, `examples`, `used`, `uml` (class diagram for classes, sequence diagram otherwise) |
| `whyLinePrompt(path, line, text, rev)` | Why is this line | blame → commit → follow moves → review comments |
| `askPrompt(id, question)` | Ask | free question about a review |

Code over 12,000 characters isn't inlined; the prompt gives the range and Claude reads it.

## Testing

```bash
npm test               # unit tests: core, mcp, extension stream parser
npm run test:ext -w codestudy   # integration tests inside a real VS Code
```

**Unit tests** (vitest):
- core: creating each kind of review in a temporary repository, updates and history, push/fetch between two
  clones, file history, diffs, blame, thread operations.
- mcp: spawns the built CLI and drives it with a real MCP client.
- vscode: the stream-json parser.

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
7. Explain: one paragraph, section buttons; Math and UML append sections and the diagram really draws; the method is
   found by braces and highlighted; a single line gets no buttons; Review This File comments without touching the
   summary.
8. A missing Claude Code shows install help.

Claude is replaced by `test/fake-claude.cjs` (via `codestudy.claudePath`), which reads the prompt, connects to the
MCP server from the `--mcp-config` the extension wrote, makes real tool calls, prints stream-json, and logs its
arguments and prompt for the assertions. Hidden commands `codestudy._renderedThreads`, `codestudy._lastAnswer` and
`codestudy._answerAction` let the suite see and drive the UI.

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
