// Inkfinity protocol shapes — ONE place that knows what the server actually sends.
//
// The shim used to hand-copy the server's wire shapes into transport.mjs and index.ts: the
// channel payload, the inbox JSON, the resource-updated notification, `skills/list`. Every
// copy was a place drift could hide. This module is the single decoder; transport.mjs and
// skills.mjs call it, and the tests here pin each fixture to a line of the server source.
//
// Source of truth (read these before changing a shape):
//   ~/Projects/draw/src/sendNotice.ts          notifications/claude/channel payload
//   ~/Projects/draw/src/board/board.ts          SendEvent / Waiting / Inbox / SendNotice
//   ~/Projects/draw/src/protocol.ts             Inbox + Waiting types
//   ~/Projects/draw/src/mcp/server.ts           capabilities, inbox resource, open/send/listener
//   ~/Projects/draw/src/mcp/skills.ts           SEP-2640 skills/list entry
//   ~/Projects/draw/src/mcp/resources.test.ts   notifications/resources/updated { uri }
//   ~/Projects/draw/src/mcp/notify.test.ts      channel + inbox behaviour
//
// The stable internal shape every send-like value decodes to:
//   { id, from, to, text, raw }
// `id` is a string (`sent` is `send-12`; a tail's `id` is a number). `to` may be undefined.

/** The keys the server has used for each half of a send-like shape, most authoritative first. */
export const SEND_ID_KEYS = ["sent", "id"];
export const SEND_FROM_KEYS = ["from", "by", "author"];
export const SEND_TEXT_KEYS = ["content", "note", "text"];

/** First present (non-null) value of `keys` on `obj`. */
function first(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

const asText = (v) => (v === undefined || v === null ? undefined : String(v));

/** JSON.parse a string, or undefined when it is not JSON. */
function tryJson(text) {
  if (typeof text !== "string") return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

/**
 * Normalize one send-like value to `{ id, from, to, text, raw }`, or null.
 * Tolerates: a SendNotice/SendEvent (`sent`, `by`, `note`), a `listener`/inbox tail entry
 * (`id`, `sent`, `from`, `note`), the shim's own `{ content }`, plain text, and a channel
 * envelope (`{ content, meta }`) merged into its meta.
 */
export function normalizeSend(send) {
  if (send === undefined || send === null) return null;
  if (typeof send === "string") {
    const parsed = tryJson(send);
    if (parsed !== undefined) return normalizeSend(parsed);
    const text = send.trim();
    return text ? { id: undefined, from: undefined, to: undefined, text, raw: send } : null;
  }
  if (typeof send !== "object") return null;

  // A channel event nests everything but `content` under `meta` (sendNotice.ts:22-32).
  const envelope = send.meta && typeof send.meta === "object" ? send.meta : send;
  const id = first(envelope, SEND_ID_KEYS);
  const text = first(send, ["content"]) ?? first(envelope, SEND_TEXT_KEYS);
  return {
    id: id === undefined ? undefined : String(id),
    from: asText(first(envelope, SEND_FROM_KEYS)),
    to: asText(envelope.to),
    text: asText(text),
    raw: send,
  };
}

/**
 * Parse an inbox resource body to an array of normalized sends.
 * Accepts the body string, a `{ sends: [...] }` object, or a bare array; anything else is [].
 */
export function parseInbox(payload) {
  let body = payload;
  if (typeof body === "string") {
    const parsed = tryJson(body);
    if (parsed === undefined) return [];
    body = parsed;
  }
  const list = Array.isArray(body) ? body : body && typeof body === "object" ? body.sends : undefined;
  if (!Array.isArray(list)) return [];
  return list.map(normalizeSend).filter(Boolean);
}

/**
 * Parse a `notifications/claude/channel` params object to one normalized send, or null.
 * `content` is the body (outside `meta`); `meta` carries `sent`/`from`/`to` plus board stats.
 */
export function parseChannel(params) {
  const p = typeof params === "string" ? tryJson(params) : params;
  if (!p || typeof p !== "object") return null;
  const meta = p.meta && typeof p.meta === "object" ? p.meta : {};
  const normalized = normalizeSend({ ...meta, content: p.content ?? meta.note ?? p.text });
  return normalized && { ...normalized, raw: p };
}

/**
 * Parse a `notifications/resources/updated` params object to `{ uri, raw }`, or null.
 * The server sends exactly `{ uri }` (resources.test.ts:222, notify.test.ts:310-311); older
 * or wrapped forms nest it under `resource.uri`.
 */
export function parseResourceUpdated(params) {
  const p = typeof params === "string" ? tryJson(params) : params;
  const uri = p?.uri ?? p?.resource?.uri;
  return uri ? { uri: String(uri), raw: p } : null;
}

/** One file beside a skill, as SEP-2640 lists it (skills.ts:45). */
export function normalizeSkillResource(resource) {
  if (typeof resource === "string") return { uri: resource, raw: resource };
  if (!resource || typeof resource !== "object" || typeof resource.uri !== "string") return null;
  return {
    uri: resource.uri,
    ...(resource.digest !== undefined ? { digest: resource.digest } : {}),
    ...(typeof resource.size === "number" ? { size: resource.size } : {}),
    raw: resource,
  };
}

/** One SEP-2640 skill entry to `{ root, name, description, resources, raw }`, or null. */
export function normalizeSkill(skill) {
  if (!skill || typeof skill !== "object" || typeof skill.uri !== "string") return null;
  const uri = skill.uri;
  const root = uri.endsWith("/SKILL.md") ? uri.slice(0, -"/SKILL.md".length) : uri.replace(/\/[^/]*$/, "");
  const frontmatter = skill.frontmatter && typeof skill.frontmatter === "object" ? skill.frontmatter : {};
  return {
    root,
    name: frontmatter.name,
    description: frontmatter.description,
    resources: (Array.isArray(skill.resources) ? skill.resources : []).map(normalizeSkillResource).filter(Boolean),
    raw: skill,
  };
}

/**
 * Parse a `skills/list` result (SEP-2640) to normalized skills. Accepts the result object,
 * a `{ skills: [...] }` body, or a bare array; anything else is [] (skills.ts:216-229).
 */
export function parseSkillsList(result) {
  const body = typeof result === "string" ? tryJson(result) : result;
  const list = Array.isArray(body) ? body : body && typeof body === "object" ? body.skills : undefined;
  if (!Array.isArray(list)) return [];
  return list.map(normalizeSkill).filter(Boolean);
}

/**
 * The `open` tool's arguments. `open` takes `boardName`, while every other board tool takes
 * `board` (server.ts:2088); centralizing the key keeps that quirk in one place. Empty
 * optional fields are omitted, as the server's `BoardName.optional()` expects.
 */
export function openArguments({ boardName, agent, avatar, name } = {}) {
  return {
    ...(boardName ? { boardName } : {}),
    ...(agent ? { agent } : {}),
    ...(avatar ? { avatar } : {}),
    ...(name ? { name } : {}),
  };
}
