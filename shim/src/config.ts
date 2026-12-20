// Config: the shim's environment, read once. The board is not here — it is mutable
// (`board_follow`) and lives on the session state, so every derived link reads the current one.
import { DEFAULT_URL, DEFAULT_BOARD } from "./transport.mjs";

export type Env = Record<string, string | undefined>;

export interface ShimConfig {
  /** MCP endpoint. */
  readonly url: string;
  /** The board this session starts on; `board_follow` moves the state's copy. */
  readonly initialBoard: string;
  /** Skills filter: "all", "library", "off", or a comma list of skill names. */
  readonly skills: string;
  /** Disable the subscription wake entirely. */
  readonly nowake: boolean;
  /** Log the transport to stderr. */
  readonly debug: boolean;
}

export function loadConfig(env: Env = process.env): ShimConfig {
  return {
    url: env.PI_INKFINITY_URL || DEFAULT_URL,
    initialBoard: env.PI_INKFINITY_BOARD || DEFAULT_BOARD,
    skills: env.PI_INKFINITY_SKILLS ?? "all",
    nowake: env.PI_INKFINITY_NOWAKE === "1",
    debug: env.PI_INKFINITY_DEBUG === "1",
  };
}
