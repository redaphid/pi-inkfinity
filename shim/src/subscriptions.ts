// The receive side: open the board's inbox stream and route its events.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { boardTransport, log, type ShimState } from "./state";
import { surfaceSends, surfaceUnread } from "./surface";
import { parseChannel } from "./protocol.mjs";
import { readToWake } from "./wake.mjs";
import type { Send } from "./types";

interface ResourceUpdatedParams {
  uri?: string;
}

export async function openInboxSubscription(state: ShimState, ctx: ExtensionContext): Promise<void> {
  const t = await boardTransport(state);
  if (state.closed) return t.close(); // the session ended while this one was connecting
  await t.subscribeInbox();
  t.startHeartbeat({ everyMs: Number(process.env.PI_INKFINITY_HEARTBEAT_MS) || 60000 });
  t.listen({ signal: ctx.signal }).catch((e: Error) => log(state, "listen ended:", e?.message));

  // The body arrives inline on this channel; `meta` carries the routing fields.
  t.on("notifications/claude/channel", (p: unknown) => {
    const send = parseChannel(p);
    if (send) surfaceSends(state, [send]);
  });
  t.on("notifications/resources/updated", async (p: ResourceUpdatedParams) => {
    if (p?.uri !== t.inbox) return;
    await readToWake(
      () => t.readInbox(),
      (sends: Send[]) => surfaceSends(state, sends),
      (e: Error) => { log(state, "inbox read failed:", e.message); surfaceUnread(state, e.message); },
    );
  });
  t.on("notifications/resources/list_changed", () => { state.dirty = true; });
  // After any reconnect, Sends that landed while the stream was down sit only in the inbox.
  t.on("inkfinity/resync", async () => {
    try { surfaceSends(state, await t.readInbox()); }
    catch (e) { log(state, "resync read failed:", (e as Error).message); }
  });
}
