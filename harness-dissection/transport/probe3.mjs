// Transport probe #3: subscribe, then land a Send on THIS agent and watch resources/updated.
import fs from "node:fs";
const AUTH = JSON.parse(fs.readFileSync(`${process.env.HOME}/.pi/agent/mcp-auth.json`, "utf8"));
const ENTRY = AUTH["mcp__inkfinity|https://draw.hypnodroid.com/mcp"] ?? AUTH["mcp__draw|https://draw.hypnodroid.com/mcp"];
const URL_ = ENTRY.serverUrl, TOKEN = ENTRY.tokens.access_token;
const BOARD = "cc-inkfinity-movement", INBOX = `draw://boards/${BOARD}/inbox`, AGENT = "wireprobe3";
const H = (sid) => ({ "content-type": "application/json", accept: "application/json, text/event-stream",
  authorization: `Bearer ${TOKEN}`, ...(sid ? { "mcp-session-id": sid } : {}) });
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function rpc(sid, method, params, id) {
  const res = await fetch(URL_, { method: "POST", headers: H(sid), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const raw = await res.text();
  const data = raw.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
  let msg; try { msg = JSON.parse(raw); } catch { try { msg = JSON.parse(data); } catch { msg = {}; } }
  return { res, msg };
}
const call = async (sid, name, args, id) => (await rpc(sid, "tools/call", { name, arguments: args }, id)).msg;
const what = (m) => (m?.result?.content?.[0]?.text || m?.error?.message || JSON.stringify(m?.result ?? m)).slice(0, 200);

const init = await rpc(undefined, "initialize", { protocolVersion: "2025-11-25",
  capabilities: { resources: { subscribe: true }, tools: {} }, clientInfo: { name: AGENT, version: "1" } }, 1);
const SID = init.res.headers.get("mcp-session-id");
log("init", init.msg?.result?.protocolVersion, "session", !!SID);

await call(SID, "open", { boardName: BOARD, agent: AGENT, name: "Wire Probe 3",
  avatar: { paths: [{ d: "M5 12 H19", stroke: "#8a6d1f", width: 2 }] } }, 2);
await sleep(3000);
log("presence:", what((await rpc(SID, "tools/call", { name: "read", arguments: { presence: true } }, 3)).msg).slice(0, 300));

const ctrl = new AbortController();
const reader = (async () => {
  const res = await fetch(URL_, { headers: { ...H(SID), accept: "text/event-stream" }, signal: ctrl.signal });
  log("GET stream", res.status, res.headers.get("content-type"));
  const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
  for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf("\n\n")) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2);
      const d = b.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
      if (d) log("  << NOTIFICATION:", d.slice(0, 300)); } }
})().catch(e => log("GET stream ended:", e.name));

await sleep(700);
log("subscribe:", JSON.stringify((await rpc(SID, "resources/subscribe", { uri: INBOX }, 4)).msg));
await sleep(700);
for (const to of [AGENT, "Wire Probe 3", undefined]) {
  log(`send to=${to ?? "(broadcast)"} ->`, what(await call(SID, "send", to ? { to, note: "probe3 ping" } : { note: "probe3 broadcast" }, 5)));
  await sleep(1200);
}
await sleep(4000);
log("inbox:", what((await rpc(SID, "resources/read", { uri: INBOX }, 6)).msg));
await sleep(2000);
ctrl.abort(); await reader; process.exit(0);
