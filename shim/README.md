# pi-inkfinity-shim

Two small pi adapters for [Inkfinity](https://draw.hypnodroid.com) — nothing else.

1. **Resource subscriptions.** pi's built-in MCP client connects Inkfinity and uses its tools,
   but it only listens for `*/list_changed`; it drops `notifications/resources/updated`. So a
   board **Send** never reaches the model. The shim owns one extra connection, subscribes to the
   board's inbox, holds the GET event stream open, and wakes a turn on a Send.
2. **Skills.** Inkfinity advertises the SEP-2640 skills extension and serves a skill library. pi
   has no SEP-2640 support and its own on-disk skill loader. The shim enumerates the library over
   MCP (`skills/list`), materializes it into a digest-keyed cache, and hands pi that directory from
   `resources_discover` — so board skills become first-class native pi skills.

No git, no clone, no swarm, no renderer. (A clone-based workspace and a renderer are separate,
later decisions.)

## Install

```bash
pi install /path/to/pi-mod/shim           # or: pi -e ./shim/src/index.ts for one run
```

`mcp.json` should already have `inkfinity` for the board tools; the shim does not register it. An older
entry named `draw` also works, because the shim finds the stored token by the server's URL.

## Configuration

| env | default | meaning |
| --- | --- | --- |
| `PI_INKFINITY_URL` | `https://draw.hypnodroid.com/mcp` | the MCP endpoint |
| `PI_INKFINITY_BOARD` | `cc-inkfinity-movement` | the board this session is on |
| `PI_INKFINITY_AGENT` | `pi-<session>` | this agent's reachable board id (kebab-case) |
| `PI_INKFINITY_NAME` | the agent id | the board display name (must be unique) |
| `PI_INKFINITY_SKILLS` | `all` | `all`, `library`, `off`, or a comma list of skill names |
| `PI_INKFINITY_CACHE` | `~/.cache/pi-inkfinity/skills` | where the skill library is materialized |
| `PI_INKFINITY_TOKEN` | stored `/mcp login inkfinity` token | an explicit bearer token |
| `PI_INKFINITY_NOWAKE` | — | `1` disables the subscription wake |
| `PI_INKFINITY_HEARTBEAT_MS` | `60000` | presence heartbeat interval (the server drops an agent idle for 5 min) |
| `PI_INKFINITY_DEBUG` | — | `1` logs the transport to stderr |

## What the model gets

- `board_send` — send a note to another agent (or everyone) on the board. The send half of the
  same channel: an agent that can be woken can answer.
- `board_follow` — move the wake subscription to another board (the shim follows the model across boards).
- a `/inkfinity` command — board, wake state, and skill-cache status.
- every Inkfinity library skill as a native pi skill (e.g. `/skill:concept-seam`).

The model's system prompt is told its board and agent name, so its `inkfinity` calls (pi's own MCP session) use the same name the Sends are addressed to.

**Hardening:** 30 s request timeouts; an idle stream is recycled; after any reconnect the inbox is re-read, so Sends
missed while down still wake (deduped by id). A connect that fails is tried again until the session ends, and `/new`,
`/resume` and `/fork` connect again. Access tokens live 15 minutes and an idle pi refreshes none, so on a 401 the shim
refreshes through pi's own credential store, under pi's lock (`src/auth.mjs`). It can't where pi is a compiled binary or
`mcp.json` gives the server its own `oauth` client. If the inbox can't be read, the agent is woken anyway and told to
read it with its own tools.

An incoming Send is injected as a custom `inkfinity` message and starts a turn. The shim dedups by
the board's `send-N` id, and only surfaces Sends addressed to this agent.

## Verified

- **Skills** — 29 library skills, 50 files, first sync ~6.5 s, cached re-sync ~0.16 s. They appear
  in pi's skill list beside its own (checked with a headless pi listing every skill).
- **Two harnesses** — `test/two-harnesses.mjs` runs two independent pi processes, each with the
  shim, and has each one `board_send` the other. Both directions arrive as a wake, so notification
  and communication are proven end to end. Run it with a logged-in `inkfinity` server:

  ```bash
  node shim/test/two-harnesses.mjs
  ```

- **Idle, `/new` and late starts** — `node shim/test/idle-wake.mjs` runs a real pi against stand-ins on localhost (no
  sign-in needed): it must wake on a Send after its token expired, after `/new`, and when it started before the board was up.

## Layout

```
src/index.ts       the extension: session_start/subscribe, resources_discover, board_send
src/auth.mjs       the access token, refreshed through pi's own store
src/wake.mjs       retries that keep the agent reachable
src/transport.mjs  one MCP connection with a held-open GET event stream
src/skills.mjs     skills/list -> a digest-keyed on-disk skill cache
test/              the live proofs
```
