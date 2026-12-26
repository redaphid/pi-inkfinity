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

  const text = fresh.map((s) => {
    const from = s.from ? `${s.from} → ` : "";
    const body = s.text ?? JSON.stringify(s.raw);
    return `[board] ${from}${body}`;
  }).join("\n") + `\n(${link(state)})`;

  state.pi.sendMessage(
    { customType: "inkfinity", content: text, display: true, details: { sends: fresh } },
    state.busy ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: true },
  );
}
