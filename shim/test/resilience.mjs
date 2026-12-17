// Offline test: a fake MCP server that forgets its session and rotates its token.
// Run: node shim/test/resilience.mjs
import http from "node:http";
import assert from "node:assert/strict";
import { InkfinityTransport } from "../src/transport.mjs";

let sid = 0, live = "s1", goodToken = "t1", opens = 0, subs = 0;
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
    if (req.headers.authorization !== `Bearer ${goodToken}`) { res.statusCode = 401; return res.end(); }
    if (req.method === "GET") { res.writeHead(200, { "content-type": "text/event-stream" }); return res.write(": hi\n\n"); }
    const m = JSON.parse(b);
    if (m.method !== "initialize" && req.headers["mcp-session-id"] !== live) { res.statusCode = 404; return res.end("no session"); }
    const out = (result) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result })); };
    if (m.method === "initialize") { live = `s${++sid + 1}`; res.setHeader("mcp-session-id", live); return out({ capabilities: {} }); }
    if (m.method === "notifications/initialized") return res.end();
    if (m.method === "resources/subscribe") { subs++; return out({}); }
    if (m.method === "tools/call") { if (m.params.name === "open") opens++; return out({ content: [{ type: "text", text: "ok" }] }); }
    out({});
  });
});
await new Promise((r) => srv.listen(0, r));
const url = `http://127.0.0.1:${srv.address().port}/mcp`;
const t = new InkfinityTransport({ url, board: "b", agent: "a", token: "t1", log: () => {} });
let resyncs = 0; t.on("inkfinity/resync", () => resyncs++);
await t.connect();
live = "gone"; // server forgets the session
const r = await t.call("send", { note: "x" });
assert.equal(r.text, "ok"); assert.equal(opens, 2); assert.ok(subs >= 1); assert.ok(resyncs >= 1);
console.log("session loss: reconnected and replayed");
// heartbeat: beats fire as read({presence}) calls and survive a lost session
let beats = 0; const orig = t.call.bind(t);
t.call = async (tool, args) => { if (tool === "read" && args?.presence) beats++; return orig(tool, args); };
t.startHeartbeat({ everyMs: 30 });
await new Promise((r) => setTimeout(r, 200));
assert.ok(beats >= 3, `expected >=3 beats, got ${beats}`); assert.ok(t.lastBeat > 0);
live = "gone-again";
const before = beats; await new Promise((r) => setTimeout(r, 300));
assert.ok(beats > before, "heartbeat keeps going after session loss");
t.stopHeartbeat();
console.log("heartbeat: beats fire and survive session loss");
goodToken = "t2"; // 401 with no fresh token on disk must surface a clear error
await assert.rejects(t.call("send", { note: "y" }), /rejected the token/);
console.log("401: clear error");
t.close(); srv.close();
console.log("PASS");
