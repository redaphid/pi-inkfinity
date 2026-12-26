// A real pi, idle past its token's life, must still wake on a Send. So must one that came up before the
// board did, and one whose person typed /new. Everything else here is a stand-in on localhost: an
// Inkfinity that speaks the wake's part of MCP 2026-07-28, its sign-in server, and a model that says one word.
//
//   PI_CLI=/path/to/pi-coding-agent/dist/bundle/cli.js node shim/test/idle-wake.mjs
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.join(HERE, "..", "src", "index.ts");
const CLI = fs.realpathSync(process.env.PI_CLI ?? execFileSync("bash", ["-lc", "command -v pi"], { encoding: "utf8" }).trim());
const BOARD = "night-watch";
const INBOX = `draw://boards/${BOARD}/inbox`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms = 20000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) if (what()) return true; return false; };

let good = "token-1", refreshToken = "refresh-1", refreshes = 0, slowRefresh = 0, down = false, unreadable = false, sent = 0, waiting = [], streams = new Set();
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const { pathname } = new URL(req.url, origin);
  if (pathname === "/token") {
    const form = new URLSearchParams(raw);
    // A rotated refresh token works once: a second refresher would lose the sign-in here, as it would for real.
    if (form.get("refresh_token") !== refreshToken) return json({ error: "invalid_grant" }, 400);
    refreshes += 1;
    good = `token-${refreshes + 1}`; refreshToken = `refresh-${refreshes + 1}`;
    if (slowRefresh) await sleep(slowRefresh);
    return json({ access_token: good, refresh_token: refreshToken, token_type: "Bearer", expires_in: 900 });
  }
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
  if (pathname.startsWith("/.well-known/")) return json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] });
  if (pathname === "/v1/chat/completions") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "lookout", choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    chunk({ role: "assistant", content: "Aye." }); chunk({}, "stop");
    return res.end("data: [DONE]\n\n");
  }
  if (pathname !== "/mcp" || down) return json({ error: "nobody home" }, 503);
  if (req.headers.authorization !== `Bearer ${good}`) { res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` }); return res.end(); }
  const message = JSON.parse(raw || "{}");
  if (message.method === "subscriptions/listen") {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": open\n\n");
    streams.add(res); res.on("close", () => streams.delete(res));
    return;
  }
  if (message.method === "resources/read" && unreadable) return json({ error: "ink everywhere" }, 503);
  const result = message.method === "resources/read"
    ? { contents: [{ uri: INBOX, text: JSON.stringify({ sends: waiting.splice(0) }) }] }
    : { content: [{ type: "text", text: "ok" }] };
  json({ jsonrpc: "2.0", id: message.id, result });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const send = (note) => {
  waiting.push({ sent: `send-${++sent}`, by: "human:ada@lighthouse.example", to: null, note });
  for (const s of streams) s.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: INBOX } })}\n\n`);
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), "idle-wake-"));
const agent = path.join(home, ".pi", "agent");
fs.mkdirSync(agent, { recursive: true });
fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { lighthouse: { baseUrl: `${origin}/v1`, api: "openai-completions", apiKey: "none", models: [{ id: "lookout" }] } } }));
const signIn = () => fs.writeFileSync(path.join(agent, "mcp-auth.json"), JSON.stringify({
  [`mcp__inkfinity|${origin}/mcp`]: { serverUrl: `${origin}/mcp`, clientInformation: { client_id: "pi-test" }, tokens: { access_token: good, refresh_token: refreshToken, token_type: "Bearer" }, tokensExpireAt: Date.now() + 900_000 },
}));

const start = () => {
  const pi = { wakes: [] };
  pi.child = spawn("node", [CLI, "--mode", "rpc", "--no-session", "--no-mcp", "--provider", "lighthouse", "--model", "lookout", "-e", EXT], {
    cwd: home,
    env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_INKFINITY_URL: `${origin}/mcp`, PI_INKFINITY_BOARD: BOARD, PI_INKFINITY_AGENT: "keeper", PI_INKFINITY_SKILLS: "off", PI_INKFINITY_TOKEN: "", PI_INKFINITY_DEBUG: "1" },
  });
  let out = "";
  pi.child.stdout.on("data", (d) => {
    out += d;
    for (let i; (i = out.indexOf("\n")) >= 0; out = out.slice(i + 1)) {
      let event; try { event = JSON.parse(out.slice(0, i)); } catch { continue; }
      if (event.type === "message_start" && event.message?.customType === "inkfinity") pi.wakes.push(String(event.message.content));
    }
  });
  if (process.env.VERBOSE) pi.child.stderr.pipe(process.stderr);
  pi.say = (command) => pi.child.stdin.write(`${JSON.stringify(command)}\n`);
  pi.heard = (note) => until(() => pi.wakes.some((w) => w.includes(note)));
  return pi;
};

let failed = 0;
const check = (what, ok) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed += 1; };

signIn();
let pi = start();
check("connects and listens", await until(() => streams.size > 0));
send("first light");
check("wakes on a Send", await pi.heard("first light"));

good = "expired-under-it"; // the quarter hour is up; the stream stays open, and nothing in pi asks for a new token
send("fog rolling in");
check("wakes on a Send after its token expired", await pi.heard("fog rolling in"));
check("refreshed once, through pi's own store", refreshes === 1);

pi.say({ id: "n", type: "new_session" });
await sleep(1500);
check("listens again after /new", await until(() => streams.size > 0, 8000));
send("new watch");
check("wakes on a Send after /new", await pi.heard("new watch"));

unreadable = true;
send("ink on the log");
await sleep(300);
pi.say({ id: "m", type: "new_session" }); // the ended session must neither take the Send nor bring pi down
await sleep(1000);
unreadable = false;
check("wakes the next session on a Send the last one could not read", await pi.heard("ink on the log"));

slowRefresh = 1000;
good = "expired-again";
send("change of guard");
await until(() => refreshes === 2);
pi.say({ id: "g", type: "new_session" });
check("wakes the next session on a Send that came during a refresh", await pi.heard("change of guard"));

good = "expired-once-more";
send("lights out");
await until(() => refreshes === 3);
pi.child.kill("SIGTERM");
await until(() => pi.child.exitCode !== null || pi.child.signalCode !== null);
slowRefresh = 0;
const [kept] = Object.values(JSON.parse(fs.readFileSync(path.join(agent, "mcp-auth.json"), "utf8")));
check("keeps the sign-in when pi quits during a refresh", kept.tokens.refresh_token === refreshToken);
waiting = [];
await until(() => streams.size === 0, 5000);

down = true;
pi = start();
await sleep(3000);
down = false;
check("connects once the board is back", await until(() => streams.size > 0));
send("ship ahoy");
check("wakes on a Send after a late start", await pi.heard("ship ahoy"));
pi.child.kill();

server.closeAllConnections(); server.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : "PASS");
process.exit(failed ? 1 : 0);
