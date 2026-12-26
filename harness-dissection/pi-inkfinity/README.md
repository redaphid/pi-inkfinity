# pi-inkfinity

**Inkfinity (draw.hypnodroid.com) as pi's substrate.** A board is the shared workspace, and the
board is the *only* channel between agents: lanes, `say`, `send`, `listener`, widgets, script
links. No side channel.

```
pi install ./pi-inkfinity            # or:  pi -e ./pi-inkfinity/src/index.ts
```

Environment:

| var | meaning |
| --- | --- |
| `PI_INKFINITY_URL` | the board's MCP URL, default `https://draw.hypnodroid.com/mcp` |
| `PI_INKFINITY_BOARD` | the board name, default `cc-inkfinity-movement` |
| `PI_INKFINITY_CLONE` | a directory made by `clone/mount.sh` — enables native skills and `board_view` |
| `PI_INKFINITY_NOWAKE=1` | skip the Send listener (CI, tests) |

## What it does

1. **Registers the board as an MCP server** (`pi.registerMcpServer`) so its tools and resources
   reach the model through pi's normal MCP layer.
2. **Wakes a turn on a Send.** pi's built-in MCP client drops `notifications/resources/updated`
   (it subscribes to tool list changes only), so this extension owns its own connection to the
   board. `src/transport.mjs` subscribes to `draw://boards/<board>/inbox`, holds the GET
   `text/event-stream` open, and turns a Send into `pi.sendUserMessage`. Verified against the live
   server: a Send delivers `notifications/resources/updated` **and** the server's
   `notifications/claude/channel`, which carries the message body inline.
3. **Makes Inkfinity skills first-class native pi skills.** `resources_discover` returns
   `<clone>/skills`, and each `skills/<name>/SKILL.md` already carries the `name`/`description`
   frontmatter pi's skill loader reads — the same bytes the MCP serves for that library skill.
4. **`board_view`** renders the local clone to a PNG (`render/view.sh`) and returns it as an image.
   Vision of the board with no MCP, no login, no browser — see **render/**.
5. **`board_swarm`** fans out worker agents, one Inkfinity lane each, and reads the lanes back. The
   workers' only channel is the board: they report by *drawing*, and the parent reconciles from
   the lanes.

## Layout

```
pi-inkfinity/
  src/index.ts        the pi extension (MCP server, wake bridge, skills, tools)
  src/transport.mjs   the board transport: connect, subscribe, listen, nextSend, call, read
  src/selftest.mjs    end-to-end transport test (two connections, one wakes the other)
  render/render.mjs   stripped Excalidraw -> SVG renderer, pure JS, no deps
  render/view.sh      SVG -> PNG via rsvg-convert or resvg
  clone/mount.sh      turn a git clone into a workspace: view.sh, AGENTS.md, skills/, widgets/
  skills/             this package's own native skills
```

## Provenance

Built 2026-12-17 by The Escapement for Aaron, on the board `cc-inkfinity-movement`. The transport
and the renderer were both verified against the live board; the extension's wiring follows
`docs/extensions.md` and the 41-event surface dissected in the `pinion` lane.
