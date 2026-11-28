# ADR 0001: Answers are notebooks of typed cells

- **Status:** accepted
- **Date:** 2026-11-27

## Context

AI answers were free Markdown that the AI laid out as it liked, then split into sections by their headings. On real
use (a question about the car model and drifting in a racing game) this gave:

- **Essays.** About 6,000 characters in one stream, with long nested bullets. Hard to find the one thing you came for.
- **Noisy, broken references.** A `path:line` after nearly every clause, often shorthand (`:238`) or a bare file
  name, so many links didn't open.
- **A different layout every time.** Each answer invented its own headings, so there was nothing to learn.
- **No hierarchy.** Key insights looked the same as cosmetic details.
- **Three overlapping ways to continue:** a Chat section, section buttons (Math, UML…), and a prompt box in every
  section.

## Decision

1. **A study session is a notebook, in the style of Mathematica.** A list of cells: your question with its type
   (`In [n]`), and the answer below it (`Out [n]`). Cells can be edited and run again (the output is replaced in
   place), inserted anywhere, moved, folded and deleted.
2. **The cell type says what kind of answer you want:** Chat, Math, Pseudocode, Diagram, Where used, Playground, Plot
   (and Review, for review answers). You pick it in the input box, or type `/math` and so on.
3. **Proposals per cell type.** Every answer also returns up to 3 proposed next questions for each type, from what it
   just found. Picking a type shows them; one click asks. No extra AI run is needed.
4. **Typed blocks.** The AI answers notebook cells in JSON, as a list of blocks from a fixed catalog: answer, points,
   flow, formula, diagram, code, findings, table, details. CodeStudy checks them and draws each type the same way
   every time. The cell type decides which blocks are used and how many (the response length caps the items).
   Anything that isn't valid JSON is kept as plain text, so nothing is lost.
5. **References are data, checked by CodeStudy.** Each item carries its own `path:line`, shown as a chip at the end
   of the line. Before showing, CodeStudy resolves it to a real file (full path, shorthand expanded, file name
   searched), and drops what it can't find. Every chip opens.
6. **Pinned code.** A notebook is about one piece of code: the explained method, the selection, or the code the
   first answer names. Every cell, Playground and Plot included, works on it.
7. **Free-text answers stay possible.** Review with Claude and Why keep their Markdown answers, as one text cell;
   follow-up cells in those notebooks are typed.

## Consequences

- Answers are shorter, consistent and scannable, and cost fewer output tokens.
- The panel, session files and tests change: a session stores its cells (with their blocks) in its metadata, and its
  Markdown body is the notebook written out, which also serves as the Markdown export.
- Older sessions open as notebooks: each section becomes a cell of the matching type, its text a text block.
- The AI must follow a JSON format. Replies that don't are shown as text, and the reply parser is tested on real
  shapes.
- Section buttons, per-section prompts, "Make it live" and the Chat section are removed: cells replace them all.
