# CodeStudy

Crucible-style code review with AI understanding on top.

- **Reviews are objects**: a commit, a branch range, or a file's whole history, with threaded line comments and states.
- **Git-native**: reviews are stored in `refs/codestudy/reviews/*` inside your repo and sync with push/fetch. No server.
- **Bring your own Claude**: an MCP server lets Claude Code / Claude Desktop read reviews, diffs and blame, and leave comments.
- **Review-aware blame**: who wrote each line, in which commit, and which review covered it.

Coming next: method and class explanations (markdown, math, Mermaid UML), call sites, example cases with step-through traces, and before/after architecture diffs. See [docs/plan.md](docs/plan.md).

## Layout

| Package | What it is |
|---|---|
| `packages/core` | Review engine: data model, git storage, diffs, blame |
| `packages/mcp` | MCP server (`codestudy-mcp`) |
| `packages/vscode` | VS Code extension |

## Develop

```bash
npm install
npm run build
npm test
```

Press F5 in VS Code ("Run CodeStudy extension") to start an Extension Development Host. Open a git repository there and use the **CodeStudy Reviews** view in the Source Control sidebar, or the `CodeStudy:` commands.

## Use with Claude Code

After `npm run build`, from the repository you want to review:

```bash
claude mcp add codestudy -- node C:/path/to/codestudy/packages/mcp/dist/cli.js
```

Then ask Claude to "review CodeStudy review cr-xxxx", or use the `review-changes` prompt.

Review refs are not fetched by a plain `git clone`. Share them with:

```bash
git push origin "refs/codestudy/reviews/*:refs/codestudy/reviews/*"
git fetch origin "+refs/codestudy/reviews/*:refs/codestudy/reviews/*"
```
