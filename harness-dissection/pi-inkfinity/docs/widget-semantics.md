# Widget semantics — architecture

Excalidraw stores a flat bag of elements. Inkfinity layers meaning on top of it: an element is a
*part of a widget*, a widget is *an instance of a definition*, a shape has a *role*, a frame is a
*step or a lane*, a link is *an action*. Nothing in the Excalidraw file says any of that directly;
it is spread across `customData.widget`, `frameId`, `groupIds`, `link`, the board theme, and the
skills' widget definitions. **The semantic layer recovers it**, so the renderer draws what the
board means, the clone exposes it as data, and the mod can act on it.

## What the raw data gives us (measured on `mcp-cli`)

- `customData.widget = { widget, version, id, part, values? }` on each part; element id is
  `<widgetId>-<part>` (`at-g0-dis1` → widget `at-g0`, part `dis1`).
- `customData.literalColor: true` on 2950 parts — keep the stored colour under any theme.
- Definitions live in skills: `skills/<n>/widgets/<widget>.json` (`schema`, `parts`, `set`, `by`,
  `when`). An instance names its `widget` + `version`; the board's or library's skill holds the body.
- Theme is tokens (`color.canvas/ink/accent/palette/note/noteInk`), dark here. A dark canvas re-inks
  stored colours (`invert(93%) hue-rotate(180deg)`); roles bypass that; `literalColor` too.
- Frames, lanes, portals, links, sends are separate conventions on the same elements.

## Layers

```
  L0  SCENE        elements[] + appState + files            (Excalidraw, flat)
  L1  SEMANTIC     Instance · Definition · Frame · Lane ·   (recovered, typed)
                   Role · Portal · Link · Send
  L2  TRANSFORM    scene -> model -> render plan            (pure functions)
  L3  CONSUMERS    renderer · clone · mod · script links
```

### L1 — the semantic model

| entity | recovered from | key fields |
| --- | --- | --- |
| **Instance** | `customData.widget` grouped by `id` | `{ id, widget, version, values, parts[], box, roles, literal }` |
| **Definition** | `skills/*/widgets/<widget>.json` | `{ widget, version, schema, parts, set, by, when }` |
| **Frame** | `type:"frame"`, children via `frameId` | `{ id, name, box, children[] }` |
| **Lane** | a frame whose children carry a lane handle / prefix | `{ name, frame, agent, status }` |
| **Paint** | stored colour + `role` + `literalColor` + theme | `{ stroke, fill }` resolved |
| **Portal / Link / Send** | `portal` field, `link`, `customData` | `{ from, to }`, `{ href }`, `{ id, from, to }` |

### L2 — the transformations (pure, testable)

1. **index** — `scene → Map<widgetId, Instance>`: group parts by `customData.widget.id`, union the
   `values` that sit on any part, take the box as the union of the parts' bounds, record `literal`
   if every part is literal and the `roles` seen.
2. **bind** — `Instance × Definition[] → Bound`: match `widget` + `version`; validate `values`
   against the definition's `schema`; a missing version is a drift, a missing widget is a gap.
3. **paint** — `Element × Theme → {stroke, fill}`: a `role` maps to a theme token; `literalColor`
   keeps the stored colour; otherwise the stored colour is re-inked for the theme
   (`invert(93%) hue-rotate(180deg)` on a dark canvas). This is the rule the offline renderer is
   missing today, and the reason a side-by-side will not match without it.
4. **structure** — `scene → { frames, lanes, portals, links }` from `frameId`, `type:"frame"`,
   `portal`, `link`.
5. **plan** — `Bound[] × Elements → RenderPlan`: draw order (frames under parts), groups per
   instance `<g data-widget data-id>`, labels from `label`/`text`, hit parts (opacity 0) kept out
   of the picture, `data-*` attributes for the SVG workflow emitter.

## Consumers

- **Renderer** — reads L1/L2: paints through `paint` (theme parity), groups instances, and can
  **regenerate** a widget from its `Definition + values` when its parts are missing or stale.
- **Clone** — `mount.sh` writes `widgets/<id>.json` (instances, L1) beside
  `widgets/<widget>.json` (definitions), so a script can POST `values` through a widget link.
- **Mod** — `board_view` renders with theme parity; `board_swarm` uses **lanes** (L1) as the roster.
- **Script links** — a widget link POSTs `values`; the transform re-binds and the board redraws
  exactly as `draw` would, because the definition, not the parts, is the source of truth.

## Why a transform, not a patch

Rendering raw parts "works" until it doesn't: roles re-ink by theme, a widget upgrade changes the
parts, a value lives on one part and must move with the instance, and a link acts on the instance,
not the shape. Those are object-identity problems. The transform gives elements identity — so
renderer, clone, mod, and links all speak the same objects.

## TDD plan

Pure functions first, no board needed:

- `indexWidgets` — groups parts, merges `values`, unions boxes, flags `literal`.
- `mergeValues` — last-writer-wins per part, `null` deletes.
- `resolvePaint` — role→token, literal passthrough, theme re-ink (assert the invert+rotate result).
- `resolveFrames/lanes` — parent/child from `frameId`.
- `bindDefinition` — version match, schema validation, drift/gap.
Then a render parity test: same scene, our SVG vs a reference, per-frame tolerance.
