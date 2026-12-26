// Send surfacing: filter to this session, dedupe, inject, and wake a turn if idle.
import { link, type ShimState } from "./state";
import type { Send } from "./types";

/** Whether a Send is for this session. The server routes precisely; this is defense in depth. */
export function isMine(state: ShimState, s: Send): boolean {
  const to = s.to;
  if (!to) return true;
  return to === state.agent || to === state.name || to === `@${state.agent}` || String(to).endsWith(`/${state.agent}`);
}

/** Surface Sends: inject a message and, if idle, wake a turn. Deduped by the send id. */
export function surfaceSends(state: ShimState, sends: Send[]): void {
  const surfaced = state.surfaced;
  const fresh = sends.filter((s) => s && s.id && isMine(state, s) && !surfaced.has(s.id));
  for (const s of fresh) surfaced.add(s.id!);
  if (!fresh.length) return;
  if (surfaced.size > 500) surfaced.clear(); // never grow without bound

  state.unread = false;
  const text = fresh.map((s) => {
    const from = s.from ? `${s.from} → ` : "";
    const body = s.text ?? JSON.stringify(s.raw);
    return `[board] ${from}${body}`;
  }).join("\n") + `\n(${link(state)})`;

  wake(state, text, { sends: fresh });
}

/**
 * Wake for a Send the shim was told of and could not read. Once until one is read again: the agent's own
 * Inkfinity tools read it, and signing in there is what mends the shim.
 */
export function surfaceUnread(state: ShimState, why: string): void {
  if (state.unread) return;
  state.unread = true;
  wake(
    state,
    `[board] A message for you is waiting on board ${state.board}, but it could not be read here (${why}). ` +
      `Read it with the Inkfinity listener tool: board "${state.board}", agent "${state.agent}", wait 5.\n(${link(state)})`,
    { unread: true },
  );
}

function wake(state: ShimState, content: string, details: Record<string, unknown>): void {
  state.pi.sendMessage(
    { customType: "inkfinity", content, display: true, details },
    state.busy ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: true },
  );
}
