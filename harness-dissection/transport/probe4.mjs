// Transport probe #4: a long-lived subscribed listener, woken from another session.
import fs from "node:fs";
const AUTH = JSON.parse(fs.readFileSync(`${process.env.HOME}/.pi/agent/mcp-auth.json`, "utf8"));
const ENTRY = AUTH["mcp__inkfinity|https://draw.hypnodroid.com/mcp"] ?? AUTH["mcp__draw|https://draw.hypnodroid.com/mcp"];
const URL_ = ENTRY.serverUrl, TOKEN = ENTRY.tokens.access_token;
const BOARD = "cc-inkfinity-movement", INBOX = `draw://boards/${BOARD}/inbox`;
const NAME = "Wire Probe 4", AGENT = "wireprobe4";
const H = (sid) => ({ "content-type": "application/json", accept: "application/json, text/event-stream",
  authorization: `Bearer ${TOKEN}`, ...(sid ? { "mcp-session-id": sid } : {}) });
const log = (...a) => { console.log(new Date().toISOString().slice(11,19), ...a); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function rpc(sid, method, params, id) {
  const res = await fetch(URL_, { method: "POST", headers: H(sid), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const raw = await res.text();
  let msg; try { msg = JSON.parse(raw); } catch {
    const d = raw.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
    try { msg = JSON.parse(d); } catch { msg = {}; } }
  return { res, msg };
}
const text = (m) => (m?.result?.content?.[0]?.text || m?.error?.message || "").slice(0, 200);

const init = await rpc(undefined, "initialize", { protocolVersion: "2025-11-25",
  capabilities: { resources: { subscribe: true }, tools: {} }, clientInfo: { name: AGENT, version: "1" } }, 1);
const SID = init.res.headers.get("mcp-session-id");
log("init", init.msg?.result?.protocolVersion);
await rpc(SID, "tools/call", { name: "open", arguments: { boardName: BOARD, agent: AGENT, name: NAME,
  avatar: { paths: [{ d: "M5 12 H19", stroke: "#8a6d1f", width: 2 }] } } }, 2);
log("opened as", NAME, "— subscribing to", INBOX);

const ctrl = new AbortController();
let notified = 0;
const reader = (async () => {
  const res = await fetch(URL_, { headers: { ...H(SID), accept: "text/event-stream" }, signal: ctrl.signal });
  log("GET stream", res.status, res.headers.get("content-type"));
  const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
  for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf("\n\n")) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2);
      const d = b.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
      if (d) { notified++; log("  <<< NOTIFICATION:", d.slice(0, 300)); } } }
})().catch(e => log("GET stream ended:", e.name));

await sleep(600);
log("subscribe:", JSON.stringify((await rpc(SID, "resources/subscribe", { uri: INBOX }, 3)).msg?.result ?? {}));
log("LISTENING 28s ...");
await sleep(26000);
log("notifications received:", notified);
log("inbox:", text((await rpc(SID, "resources/read", { uri: INBOX }, 4)).msg));
ctrl.abort(); await reader; process.exit(0);
