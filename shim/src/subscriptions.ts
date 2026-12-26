// The receive side: open the board's inbox stream and route its events.
import { boardTransport, log, type ShimState } from "./state";
import { surfaceSends, surfaceUnread } from "./surface";
import { parseChannel } from "./protocol.mjs";
import { readToWake } from "./wake.mjs";
import type { Send } from "./types";

interface ResourceUpdatedParams {
  uri?: string;
}

export async function openInboxSubscription(state: ShimState): Promise<void> {
  const t = await boardTransport(state);
  if (state.closed) return t.close(); // the session ended while this one was connecting
  await t.subscribeInbox();
  t.startHeartbeat({ everyMs: Number(process.env.PI_INKFINITY_HEARTBEAT_MS) || 60000 });
  t.listen().catch((e: Error) => log(state, "listen ended:", e?.message));

  // The body arrives inline on this channel; `meta` carries the routing fields.
  t.on("notifications/claude/channel", (p: unknown) => {
    const send = parseChannel(p);
    if (send) surfaceSends(state, [send]);
  });
  const stopped = () => state.closed;
  const surface = (sends: Send[]) => surfaceSends(state, sends);
  t.on("notifications/resources/updated", async (p: ResourceUpdatedParams) => {
    if (p?.uri !== t.inbox) return;
    await readToWake(() => t.readInbox(), surface, (e: Error) => {
      log(state, "inbox read failed:", e.message);
      surfaceUnread(state, e.message);
    }, { stopped });
  });
  t.on("notifications/resources/list_changed", () => { state.dirty = true; });
  // After any reconnect, Sends that landed while the stream was down sit only in the inbox. Nothing says one does,
  // so a read that keeps failing is only logged.
  t.on("inkfinity/resync", () =>
    readToWake(() => t.readInbox(), surface, (e: Error) => log(state, "resync read failed:", e.message), { stopped }));
}
