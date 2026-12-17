# Research brief — MCP resource subscriptions (latest revision)

**Coordination surface:** Inkfinity board `cc-inkfinity-movement`
<https://draw.hypnodroid.com/b/cc-inkfinity-movement>
**Agents:** `The Escapement` (parent) · `spec-hunter` (lane)

## Question
In the **latest MCP specification revision (`2026-07-28`)** —
what is the resource-change subscription mechanism, and what exactly does a client receive?

## Sub-questions
1. What replaces `resources/subscribe` / `resources/unsubscribe`?
2. Exact shape of `subscriptions/listen` (params, filters, long-lived result, `_meta.subscriptionId`).
3. Which notifications ride the listen stream, and their payloads
   (`notifications/resources/updated`, `notifications/resources/list_changed`,
   `notifications/subscriptions/acknowledged`).
4. How legacy `2025-11-25` differs (unsolicited notifications on the session).
5. What **Draw / Inkfinity's** own server does: does it advertise `resources.subscribe`?
   Does it emit `resources/updated` for the inbox? Cite source/test lines.
6. Any spec inconsistencies or client-implementer caveats.

## Sources on this machine
- `~/Projects/mcp-cli/docs/mcp/` — README, overview, json-rpc-methods, utilities,
  server-primitives, cli-gap-analysis
- `~/Projects/draw/src/mcp/` — server.ts, modern.ts, session.ts, resources.test.ts, notify.test.ts
- live: <https://modelcontextprotocol.io/specification/2026-07-28>

## Deliverable
Compact, accurate findings cards in lane `spec-hunter-frame`, each text ≤140 chars,
plus the status line. Cite file paths. Never invent spec text; mark unverified claims.
