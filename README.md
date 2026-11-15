<p align="center"><img src="packages/vscode/media/logo.png" width="96" alt=""></p>

# CodeStudy

Crucible-style code review for VS Code, with Claude on top.

Review a commit, a whole branch, or the full history of one file. Comment on lines, and let Claude review the
changes, explain any method or class (with math, examples, call sites and UML diagrams), and tell you why a line is
the way it is. Reviews are stored in your git repository; Claude is your own Claude Code.

## Features

- **Reviews as objects.** A commit, a branch (against its merge base) or a file's history, with side-by-side diffs
  between any two revisions.
- **Line comments.** Threads with replies, 📝 Note / ❓ Question / 🐞 Defect types, resolve and reopen.
- **Review with Claude.** Claude reads the diffs and history, comments on real problems, and writes a summary:
  what changed, the risks, where to look first. Its comments arrive as suggestions you accept or dismiss. Big
  branches: Claude picks the riskiest files, or you pick one file.
- **Explain with Claude.** On a selection, a method or a whole class (found and highlighted for you): one paragraph
  first, then buttons for 🧮 Math (LaTeX), 🧪 Examples with step-by-step traces, 📍 Where it's used, and 🧩 UML
  diagrams (Mermaid). A single line gets a short explanation.
- **Why is this line like this?** Claude follows blame and commit history, and the review discussions that covered
  those commits.
- **Review-aware blame.** Who changed a line, in which commit, and which review covered it.
- **Git-native.** Reviews live in `refs/codestudy/reviews/*` and sync with push and fetch. No server, no account.
- **Use it from your own Claude chat.** An MCP server gives Claude Code or Claude Desktop the same review tools.
- **Safe by design.** CodeStudy's Claude runs can read your code and history and write review comments, but can't
  edit files, run commands or go online.

## Get started

1. Build and install the extension:
   ```bash
   npm install
   npm run build
   npm run package -w codestudy
   code --install-extension packages/vscode/codestudy.vsix
   ```
2. For the Claude features, install Claude Code and sign in once (`claude`, then `/login`).
3. Open a git repository in VS Code, click the CodeStudy icon in the activity bar, and create a review.

## Documentation

- [User guide](docs/user-guide.md): everything the extension does and how to use it, settings, sharing reviews,
  MCP setup, troubleshooting.
- [Architecture](docs/architecture.md): how it works inside: storage format, MCP server, how Claude Code is run,
  the answer panel, tests.
- [Plan](docs/plan.md): roadmap.

## Repository layout

| Package | What it is |
|---|---|
| `packages/core` | Review engine: data model, git storage, diffs, blame |
| `packages/mcp` | MCP server (`codestudy-mcp`) |
| `packages/vscode` | The VS Code extension |

## Develop

```bash
npm install
npm run build
npm test                        # unit tests
npm run test:ext -w codestudy   # integration tests inside VS Code
```

Press F5 in VS Code ("Run CodeStudy extension") to start an Extension Development Host.

## License

[MIT](LICENSE)
