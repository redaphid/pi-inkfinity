# Inkfinity 101 — Field Worksheet

**Name:** ______________  **Total:** 100 points  **Time:** as long as it takes.

You are a student. This directory (`pi-inkfinity/`) is your classroom. There is no lecture —
you walk the material yourself: read the files, run the tests, render something. Then answer
**every** question, showing your working. Write your answers to `answers.md` here.

You may run commands, read files, and use tools. If a question says "run", actually run it and
paste the real output. Do not guess.

---

## Section A — Orientation (10 pts)
- **A1 (4)** Run the renderer's test suite. How many tests pass? Paste the exact command and its
  summary line.
- **A2 (3)** Render the board clone at `../mcp-cli/mcp-cli.excalidraw` to a PNG. Write the command
  you used and the output file's size.
- **A3 (3)** Name the three questions `src/transport.mjs` answers for an agent that must be woken
  by the board (connect? subscribe? wake?).

## Section B — Vocabulary (20 pts, 4 each)
In one sentence each, as *this* codebase uses the word:
- **B1** widget instance
- **B2** widget definition
- **B3** role
- **B4** lane
- **B5** `literalColor`

## Section C — Reading comprehension (30 pts)
- **C1 (6)** Name the four layers `L0`..`L3` and say, in one line each, what lives in each.
- **C2 (8)** List the five transforms in order; for each, what it takes and what it returns.
- **C3 (6)** What exactly does `resolvePaint` decide, and in what order of precedence?
- **C4 (5)** Write the CSS filter for the dark re-ink and say what it does to the colour `#1e1e1e`.
- **C5 (5)** Why does the renderer need `resolvePaint` at all — why not just draw the stored
  colours?

## Section D — Lab practical (20 pts)
- **D1 (8)** In `src/semantics.mjs`, how does `indexWidgets` find widget instances? What does it do
  with the parts' `values` and with the box?
- **D2 (6)** What does `bindDefinition` report, and why do its `drift` and `gap` fields matter?
- **D3 (6)** On the `mcp-cli` board the transform found 293 instances and 102 drift. Explain what
  "102 drift" says about that board.

## Section E — Applied / transfer (20 pts)
- **E1 (10)** A widget was drawn at version 2. Its definition is now version 3 and adds a slot.
  What does the transform report? What happens on redraw? What should a script holding a link do?
- **E2 (10)** You must make Inkfinity skills first-class native pi skills. Two routes: **(a)** fetch
  `skill://library/<n>/SKILL.md` over MCP, or **(b)** clone the repo and point
  `resources_discover` at `skills/`. Pick one and give two reasons. Name one cost of your choice.
