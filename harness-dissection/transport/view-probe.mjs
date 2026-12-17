// Probe the no-login view MCP: does read({as:"image"}) render without credentials?
import fs from "node:fs";
const BOARD = process.argv[2] || "cc-inkfinity-movement";
const FRAME = process.argv[3] || "f-seam";
const URL_ = `https://draw.hypnodroid.com/view/${BOARD}/mcp`;
const H = (sid) => ({ "content-type": "application/json", accept: "application/json, text/event-stream",
  ...(sid ? { "mcp-session-id": sid } : {}) });
let id = 0, SID = null;
async function rpc(method, params) {
  const res = await fetch(URL_, { method: "POST", headers: H(SID), body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  if (!SID) SID = res.headers.get("mcp-session-id");
  const raw = await res.text();
  return { status: res.status, msgs: (() => { try { return [JSON.parse(raw)]; } catch {
    return raw.split(/\n\n/).map(b => b.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("")).filter(Boolean).map(d => { try { return JSON.parse(d); } catch { return null; } }).filter(Boolean); } })() };
}
const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "view-probe", version: "1" } });
console.log("initialize:", init.status, init.msgs[0]?.result?.protocolVersion ?? init.msgs[0]?.error?.message);
const rd = await rpc("tools/call", { name: "read", arguments: { as: "image", area: { frame: FRAME } } });
if (rd.status === 401 || rd.status === 403) { console.log("view MCP refused:", rd.status); process.exit(0); }
const content = rd.msgs[0]?.result?.content || [];
const img = content.find((c) => c.type === "image");
const page = content.filter((c) => c.type === "text").map((c) => c.text).join("\n").slice(0, 160);
if (img) {
  const buf = Buffer.from(img.data, "base64");
  const out = `/home/hypnodroid/Projects/pi-mod/harness-dissection/transport/view-${FRAME}.png`;
  fs.writeFileSync(out, buf);
  console.log("rendered:", out, buf.length, "bytes", img.mimeType);
}
console.log("caption:", page || "(none)");
