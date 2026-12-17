// Identity: who this session is on the board. The board routes Sends by agent id and requires a
// unique display name, and both default to the session — so neither can be resolved at load time.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Env } from "./config";

export interface Identity {
  agent: string;
  name: string;
}

export const kebab = (s: string): string =>
  String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

export function initialIdentity(env: Env = process.env, pid: number = process.pid): Identity {
  const agent = kebab(env.PI_INKFINITY_AGENT || `pi-${pid}`) || `pi-${pid}`;
  // The board wants a unique display name; a collision makes `open` refuse and leaves the session
  // unnamed (unreachable by `send`). Default it to the agent id, which is unique per session.
  return { agent, name: (env.PI_INKFINITY_NAME || agent).slice(0, 32) };
}

// pi's action methods (getSessionName etc.) throw during extension loading, so identity is
// resolved lazily, on first use (session_start), never at load time.
export function resolveIdentity(pi: ExtensionAPI, identity: Identity, env: Env = process.env): void {
  if (env.PI_INKFINITY_AGENT) return; // explicit agent id: leave both values alone
  const n = kebab(`pi-${pi.getSessionName() || process.pid}`);
  if (n) {
    identity.agent = n;
    if (!env.PI_INKFINITY_NAME) identity.name = n.slice(0, 32);
  }
}
