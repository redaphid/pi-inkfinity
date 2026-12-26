// One mutable object holds the session. In particular `board` lives here, not at module scope:
// `board_follow` moves it and every derived link reads the current value.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { InkfinityTransport } from "./transport.mjs";
import { piRefresher } from "./auth.mjs";
import type { ShimConfig } from "./config";
import { initialIdentity } from "./identity";

export interface ShimState {
  readonly pi: ExtensionAPI;
  readonly config: ShimConfig;
  board: string;
  agent: string;
  name: string;
  transport?: InkfinityTransport;
  connecting?: Promise<InkfinityTransport>;
  ctx?: ExtensionContext;
  busy: boolean;
  dirty: boolean;
  /** A wake for a Send that could not be read went out, and none was read since. */
  unread: boolean;
  /** Token refreshes under way; never rejects. */
  refreshing?: Promise<unknown>;
  /** The session is over: stop reconnecting. */
  closed: boolean;
  /** Send ids already surfaced, so a re-delivered Send wakes only once. */
  readonly surfaced: Set<string>;
}

export function createState(pi: ExtensionAPI, config: ShimConfig): ShimState {
  const identity = initialIdentity();
  return {
    pi,
    config,
    board: config.initialBoard,
    agent: identity.agent,
    name: identity.name,
    busy: false,
    dirty: false,
    closed: false,
    unread: false,
    surfaced: new Set<string>(),
  };
}

export function log(state: ShimState, ...args: unknown[]): void {
  if (state.config.debug) console.error("[inkfinity]", ...args);
}

export function link(state: ShimState): string {
  return `${new globalThis.URL(state.config.url).origin}/b/${state.board}`;
}

/**
 * pi's own refresh, remembered while it runs so a shutdown can wait for it. An ended session gets no token: its calls
 * must stop there, since a retried inbox read would take a Send that the next session is owed.
 */
function refresher(state: ShimState): (stale: string) => Promise<string | null> {
  const refresh = piRefresher({ url: state.config.url, packageDir: getPackageDir(), log: (...a: unknown[]) => log(state, ...a) });
  return (stale) => {
    if (state.closed) return Promise.resolve(null);
    const running = refresh(stale);
    state.refreshing = Promise.all([state.refreshing, running]);
    return running.then((token) => (state.closed ? null : token));
  };
}

export function boardTransport(state: ShimState): Promise<InkfinityTransport> {
  if (state.connecting) return state.connecting;
  // Cleared on failure, so the next caller (or keepConnecting) tries again.
  state.connecting = (async () => {
    const t = new InkfinityTransport({
      url: state.config.url,
      board: state.board,
      agent: state.agent,
      name: state.name,
      refresh: refresher(state),
      log: (...a: unknown[]) => log(state, ...a),
    });
    await t.connect({ announce: true });
    state.transport = t;
    log(state, "connected", state.board, "as", state.agent, `(${state.name})`);
    return t;
  })();
  const mine = state.connecting;
  mine.catch(() => { if (state.connecting === mine) state.connecting = undefined; });
  return mine;
}
