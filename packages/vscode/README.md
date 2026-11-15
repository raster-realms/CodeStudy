# CodeStudy

Crucible-style code review for VS Code, with Claude on top.

- **Review** a commit, a branch, or a file's whole history, with side-by-side diffs and line comment threads.
- **Review with Claude**: Claude comments on real problems and summarises the change. Its comments are suggestions
  you accept or dismiss.
- **Explain with Claude**: right-click a method, class or selection. One paragraph first, then 🧮 Math,
  🧪 Examples, 📍 Where it's used and 🧩 UML diagram on demand.
- **Why is this line like this?** and **Blame This Line**, aware of which review covered each commit.
- Reviews are stored in git (`refs/codestudy/reviews/*`) and sync with push and fetch.

## Getting started

1. Open a git repository and click the CodeStudy icon in the activity bar.
2. Click **＋ New Review** and pick a branch, a commit or a file's history.
3. Click a file to see its diff; hover the gutter to comment.
4. For the Claude features, install Claude Code and sign in once (`claude`, then `/login`). If `claude` isn't on
   your PATH, set **CodeStudy: Claude Path**.

CodeStudy runs your own Claude Code with read-only access to your repository plus the review tools. It can't edit
files, run commands or browse the web.

The full user guide is in the repository's `docs/user-guide.md`.
