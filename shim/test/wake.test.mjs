// What keeps an agent reachable after something fails. The whole path, with a real pi, is idle-wake.mjs.
//
//   node --test shim/test/wake.test.mjs
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentDir, piRefresher } from "../src/auth.mjs";
import { InkfinityTransport } from "../src/transport.mjs";
import { keepConnecting, readToWake } from "../src/wake.mjs";

// The retries' timers never hold a process open, so something here must while a test waits on one.
const awake = setInterval(() => {}, 1000);
after(() => clearInterval(awake));

const URL = "https://draw.test/mcp";
const failing = (times, value) => { let left = times; return async () => { if (left-- > 0) throw new Error("the lamp is out"); return value; }; };

const withStore = async (entries, run) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-"));
  const kept = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  fs.writeFileSync(path.join(dir, "mcp-auth.json"), JSON.stringify(entries));
  try { return await run(dir); }
  finally {
    if (kept === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = kept;
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
const entry = (access_token) => ({ serverUrl: URL, tokens: { access_token, refresh_token: "r" }, tokensExpireAt: 1 });

test("a connect that fails is tried again until it works", async () => {
  const seen = [];
  const got = await keepConnecting(failing(3, "lit"), { failed: (e, tries) => seen.push(tries), retries: [1] });
  assert.equal(got, "lit");
  assert.deepEqual(seen, [0, 1, 2]);
});

test("a session that ended stops connecting", async () => {
  let tries = 0;
  await keepConnecting(async () => { tries += 1; throw new Error("gone"); }, { stopped: () => tries >= 2, retries: [1] });
  assert.equal(tries, 2);
});

test("an inbox read that fails once still surfaces its Sends", async () => {
  const surfaced = [];
  await readToWake(failing(1, ["send-1"]), (s) => surfaced.push(...s), () => assert.fail("it was readable"), { retries: [1] });
  assert.deepEqual(surfaced, ["send-1"]);
});

test("an inbox that cannot be read wakes the agent all the same", async () => {
  let why;
  await readToWake(failing(9), () => assert.fail("nothing was read"), (e) => { why = e.message; }, { retries: [1, 1] });
  assert.equal(why, "the lamp is out");
});

test("a session that ended while a read was failing reads and wakes nothing more", async () => {
  let reads = 0;
  await readToWake(async () => { reads += 1; throw new Error("the lamp is out"); }, () => assert.fail("read"), () => assert.fail("woke"), { stopped: () => reads >= 1, retries: [1, 1] });
  assert.equal(reads, 1);
});

test("two calls that meet a dead token together both go through", async () => {
  await withStore({ [`mcp__inkfinity|${URL}`]: entry("dead") }, async (dir) => {
    const real = globalThis.fetch;
    globalThis.fetch = async (_url, { headers, body }) => {
      await new Promise((r) => setTimeout(r, 5));
      return headers.authorization === "Bearer live"
        ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, result: { contents: [{ text: "[]" }] } })
        : new Response("", { status: 401 });
    };
    try {
      const refresh = async () => { fs.writeFileSync(path.join(dir, "mcp-auth.json"), JSON.stringify({ [`mcp__inkfinity|${URL}`]: entry("live") })); return "live"; };
      const t = new InkfinityTransport({ url: URL, board: "b", agent: "a", token: "dead", log: () => {}, refresh });
      assert.deepEqual(await Promise.all([t.readInbox(), t.readInbox()]), [[], []]);
    } finally { globalThis.fetch = real; }
  });
});

test("a server with an OAuth client of its own is left to pi", async () => {
  await withStore({ [`mcp__my_draw|${URL}`]: entry("dead") }, async (dir) => {
    fs.writeFileSync(path.join(dir, "mcp.json"), JSON.stringify({ mcpServers: { "my-draw": { url: URL, oauth: { clientId: "mine" } } } }));
    assert.equal(await piRefresher({ url: URL, packageDir: "/pi", load: () => assert.fail("must not refresh") })("dead"), null);
  });
});

test("a 401 with no newer token stored is refreshed, and the call goes out again", async () => {
  await withStore({ [`mcp__inkfinity|${URL}`]: entry("dead") }, async () => {
    const real = globalThis.fetch, sent = [];
    globalThis.fetch = async (_url, { headers, body }) => {
      sent.push(headers.authorization);
      return headers.authorization === "Bearer live"
        ? Response.json({ jsonrpc: "2.0", id: JSON.parse(body).id, result: { contents: [{ text: "[]" }] } })
        : new Response("", { status: 401 });
    };
    try {
      const asked = [];
      const t = new InkfinityTransport({ url: URL, board: "b", agent: "a", token: "dead", log: () => {}, refresh: async (stale) => { asked.push(stale); return "live"; } });
      assert.deepEqual(await t.readInbox(), []);
      assert.deepEqual(asked, ["dead"]);
      assert.deepEqual(sent, ["Bearer dead", "Bearer live"]);
    } finally { globalThis.fetch = real; }
  });
});

test("the refresh goes through pi's store, for the server pi stored the sign-in under", async () => {
  await withStore({ [`mcp__inkfinity|${URL}`]: entry("dead") }, async () => {
    let token = "dead", server, imported;
    const load = async (file) => {
      imported = file;
      return {
        McpOAuthCredentialStore: class { forServer(name) { server = name; return { load: async () => ({ tokens: { access_token: token } }) }; } },
        createMcpAuthProvider: () => ({ onUnauthorized: async ({ token: stale }) => { assert.equal(stale, "dead"); token = "live"; } }),
      };
    };
    assert.equal(await piRefresher({ url: URL, packageDir: "/pi", load })("dead"), "live");
    assert.equal(server, "inkfinity");
    assert.match(imported, /\/pi\/dist\/extensions\/mcp\/oauth\.js$/);
  });
});

test("a sign-in stored by an older pi, or a pi without this code, refreshes to nothing", async () => {
  await withStore({ [URL]: entry("dead") }, async () => {
    assert.equal(await piRefresher({ url: URL, packageDir: "/pi", load: () => assert.fail("must not touch it") })("dead"), null);
  });
  await withStore({ [`mcp__draw|${URL}`]: entry("dead") }, async () => {
    assert.equal(await piRefresher({ url: URL, packageDir: "/nowhere" })("dead"), null);
  });
});

test("pi's directory is found where the OS sets no HOME, as on Windows", () => {
  assert.equal(agentDir({}), path.join(os.homedir(), ".pi", "agent"));
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "~/kept" }), `${os.homedir()}/kept`);
  assert.equal(agentDir({ PI_CODING_AGENT_DIR: "/elsewhere" }), "/elsewhere");
});
