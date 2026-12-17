// The receive side: open the board's inbox stream and route its events.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { boardTransport, log, type ShimState } from "./state";
import { surfaceSends } from "./surface";
import type { SendRecord } from "./types";

interface ClaudeChannelParams {
  content?: string;
  meta?: SendRecord;
}

interface ResourceUpdatedParams {
  uri?: string;
}

/** Read the inbox resource's `sends`; a malformed body throws, as before, so the caller logs it. */
function readSends(text: string): SendRecord[] {
  return (JSON.parse(text) as { sends?: SendRecord[] })?.sends ?? [];
}

export async function openInboxSubscription(state: ShimState, ctx: ExtensionContext): Promise<void> {
  const t = await boardTransport(state);
  await t.subscribeInbox();
  t.listen({ signal: ctx.signal }).catch((e: Error) => log(state, "listen ended:", e?.message));

  // The body arrives inline on this channel; `meta` carries the routing fields.
  t.on("notifications/claude/channel", (p: ClaudeChannelParams) => {
    const meta = p?.meta ?? {};
    surfaceSends(state, [{ ...meta, content: p?.content ?? meta.note }]);
  });
  t.on("notifications/resources/updated", async (p: ResourceUpdatedParams) => {
    if (p?.uri !== t.inbox) return;
    try { surfaceSends(state, readSends(await t.readResource(t.inbox))); }
    catch (e) { log(state, "inbox read failed:", (e as Error).message); }
  });
  t.on("notifications/resources/list_changed", () => { state.dirty = true; });
  // After any reconnect, Sends that landed while the stream was down sit only in the inbox.
  t.on("inkfinity/resync", async () => {
    try { surfaceSends(state, readSends(await t.readResource(t.inbox))); }
    catch (e) { log(state, "resync read failed:", (e as Error).message); }
  });
}
