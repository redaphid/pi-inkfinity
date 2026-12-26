// Raw MCP transport probe against Inkfinity — settles the resource-subscription path.
// Protocol era: legacy 2025-11-25 (initialize + resources/subscribe + GET SSE).
import fs from "node:fs";

const AUTH = JSON.parse(fs.readFileSync(`${process.env.HOME}/.pi/agent/mcp-auth.json`, "utf8"));
const SERVER = "https://draw.hypnodroid.com/mcp";
const ENTRY = AUTH[`mcp__inkfinity|${SERVER}`] ?? AUTH[`mcp__draw|${SERVER}`]; // draw is the older entry name
const URL_ = ENTRY.serverUrl;
const TOKEN = ENTRY.tokens.access_token;
const BOARD = "cc-inkfinity-movement";
const INBOX = `draw://boards/${BOARD}/inbox`;

const log = (...a) => console.log(...a);
const H = (sid) => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  authorization: `Bearer ${TOKEN}`,
  ...(sid ? { "mcp-session-id": sid } : {}),
});

function parseSSE(text) {
  const out = [];
  for (const block of text.split(/\n\n/)) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    if (data) { try { out.push(JSON.parse(data)); } catch { /* keep-alive */ } }
  }
  return out;
}

async function rpc(sid, method, params, id = 1) {
  const res = await fetch(URL_, { method: "POST", headers: H(sid), body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const ct = res.headers.get("content-type") || "";
  const text = await res.text();
  const msgs = ct.includes("event-stream") ? parseSSE(text) : [JSON.parse(text)];
  return { res, msgs };
}

async function notify(sid, method, params) {
  await fetch(URL_, { method: "POST", headers: H(sid), body: JSON.stringify({ jsonrpc: "2.0", method, params }) });
}

// 1) initialize (legacy)
const init = await rpc(undefined, "initialize", {
  protocolVersion: "2025-11-25",
  capabilities: { resources: { subscribe: true }, tools: {} },
  clientInfo: { name: "inkfinity-transport-probe", version: "0.1.0" },
});
const SID = init.res.headers.get("mcp-session-id");
const negotiated = init.msgs[0]?.result?.protocolVersion;
log("1 initialize  status=%s session=%s negotiated=%s", init.res.status, SID ? "yes" : "no", negotiated);
log("  server capabilities:", JSON.stringify(init.msgs[0]?.result?.capabilities));

// 2) initialized
await notify(SID, "notifications/initialized", {});
log("2 notifications/initialized sent");

// 3) draw myself + open the board, so this session has an inbox
await rpc(SID, "tools/call", { name: "open", arguments: {
  boardName: BOARD, agent: "probe", name: "Transport Probe",
  avatar: { paths: [{ d: "M4 12 L20 12", stroke: "#8a6d1f", width: 2 }, { d: "M12 4 L12 20", stroke: "#8a6d1f", width: 2 }] },
} }, 3).then((r) => log("3 open:", (r.msgs[0]?.result?.content?.[0]?.text || r.msgs[0]?.error?.message || "").slice(0, 90)));

// 4) resources/list — confirm the inbox is listed
const list = await rpc(SID, "resources/list", {}, 4);
const uris = (list.msgs[0]?.result?.resources || []).map((r) => r.uri);
log("4 resources/list:", uris.length, "resources; inbox present:", uris.includes(INBOX));
log("  uris:", uris.slice(0, 6).join("  "));

// 5) start the GET SSE stream BEFORE subscribing, so we do not miss the first notification
const ctrl = new AbortController();
const stream = fetch(URL_, { headers: { ...H(SID), accept: "text/event-stream" }, signal: ctrl.signal })
  .then(async (res) => ({
    status: res.status,
    ct: res.headers.get("content-type"),
    body: await res.text(),
  })).catch((e) => ({ error: e.name }));

// 6) resources/subscribe to the inbox
const sub = await rpc(SID, "resources/subscribe", { uri: INBOX }, 6);
log("6 resources/subscribe:", JSON.stringify(sub.msgs[0]?.result ?? sub.msgs[0]?.error));

// 7) trigger a Send to this agent
setTimeout(async () => {
  const s = await rpc(SID, "tools/call", { name: "send", arguments: { to: "Transport Probe", note: "transport probe: does resources/updated arrive?" } }, 7);
  log("7 send:", (s.msgs[0]?.result?.content?.[0]?.text || s.msgs[0]?.error?.message || "").slice(0, 90));
}, 1500);

// 8) let the stream collect, then report
setTimeout(() => {
  ctrl.abort();
  log("8 waiting for stream ...");
}, 9000);
await new Promise((r) => setTimeout(r, 9500));
const result = await stream;
log("stream:", JSON.stringify(result).slice(0, 200));
const notes = parseSSE(result.body || "").map((m) => `${m.method} ${JSON.stringify(m.params)}`);
log("notifications on the GET SSE stream:", notes.length);
for (const n of notes) log("  -", n.slice(0, 220));
process.exit(0);
