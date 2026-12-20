// Offline test: a fake v2 board that drops its listen stream and rotates its token.
// Run: node shim/test/resilience.mjs
import http from "node:http";
import assert from "node:assert/strict";
import { InkfinityTransport } from "../src/transport.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let goodToken = "t1", listens = 0, opens = 0;
const streams = [];
// A v2 entry: no initialize, no session id. `subscriptions/listen` holds the stream open.
const srv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.headers.authorization !== `Bearer ${goodToken}`) { res.statusCode = 401; return res.end(); }
    const message = JSON.parse(body);
    if (message.method === "subscriptions/listen") {
      listens += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      streams.push(res);
      return;
    }
    const out = (result) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })); };
    if (message.method === "tools/call") { if (message.params.name === "open") opens += 1; return out({ content: [{ type: "text", text: "ok" }] }); }
    if (message.method === "resources/read") return out({ contents: [{ uri: message.params.uri, text: "[]" }] });
    out({});
  });
});
await new Promise((r) => srv.listen(0, r));
const url = `http://127.0.0.1:${srv.address().port}/mcp`;
const t = new InkfinityTransport({ url, board: "b", agent: "a", token: "t1", log: () => {}, idleMs: 20_000 });
let resyncs = 0;
t.on("inkfinity/resync", () => resyncs++);

await t.connect();
assert.equal(opens, 1, "opened the board once");
const listening = t.listen();
await wait(50);
assert.ok(listens >= 1, `expected a listen stream, saw ${listens}`);

// The server drops the stream. The transport must re-listen and resync the inbox.
const before = resyncs;
for (const s of streams) s.end();
await wait(1500);
assert.ok(listens >= 2, `expected a re-listen after the drop, saw ${listens}`);
assert.ok(resyncs > before, "expected a resync after the drop");
console.log("stream drop: re-listened and resynced");

// The heartbeat fires read({presence}) calls and survives the drop.
let beats = 0;
const orig = t.call.bind(t);
t.call = async (tool, args) => { if (tool === "read" && args?.presence) beats += 1; return orig(tool, args); };
t.startHeartbeat({ everyMs: 30 });
await wait(150);
assert.ok(beats >= 3, `expected >=3 beats, got ${beats}`);
assert.ok(t.lastBeat > 0, "expected a recorded beat");
t.stopHeartbeat();
console.log("heartbeat: beats fire");

// A 401 with no fresh token on disk must surface a clear error.
goodToken = "t2";
await assert.rejects(t.call("send", { note: "y" }), /rejected the token/);
console.log("401: clear error");

t.close();
await wait(50);
for (const s of streams) s.end();
srv.close();
listening.catch(() => {});
console.log("PASS");
