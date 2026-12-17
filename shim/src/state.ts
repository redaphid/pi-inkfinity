// One mutable object holds the session. In particular `board` lives here, not at module scope:
// `board_follow` moves it and every derived link reads the current value.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { InkfinityTransport } from "./transport.mjs";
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
    surfaced: new Set<string>(),
  };
}

export function log(state: ShimState, ...args: unknown[]): void {
  if (state.config.debug) console.error("[inkfinity]", ...args);
}

export function link(state: ShimState): string {
  return `${new globalThis.URL(state.config.url).origin}/b/${state.board}`;
}

export function boardTransport(state: ShimState): Promise<InkfinityTransport> {
  if (state.connecting) return state.connecting;
  // Deliberately never cleared on failure: one connect attempt per session, matching pi's session
  // lifecycle (session_shutdown resets it).
  state.connecting = (async () => {
    const t = new InkfinityTransport({
      url: state.config.url,
      board: state.board,
      agent: state.agent,
      name: state.name,
      log: (...a: unknown[]) => log(state, ...a),
    });
    await t.connect({ announce: true });
    state.transport = t;
    log(state, "connected", state.board, "as", state.agent, `(${state.name})`);
    return t;
  })();
  return state.connecting;
}
