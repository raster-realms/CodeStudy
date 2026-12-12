# CodeStudy plan

The review tool is the product. AI understanding is layered on top, and the user brings their own Claude through MCP.
Facts (call sites, relationships, blame) come from analysis and git, never invented by the AI.

## Phase 0: groundwork (done)

- [x] Monorepo: `core`, `mcp`, `vscode` (TypeScript, npm workspaces, vitest, esbuild)
- [x] Experiment 1: reviews stored in git refs, synced between clones with push/fetch
- [x] Experiment 2: diff between any two revisions in VS Code via a virtual document scheme (tested inside VS Code)
- [x] Experiment 3: MCP server tested with a real stdio client: list/get reviews, diffs, files, blame, AI comments

## Phase 1: review core (weeks 1–4)

- [ ] Review states draft → open → summarized → closed; per-reviewer "read" marks (stored, no UI yet)
- [x] Comments through the VS Code Comments API: threads, replies, resolve, reopen, Note/Question/Defect
- [x] Show AI suggestions with accept/dismiss
- [ ] Re-anchoring comments after code changes (context hash already stored)
- [x] Revisions of uncommitted changes: Update, and a Revisions section to switch between them
- [ ] Playground as a debug session: VS Code's own call stack and variables, stepping into the methods it calls
- [ ] Blame (a basic version was removed for now, with everything built on it)
- [ ] Blame gutter/hover in the review diff

## Phase 2: Claude reviews (weeks 5–6) → public beta 0.1

- [x] Claude buttons run the user's own Claude Code headless, with the MCP server bundled in the extension
- [x] Review with Claude, Review This File, Ask about a review; large reviews pick their riskiest files
- [x] Explain (selection, method, class, line) with Math, Examples, Where it's used and UML sections on demand
- [ ] Why is this line like this? (removed for now: it needs blame)
- [ ] `.mcp.json` snippet command; `npx` package for the MCP server
- [ ] `review-changes` prompt polished on real branches (cargame)
- [ ] Check Anthropic's terms for products that run users' Claude Code subscriptions before selling
- [ ] Publish to the VS Code Marketplace and Open VSX

## Blame (spans phases 1–3)

1. **Review-aware blame**: each line shows its commit and the CodeStudy review that covered it
   (or "never reviewed"). Removed for now.
2. **Move-aware**: follows code moved or copied between files (`-M -C`), so refactors don't hide the original author.
3. **Ignore noise**: honour `.git-blame-ignore-revs` for formatting commits.
4. **Blame through history**: step back to the commit before a line changed ("blame the parent") from the diff view.
5. **"Why is this line like this?"**: Claude combines blame, commit messages, the review's comment threads
   and the diff of that commit into a short explanation. Facts come from git; Claude only narrates.
6. **Hotspots**: per file or class, how often and by how many people it changed (churn), shown on class pages.

## Phase 3: understanding (weeks 7–10)

- Language-server bridge (extension ↔ MCP) for call hierarchy, references, type hierarchy; tree-sitter fallback
- Method page: narration, KaTeX math, call sites, history and blame
- Class page: members, relationships grouped by kind, Mermaid class/sequence diagrams, clickable
- Explanations cached in `.codereview/` keyed by code hash, marked stale on change
- MCP: `get_method_context`, `get_class_context`, `get_class_graph`, `save_explanation`

## Phase 4: examples and architecture diff (weeks 11–14)

- Example cases list; AI-written traces (labelled), then real traces via the Debug Adapter Protocol (TS/Python first)
- Before/after class graph for a review, highlighting new dependencies

## Phase 5: launch and Pro (week 15+)

- Everything free and open source (MIT); support by donation
- Next: real traces, architecture diff, history views, team features
- Landing page, demo video, Show HN / r/vscode / r/gamedev; later a JetBrains plugin

## Known gaps in the current code

- Fetching reviews overwrites local ones (`+` refspec); merging divergent reviews is not done
- Renamed files: older revisions use the old path only for the base side of the diff
- Method/class detection without language support uses braces; braces in block comments can fool it
- Explanations aren't cached yet
