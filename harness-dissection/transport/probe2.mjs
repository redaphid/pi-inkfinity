// Transport probe #2: read the GET SSE stream incrementally and trigger a broadcast Send.
import fs from "node:fs";
const AUTH = JSON.parse(fs.readFileSync(`${process.env.HOME}/.pi/agent/mcp-auth.json`, "utf8"));
const ENTRY = AUTH["mcp__inkfinity|https://draw.hypnodroid.com/mcp"] ?? AUTH["mcp__draw|https://draw.hypnodroid.com/mcp"];
const URL_ = ENTRY.serverUrl, TOKEN = ENTRY.tokens.access_token;
const BOARD = "cc-inkfinity-movement", INBOX = `draw://boards/${BOARD}/inbox`;
const H = (sid) => ({ "content-type": "application/json", accept: "application/json, text/event-stream",
  authorization: `Bearer ${TOKEN}`, ...(sid ? { "mcp-session-id": sid } : {}) });
const log = (...a) => console.log(...a);

async function rpc(sid, method, params, id) {
  const res = await fetch(URL_, { method: "POST", headers: H(sid), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const text = await res.text();
  const pick = (t) => { try { return JSON.parse(t); } catch {
    const d = t.split(/\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join(""); try { return JSON.parse(d); } catch { return {}; } } };
  return { res, msg: pick(text) };
}

const init = await rpc(undefined, "initialize", { protocolVersion: "2025-11-25",
  capabilities: { resources: { subscribe: true }, tools: {} }, clientInfo: { name: "probe2", version: "0.1.0" } }, 1);
const SID = init.res.headers.get("mcp-session-id");
log("initialize -> negotiated", init.msg?.result?.protocolVersion, "session", SID ? "yes" : "no");

// draw self + open as an agent named swarm probe
await rpc(SID, "tools/call", { name: "open", arguments: { boardName: BOARD, agent: "probe2", name: "Wire Probe",
  avatar: { paths: [{ d: "M5 12 H19", stroke: "#8a6d1f", width: 2 }] } } }, 2);
log("opened as Wire Probe");

// open the GET SSE stream and log notifications live
const ctrl = new AbortController();
const reader = (async () => {
  const res = await fetch(URL_, { headers: { ...H(SID), accept: "text/event-stream" }, signal: ctrl.signal });
  log("GET stream status", res.status, res.headers.get("content-type"));
  const rd = res.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = block.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
      if (data) log("  << NOTIFICATION:", data.slice(0, 300));
    }
  }
})().catch(e => log("GET stream ended:", e.name));

await new Promise(r => setTimeout(r, 800));
const sub = await rpc(SID, "resources/subscribe", { uri: INBOX }, 3);
log("resources/subscribe ->", JSON.stringify(sub.msg?.result ?? sub.msg?.error));

await new Promise(r => setTimeout(r, 800));
const s = await rpc(SID, "tools/call", { name: "send", arguments: { note: "transport probe 2: broadcast to hear resources/updated" } }, 4);
log("broadcast send ->", (s.msg?.result?.content?.[0]?.text || s.msg?.error?.message || "").slice(0, 120));

await new Promise(r => setTimeout(r, 6000));
const inbox = await rpc(SID, "resources/read", { uri: INBOX }, 5);
log("inbox read ->", (inbox.msg?.result?.contents?.[0]?.text || JSON.stringify(inbox.msg?.error)).slice(0, 200));
await new Promise(r => setTimeout(r, 3000));
ctrl.abort();
await reader;
process.exit(0);
