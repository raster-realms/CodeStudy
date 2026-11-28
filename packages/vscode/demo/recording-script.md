# Recording script: the README video and GIFs

## Setup (once)

1. Copy `examples/` somewhere (e.g. `C:\demo`), then in that folder: `git init`, `git add .`, `git commit -m Examples`.
2. Optional, to skip waiting for Claude in scenes 3 and 4: copy `packages/vscode/demo/sessions/` into the copy as
   `.codestudy/sessions/` (the saved Playground and Plot sessions).
3. Open the folder in VS Code. Dark theme, window maximized, editor font about 15, minimap off. Close the panel
   (Ctrl+J) and any other editors. Turn on Windows **Do not disturb** so no notifications pop up.
4. For the review scene, make a second commit: in `spring.ts` change `if (zeta >= 1) {` to `if (zeta > 0.98) {`
   and commit it.

Keep each scene to 15–30 seconds; move the mouse slowly, pause a second after each click.

## 1. Review a commit (about 25 s)

1. Click the **CodeStudy** icon in the activity bar.
2. **＋ New Review** → **Commit** → the `zeta > 0.98` commit.
3. Expand the review, click `spring.ts`: the side-by-side diff opens.
4. Click the `+` in the gutter on the changed line, type a question, choose ❓ **Question**, save.
5. Optional: ✨ **Review with Claude** on the review, and show its AI suggestion arriving; **Accept** it.

## 2. Explain (about 30 s, time-lapse the waiting)

1. Open `search.ts`, click inside `binarySearch`.
2. Right-click → **💡 Explain with Claude**. The method is highlighted; the steps run; one paragraph appears.
3. Click **🧮 Math**: the panel scrolls to it. Then **📝 Pseudocode**.
4. Click the **Math** title to fold it; type "why >>> 1?" into the Math section's prompt and press **Ask**.

## 3. Examples & Playground (about 30 s)

1. Open `sorting.ts`. Either right-click inside `insertionSort` → **🧪 Examples & Playground with Claude**, or open the
   saved session from **📚 Study sessions**.
2. Click the **Reversed** example card, then change the Items box to `4, 3, 2, 1`.
3. Press **Step Into** until the editor's highlight moves into `insertAt`; show the values after the lines and the
   call stack (`insertAt ← insertionSort`).
4. **Step Out**, then **Step Over** twice, then put the cursor on line 17 in the editor and press **Run to Cursor**.
5. **Stop**: the editor clears.

## 4. Plot (about 20 s)

1. Open `spring.ts`. Right-click inside `springPosition` → **📈 Plot with Claude**, or open the saved session.
2. Point at the suggestions (nothing is drawn yet), then click **Position over time**.
3. Hover the chart for the crosshair. Click **📌 Keep curve**, then drag **Damping** slowly from low to high.

## 5. Study sessions and sections (about 15 s)

1. In the side bar, open **📚 Study sessions**: click the explanation from scene 2. It reopens instantly.
2. Fold and unfold a section; click **Export…** → **Markdown**.

## Making the GIFs

Cut each scene from the video and export at about 1000 px wide, 10–12 fps. Speed up the AI waits 3–4×. Keep each
GIF under about 5 MB (GitHub shows up to 10 MB). Put them in `docs/media/` and swap them in for the screenshots in
the README.
