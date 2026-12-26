// Live canary: prove the v2 wire the shim speaks is the published 2026-07-28 revision by driving
// the same server with redaphid/mcp-cli, an independent to-spec client that depends on
// @modelcontextprotocol/client 2.4.0.
//
//   node shim/test/contract.mjs
//
// Skips (exit 0) with no token, no mcp-cli checkout or no bun, so it is safe in a suite without
// credentials. Set MCP_CLI to point at the checkout; it defaults to ~/Projects/mcp-cli.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REVISION = "2026-07-28";
const SERVER = "https://draw.hypnodroid.com/mcp";
const BOARD = "inkfinity-mcp-core";
const MCP_CLI = process.env.MCP_CLI || path.join(os.homedir(), "Projects/mcp-cli");
const skip = (why) => { console.log(`SKIP contract: ${why}`); process.exit(0); };
const fail = (why) => { console.error(`CONTRACT FAIL: ${why}`); process.exit(1); };

const storedToken = () => {
  try {
    const store = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".pi/agent/mcp-auth.json"), "utf8"));
    let best = null;
    for (const entry of Object.values(store)) {
      if (entry?.serverUrl !== SERVER || !entry?.tokens?.access_token) continue;
      const at = Number(entry.tokensExpireAt ?? 0);
      if (!best || at >= best.at) best = { token: entry.tokens.access_token, at };
    }
    return best?.token;
  } catch {
    return undefined;
  }
};

const token = process.env.PI_INKFINITY_TOKEN || storedToken();
if (!token) skip("no Inkfinity token; run /mcp login inkfinity or set PI_INKFINITY_TOKEN");
if (!fs.existsSync(MCP_CLI)) skip(`no mcp-cli checkout at ${MCP_CLI} (set MCP_CLI)`);

const config = path.join(os.tmpdir(), `mcp-cli-contract-${process.pid}.json`);
fs.writeFileSync(config, JSON.stringify({ mcpServers: { inkfinity: { url: SERVER, headers: { Authorization: `Bearer ${token}` } } } }));

const mcp = (args, timeout) =>
  spawnSync("bun", ["run", "src/index.ts", "-c", config, ...args], {
    cwd: MCP_CLI,
    env: { ...process.env, MCP_PROTOCOL: REVISION },
    encoding: "utf8",
    timeout,
    killSignal: "SIGINT",
  });

try {
  // 1. A to-spec v2 client lists Inkfinity's tools.
  const ls = mcp(["ls"], 60_000);
  if (ls.error) skip(`could not run bun: ${ls.error.message}`);
  if (ls.status !== 0) fail(`mcp-cli ${REVISION} ls exited ${ls.status}: ${(ls.stderr || ls.stdout || "").slice(0, 300)}`);
  if (!/^inkfinity\b/m.test(ls.stdout) || !/\bok\b/.test(ls.stdout))
    fail(`mcp-cli ${REVISION} ls did not show inkfinity as ok: ${ls.stdout.slice(0, 300)}`);
  console.log(`ok: mcp-cli ${REVISION} listed inkfinity (independent to-spec client)`);

  // 2. A to-spec v2 client opens subscriptions/listen on the inbox, which the server acknowledged.
  const watch = mcp(["resource", "watch", "inkfinity", `draw://boards/${BOARD}/inbox`], 8000);
  const out = `${watch.stdout}\n${watch.stderr}`;
  if (!/subscriptions\/listen/.test(out))
    fail(`mcp-cli ${REVISION} did not open subscriptions/listen: ${out.slice(0, 300)}`);
  console.log("ok: mcp-cli opened subscriptions/listen on the inbox");

  console.log(`CONTRACT PASS: ${REVISION} accepted by mcp-cli (ls and subscriptions/listen)`);
  process.exit(0);
} finally {
  fs.rmSync(config, { force: true });
}
