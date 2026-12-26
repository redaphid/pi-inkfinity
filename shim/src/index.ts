// pi-inkfinity-shim — two adapters, nothing else.
//
//   1. RESOURCE SUBSCRIPTIONS. pi's MCP client connects Inkfinity and uses its tools, but it
//      only listens for `*/list_changed`; it drops `notifications/resources/updated`. So a Send
//      on the board never reaches the model. This adapter owns one extra connection, subscribes
//      to the board's inbox, holds the GET event stream open, and wakes a turn on a Send.
//
//   2. SKILLS. Inkfinity advertises the SEP-2640 skills extension and serves a skill library;
//      pi has no SEP-2640 support and its own on-disk skill loader. This adapter enumerates the
//      library over MCP (`skills/list`), materializes it into a digest-keyed cache, and hands pi
//      that directory from `resources_discover` — so board skills become first-class native skills
//      with no git clone and no translation.
//
// No git. No clone. No swarm. No renderer. Those are separate, later decisions.
//
// This file is the composition root: it builds one state object, wires the lifecycle events, and
// hands the rest to the focused modules (config, identity, subscriptions, surface, skills, tools).
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config";
import { createState, log } from "./state";
import { resolveIdentity } from "./identity";
import { openInboxSubscription } from "./subscriptions";
import { keepConnecting } from "./wake.mjs";
import { registerSkillsDiscovery } from "./skills-discovery";
import { registerBoardTools, registerInkfinityCommand } from "./tools";

export default function (pi: ExtensionAPI) {
  const state = createState(pi, loadConfig());

  // A turn may read the inbox with its own tools, so the next Send that can't be read here wakes again.
  pi.on("agent_start", () => { state.busy = true; state.unread = false; });
  pi.on("agent_settled", () => {
    state.busy = false;
    state.unread = false;
    if (!state.dirty) return;
    state.dirty = false;
    state.ctx?.ui.notify("Inkfinity skills changed upstream — run /reload to pick them up.", "info");
  });

  pi.on("session_start", async (_event, ctx: ExtensionContext) => {
    state.ctx = ctx;
    // Identity needs the session name, which pi's action methods only expose after load — see
    // identity.ts. Resolve it here, on the first session_start, and never at module scope.
    try { resolveIdentity(pi, state); } catch (e) { log(state, "identity:", (e as Error).message); }
    // Every reason connects: /new, /resume and /fork shut the old session's extension down and start a new one.
    if (state.config.nowake) { ctx.ui.setStatus("inkfinity", `board: ${state.board} (wake off)`); return; }
    ctx.ui.setStatus("inkfinity", `board: ${state.board}`);
    // Not awaited: pi waits for this handler, and a board that is down must not hold the session up.
    void keepConnecting(() => openInboxSubscription(state), {
      stopped: () => state.closed,
      failed: (e: Error, tries: number) => {
        log(state, "connect failed:", e.message);
        if (tries === 0) state.ctx?.ui.notify(`Inkfinity: ${e.message} (trying again)`, "warning");
        state.ctx?.ui.setStatus("inkfinity", `board: ${state.board} (offline)`);
      },
    }).then(() => state.ctx?.ui.setStatus("inkfinity", `board: ${state.board}`));
  });

  // Tell the model who it is on the board. The shim's session and pi's own `inkfinity` MCP session are
  // different sessions; a Send is addressed to THIS name, so the model must `open`/`say` as it.
  pi.on("before_agent_start", (event) => {
    if (state.config.nowake) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\nInkfinity: you are reachable on board "${state.board}" as agent "${state.agent}" (display name "${state.name}"). ` +
        `When you use the Inkfinity tools, pass agent "${state.agent}" so replies and Sends reach you. Use board_follow to move to another board.`,
    };
  });

  pi.on("session_shutdown", async () => {
    state.closed = true;
    state.transport?.close();
    state.transport = undefined;
    state.connecting = undefined;
    state.ctx = undefined;
    // pi waits for this. A refresh cut off after the server rotated the token would lose the person's sign-in.
    await state.refreshing;
  });

  registerSkillsDiscovery(pi, state);
  registerBoardTools(pi, state);
  registerInkfinityCommand(pi, state);
}
