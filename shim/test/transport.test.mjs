// The shim's wake, pinned to MCP 2026-07-28 (the v2 line). A v2 client sends no `initialize`,
// names its revision in every request's `_meta`, carries the SEP-2243 `Mcp-Method`/`Mcp-Name`
// headers, and wakes on one `subscriptions/listen` stream that pushes
// `notifications/resources/updated`. These tests drive the transport through a fake `fetch`, so
// they run offline and settle the wire shape, not a live server.
//
//   node --test shim/test/transport.test.mjs
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InkfinityTransport } from "../src/transport.mjs";

const URL = "https://draw.test/mcp";
const BOARD = "board-name-rusty-conquistador";
const INBOX = `draw://boards/${BOARD}/inbox`;
const REVISION = "2026-07-28";
/** SEP-2243: the `params` field the `Mcp-Name` header mirrors, per method. */
const NAME_SOURCE = { "tools/call": "name", "prompts/get": "name", "resources/read": "uri" };

const realFetch = globalThis.fetch;
const realHome = process.env.HOME;
let calls, handler, home, streamControllers;

const jsonRpc = (id, result) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
/** An SSE stream that stays open; the controller is kept so a test can push frames down it. */
const streamResponse = () =>
  new Response(
    new ReadableStream({ start(controller) { streamControllers.push(controller); } }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const pushFrame = (message, which = 0) =>
  streamControllers[which].enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));

const defaultHandler = ({ body }) => {
  if (body?.method === "subscriptions/listen") return streamResponse();
  if (body?.method === "resources/read")
    return jsonRpc(body.id, {
      contents: [
        { uri: body.params.uri, mimeType: "application/json", text: JSON.stringify({ sends: [{ sent: "send-1", by: "human:grace@lair.example", note: "wake" }] }) },
      ],
    });
  return jsonRpc(body?.id ?? 0, { content: [{ type: "text", text: "ok" }] });
};

const authFile = (token, name = "inkfinity") => {
  const file = path.join(home, ".pi/agent/mcp-auth.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ [name]: { serverUrl: URL, tokens: { access_token: token }, tokensExpireAt: 9_000_000_000_000 } }));
};

beforeEach(() => {
  calls = [];
  streamControllers = [];
  handler = defaultHandler;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "shim-test-"));
  process.env.HOME = home;
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    const headers = init.headers ?? {};
    calls.push({ url, headers, body });
    // The real v2 entry refuses a request whose Mcp-Method/Mcp-Name disagree with the body, so a
    // transport that drops one fails here instead of passing a fake that validates nothing.
    if (body?.method) {
      assert.equal(headers["mcp-method"], body.method, `Mcp-Method for ${body.method}`);
      const source = NAME_SOURCE[body.method];
      if (source && typeof body.params?.[source] === "string")
        assert.equal(headers["mcp-name"], body.params[source], `Mcp-Name for ${body.method}`);
    }
    return handler({ url, headers, body });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

const transportOf = (opts = {}) =>
  new InkfinityTransport({ url: URL, board: BOARD, agent: "pi-test", token: "test-token", log: () => {}, ...opts });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const methods = () => calls.map((call) => call.body?.method);

test("a v2 transport opens without an initialize handshake", async () => {
  const transport = transportOf();
  await transport.connect();
  assert.ok(methods().includes("tools/call"), "opens the board with a tool call");
  assert.ok(!methods().includes("initialize"), "never sends initialize");
});

test("every request names the 2026-07-28 revision", async () => {
  const transport = transportOf();
  await transport.connect();
  for (const call of calls)
    assert.equal(call.body.params._meta["io.modelcontextprotocol/protocolVersion"], REVISION, call.body.method);
  assert.equal(calls[0].headers["mcp-protocol-version"], REVISION);
});

test("a tools/call carries the Mcp-Name that mirrors params.name", async () => {
  const transport = transportOf();
  await transport.connect();
  const call = calls.find((c) => c.body?.method === "tools/call");
  assert.equal(call.body.params.name, "open");
  assert.equal(call.headers["mcp-name"], "open");
});

test("the wake is one subscriptions/listen stream on the inbox", async () => {
  const transport = transportOf();
  transport.listen();
  await tick();
  const listening = calls.find((call) => call.body?.method === "subscriptions/listen");
  assert.ok(listening, "opened a listen stream");
  assert.deepEqual(listening.body.params.notifications.resourceSubscriptions, [INBOX]);
  assert.equal(listening.headers["mcp-protocol-version"], REVISION);
  transport.close();
});

test("a Send on the stream wakes the handler", async () => {
  const transport = transportOf();
  const heard = [];
  transport.on("notifications/resources/updated", (params) => heard.push(params));
  transport.listen();
  await tick();
  pushFrame({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: INBOX } });
  await tick();
  assert.deepEqual(heard, [{ uri: INBOX }]);
  transport.close();
});

test("reading the inbox decodes a Send", async () => {
  const transport = transportOf();
  const sends = await transport.readInbox();
  assert.equal(sends[0].id, "send-1");
  assert.equal(sends[0].text, "wake");
});

test("a failed call rejects instead of reporting success", async () => {
  handler = ({ body }) => (body?.method === "tools/call" ? new Response("", { status: 502 }) : defaultHandler({ body }));
  const transport = transportOf();
  await assert.rejects(transport.call("send", { note: "x" }), /HTTP 502/);
});

test("a refused board move keeps the previous board", async () => {
  let opens = 0;
  handler = ({ body }) => {
    if (body?.method === "tools/call" && body.params.name === "open") {
      opens += 1;
      if (opens > 1)
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { message: "session refused the board" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
    }
    return defaultHandler({ body });
  };
  const transport = transportOf();
  await transport.connect();
  await assert.rejects(transport.setBoard("board-name-other"), /session refused the board/);
  assert.equal(transport.board, BOARD);
});

test("a listen refusal is not a healthy stream", async () => {
  handler = ({ body }) =>
    body?.method === "subscriptions/listen"
      ? new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { message: "board unreachable" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      : defaultHandler({ body });
  const transport = transportOf();
  let resyncs = 0;
  transport.on("inkfinity/resync", () => resyncs++);
  transport.listen();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(resyncs, 0, "a refusal must not count as an opened subscription");
  transport.close();
});

test("a listen retry uses the refreshed token", async () => {
  authFile("stale");
  let listens = 0;
  handler = ({ body }) => {
    if (body?.method === "subscriptions/listen") {
      listens += 1;
      if (listens === 1) {
        authFile("fresh");
        return new Response("", { status: 401 });
      }
      return streamResponse();
    }
    return defaultHandler({ body });
  };
  const transport = transportOf({ token: "stale" });
  transport.listen();
  await new Promise((r) => setTimeout(r, 50));
  const seen = calls.filter((c) => c.body?.method === "subscriptions/listen").map((c) => c.headers.authorization);
  assert.deepEqual(seen, ["Bearer stale", "Bearer fresh"]);
  transport.close();
});

test("a sign-in stored under either server name still authorizes the wake", async () => {
  delete process.env.PI_INKFINITY_TOKEN;
  for (const name of ["inkfinity", "draw"]) {
    calls = [];
    authFile(`token-from-${name}`, name);
    await transportOf().connect();
    assert.equal(calls[0].headers.authorization, `Bearer token-from-${name}`);
  }
});

test("a silent stream is re-opened", async () => {
  const transport = transportOf({ idleMs: 40 });
  transport.listen();
  await new Promise((r) => setTimeout(r, 1400));
  const listens = calls.filter((c) => c.body?.method === "subscriptions/listen").length;
  assert.ok(listens >= 2, `expected the idle stream to be re-opened, saw ${listens} listens`);
  transport.close();
});
