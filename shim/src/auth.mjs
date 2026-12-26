// The access token, kept fresh the way pi keeps it.
//
// Inkfinity's access tokens live 15 minutes, and pi refreshes one only when its own MCP client sends
// a request. An idle pi sends none, so a shim that only re-reads pi's file holds a dead token from the
// quarter hour on: the listen stream still delivers a Send, the inbox read answers 401, and the agent
// sleeps through it. So the shim asks pi's own credential store for a token, which refreshes it
// under the same cross-process lock. Refresh tokens rotate, so a second refresher without that lock
// would sign the person out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Where pi keeps its state, found as pi finds it: Windows sets no HOME, so the OS names the home directory. */
export const agentDir = (env = process.env) =>
  env.PI_CODING_AGENT_DIR?.replace(/^~(?=$|[\\/])/, os.homedir()) || path.join(os.homedir(), ".pi", "agent");

/**
 * pi's stored sign-in for `url`: the entry whose token lives longest. The same server can be stored
 * under more than one name (a rename leaves the old entry behind), and the stale twin is what 401s.
 */
export function storedSignIn(url, dir = agentDir()) {
  const store = JSON.parse(fs.readFileSync(path.join(dir, "mcp-auth.json"), "utf8"));
  let best = null;
  for (const [key, entry] of Object.entries(store)) {
    if (entry?.serverUrl !== url || !entry?.tokens?.access_token) continue;
    const at = Number(entry.tokensExpireAt ?? 0);
    if (!best || at >= best.at) best = { key, token: entry.tokens.access_token, at };
  }
  return best;
}

/** pi's name for the server a store key belongs to, or null for the key by URL alone that older versions wrote. */
const serverOf = (key) => /^mcp__(.+?)\|/.exec(key)?.[1] ?? null;

/**
 * Whether `mcp.json` gives the server an OAuth client of its own. pi stores no such client beside the tokens, and a
 * refresh sent as another client can end the sign-in, so those are left to pi.
 */
const hasOwnClient = (name) =>
  [path.join(agentDir(), "mcp.json"), path.join(process.cwd(), ".pi", "mcp.json")].some((file) => {
    if (!fs.existsSync(file)) return false;
    const { mcpServers = {} } = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return Object.entries(mcpServers).some(([server, config]) => server.replace(/-/g, "_") === name && config?.oauth);
  });

/**
 * Refreshes through pi's own MCP sign-in code, found in the running pi's package. Returns
 * `async (stale) => token`, the token to use in place of `stale`, or null where this pi has no such code
 * or the sign-in is over.
 */
export function piRefresher({ url, packageDir, load = (file) => import(file), log = () => {} }) {
  let code;
  return async (stale) => {
    try {
      const name = serverOf(storedSignIn(url)?.key ?? "");
      if (!name || hasOwnClient(name)) return null;
      code ??= load(pathToFileURL(path.join(packageDir, "dist", "extensions", "mcp", "oauth.js")).href);
      const { McpOAuthCredentialStore, createMcpAuthProvider } = await code;
      const store = new McpOAuthCredentialStore().forServer(name, url);
      const provider = createMcpAuthProvider({ serverUrl: url, store, settings: () => ({}), onChallenge: () => {} });
      // What pi's own client does on a 401: a token another process refreshed meanwhile is used as it is.
      await provider.onUnauthorized({ response: new Response(null, { status: 401 }), serverUrl: url, token: stale, fetch: globalThis.fetch });
      return (await store.load())?.tokens?.access_token ?? null;
    } catch (e) {
      code = undefined;
      log("token refresh failed:", e?.message ?? e);
      return null;
    }
  };
}
