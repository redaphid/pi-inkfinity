// Live canary for the shim's protocol assumptions against the running Inkfinity server.
//
//   node shim/test/contract.mjs
//
// Checks the three things the shim hand-copies from the server, against the server itself:
//   1. `initialize` capabilities include `resources.subscribe` (server.ts:1078),
//   2. `tools/list` includes `open`, `send` and `listener` (server.test.ts:997-1020),
//   3. reading the board inbox yields JSON that protocol.mjs parses (server.ts:1229-1250).
//
// Needs a logged-in draw MCP (`/mcp login draw`) or PI_INKFINITY_TOKEN. With no usable token it
// prints a message and exits 0, so it is safe to run in a suite that has no credentials.
import { InkfinityTransport } from "../src/transport.mjs";
import { parseInbox } from "../src/protocol.mjs";

const tag = `contract-${process.pid}`;
const t = new InkfinityTransport({
  board: process.env.PI_INKFINITY_BOARD,
  agent: tag,
  name: tag,
  log: () => {},
});

const skip = (why) => { console.log(`SKIP contract: ${why}`); process.exit(0); };
const fail = (why) => { console.error(`CONTRACT FAIL: ${why}`); process.exit(1); };

try {
  await t.connect({ announce: true });
} catch (e) {
  const message = String(e?.message ?? e);
  if (/no stored MCP credential/.test(message) || /rejected the token/.test(message) || /HTTP 401/.test(message))
    skip(`no logged-in draw token (${message}) — run /mcp login draw, or set PI_INKFINITY_TOKEN`);
  fail(`could not connect: ${message}`);
}

try {
  // 1. The server offers resource subscriptions, which is what the shim's held-open stream rides on.
  const caps = t.capabilities ?? {};
  if (caps.resources?.subscribe !== true)
    fail(`initialize capabilities lack resources.subscribe: ${JSON.stringify(caps)}`);
  console.log("ok: capabilities.resources.subscribe is true");

  // 2. The tools the shim and its prompt depend on are still listed.
  const listed = await t.rpc("tools/list", {});
  const names = new Set((listed?.tools ?? []).map((tool) => tool.name));
  for (const want of ["open", "send", "listener"])
    if (!names.has(want)) fail(`tools/list is missing "${want}"; it has: ${[...names].sort().join(", ")}`);
  console.log(`ok: tools/list has open, send, listener (${names.size} tools)`);

  // 3. The inbox resource body is the { sends: [{ sent, by, note, ... }] } shape protocol.mjs decodes.
  const text = await t.readResource(t.inbox);
  const body = text.trim() ? JSON.parse(text) : { sends: [] };
  if (!Array.isArray(body.sends)) fail(`inbox ${t.inbox} is not { sends: [...] }: ${text.slice(0, 200)}`);
  const sends = parseInbox(text);
  if (sends.length !== body.sends.length)
    fail(`protocol.parseInbox dropped sends: ${sends.length} of ${body.sends.length}`);
  console.log(`ok: inbox ${t.inbox} parsed through protocol.mjs (${sends.length} send(s))`);

  t.close();
  console.log("CONTRACT PASS: resources.subscribe, open/send/listener, inbox shape");
  process.exit(0);
} catch (e) {
  fail(`unexpected error: ${e?.message ?? e}`);
}
