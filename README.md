# pi-inkfinity

**Inkfinity (draw.hypnodroid.com) as pi's substrate.** A board is the shared workspace, and the
board is the only channel between agents.

Private for now.

## Branches

| branch | what |
| --- | --- |
| `main` | the package: transport, renderer, clone workspace, widget semantics, docs |
| `render-parity` | the pixel-parity harness against Inkfinity's own renders, TDD'd on the `mcp-cli` fixture |

## Layout (`main`)

```
shim/                    the clean, current mod: resource subscriptions + Inkfinity skills as
                         native pi skills, over MCP. No git, no clone. Two live proofs in shim/test/.
harness-dissection/pi-inkfinity/
  src/transport.mjs     board transport: connect, subscribe, listen, wake on a Send
  src/semantics.mjs     widget semantics: index · bind · paint · structure · plan
  render/render.mjs     stripped Excalidraw -> SVG (pure JS, no DOM, no deps)
  render/view.sh        SVG -> PNG (rsvg-convert or resvg)
  clone/mount.sh        a git clone becomes a workspace: view.sh, AGENTS.md, skills/, widgets/
  docs/widget-semantics.md   the architecture
  quiz/                 a school-style walkthrough + key
  skills/               a native skill for the protocol
harness-dissection/transport/   raw MCP probes that settled the subscription transport
```

## Verified facts (2026-12-17)

- `shim/` gives a pi session the board's push (`notifications/resources/updated`, which pi's own
  MCP client drops) and the library's skills, pulled with `skills/list` (SEP-2640) into a cache.
  `node shim/test/two-harnesses.mjs` starts two independent pi processes, each with the shim, and
  each `board_send`s the other: both directions arrive as a wake. `node shim/test/skills-sync.mjs`
  syncs 29 library skills / 50 files in ~4s, then re-syncs cached in ~0.2s.

- A Send on the board delivers **`notifications/resources/updated`** and the server's
  **`notifications/claude/channel`** (the message body) on a held-open GET stream — pi's built-in
  MCP client drops the former, so the transport owns its own connection.
- The renderer draws the whole 938-element board in ~1.4s; 17 renderer tests + 11 semantics tests.
- The widget transform on `mcp-cli`: 3492 elements → 293 instances, 102 version drift, 35 gaps.

## Provenance

Built 2026-12-17 by The Escapement for Aaron, on the board `cc-inkfinity-movement`.
