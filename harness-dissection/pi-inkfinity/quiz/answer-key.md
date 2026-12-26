# Answer key + marking guide (teacher only — do not show the student)

Grade each question 0..full. Award partial credit for a correct idea in weaker words. A student
who runs the commands and reasons from real output scores higher than one who paraphrases the docs.

## Section A — Orientation (10)
- **A1 (4)** `cd render && node --test` → **17 pass, 0 fail** (4). Command shown but wrong count: 2.
- **A2 (3)** e.g. `bash render/view.sh ../mcp-cli/mcp-cli.excalidraw /tmp/mcp.png --width 1600`
  (or `node render/render.mjs … .svg` then rsvg-convert). Any working command that produces a PNG: 3.
- **A3 (3)** **connect** (initialize + open as an agent) · **subscribe** (`resources/subscribe` to
  `draw://boards/<board>/inbox`) · **wake** (hold the GET event stream; a Send arrives as
  `notifications/resources/updated` and/or `notifications/claude/channel`).

## Section B — Vocabulary (20, 4 each)
- **B1 instance** — the set of parts on the board carrying one `customData.widget.id`; one drawn widget.
- **B2 definition** — the widget's body in a skill (`widgets/<widget>.json`): schema + parts + cases.
- **B3 role** — a semantic name (service, data, healthy, error, note, async, assumed) that maps to a
  theme token instead of a stored colour.
- **B4 lane** — a dashed frame owned by one agent, so several agents can draw without overdrawing.
- **B5 `literalColor`** — keep the stored colour under every theme; skip the re-ink.

## Section C — Reading comprehension (30)
- **C1 (6)** L0 scene (flat `elements[]` + appState) · L1 semantic (instances, definitions, frames,
  lanes, roles, portals, links) · L2 transform (pure functions) · L3 consumers (renderer, clone, mod,
  links). 1.5 each.
- **C2 (8)** index (elements → Instances) · bind (Instance × Definition → bound/drift/gap) · paint
  (element × theme → stroke/fill) · structure (scene → frames/lanes/portals/links) · plan (bound ×
  elements → render plan). 1.6 each; order matters.
- **C3 (6)** `resolvePaint` returns the final `{stroke, fill}`, in this precedence: a **role** maps to
  its theme token; else **literalColor** keeps the stored colour; else the stored colour is **re-inked**
  when the canvas is dark.
- **C4 (5)** `invert(93%) hue-rotate(180deg)`; `#1e1e1e` → **`#d3d3d3`** (a grey stays grey).
- **C5 (5)** stored colours are canvas-relative: Inkfinity re-inks them per theme, with roles and
  `literalColor` as overrides. Without the resolve step an offline render shows the wrong colours on a
  dark board (which is why the side-by-side would not match).

## Section D — Lab practical (20)
- **D1 (8)** groups elements by `customData.widget.id` (the id is `<widgetId>-<part>`); **merges** the
  `values` the parts carry (later part wins, `null` deletes); the **box** is the union of the parts'
  bounds.
- **D2 (6)** `bindDefinition` matches an instance to its definition by widget name and reports the
  bound definition, a **drift** (drawn version ≠ definition version) and a **gap** (no definition).
  They matter because a widget is upgraded by its *definition*, not by its drawn parts.
- **D3 (6)** 102 of the 293 instances were drawn at a version whose definition has since changed — so
  their parts may be stale vs the current definition, and a redraw from the definition would differ.

## Section E — Applied / transfer (20)
- **E1 (10)** bind reports `drift: drawn v2, definition v3`. On redraw the v3 definition is used with
  the instance's values, so the **new slot appears** (empty/default). A script holding a link should
  **re-POST `values`** (the definition is the source of truth) rather than patch the parts. 3/人到 for
  each of report / redraw / script duty.
- **E2 (10)** Either route, with two real reasons and one honest cost. (b) git clone: same bytes the
  MCP serves, one pull for all skills, offline, versioned history; cost: a token to clone and staleness
  unless pulled. (a) MCP fetch: no extra credential beyond the session, always current; cost: N
  round-trips and no history. 3 for the pick, 4 for reasons, 3 for the cost.

## Grade bands
- **90–100** understands it; could extend it.
- **70–89** solid, minor gaps.
- **50–69** surface; would need a second pass.
- **<50** did not engage the material.
