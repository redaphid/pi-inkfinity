// Inkfinity transport, the board's push that pi's built-in MCP client drops.
//
// The spec is MCP 2026-07-28 (the v2 line). A v2 client sends no `initialize` and no
// `Mcp-Session-Id`. Its revision, `clientInfo` and capabilities ride in every request's `_meta`,
// and wake is one `subscriptions/listen` stream the server pushes `notifications/resources/updated`
// down, with a `: keepalive` comment every 15 s so an idle stream stays open. We speak that
// directly, so the shim is a first-class v2 client, the same revision Inkfinity's own core speaks, never
// the deprecated 2025-11-25 handshake (`initialize` plus `resources/subscribe` on a GET SSE stream).
import fs from "node:fs";
import { parseInbox, openArguments } from "./protocol.mjs";

const DEFAULT_URL = "https://draw.hypnodroid.com/mcp";
const DEFAULT_BOARD = "cc-inkfinity-movement";
/** The one revision this transport speaks, and every request names it in `_meta`. */
const PROTOCOL = "2026-07-28";

/** The `_meta` every v2 request carries, naming the revision and this client, with no capabilities. */
const metaOf = (client) => ({
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
  "io.modelcontextprotocol/clientInfo": { name: client, version: "0.2.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

/** SEP-2243: the `Mcp-Name` header mirrors this `params` field for each method (the SDK's own table). */
const NAME_SOURCE = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
  "tasks/get": "taskId",
  "tasks/update": "taskId",
  "tasks/cancel": "taskId",
};

function parseSSE(text) {
  const out = [];
  for (const block of text.split(/\n\n/)) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* keep-alive comment */ }
  }
  return out;
}

// The same server can be stored under more than one key (a rename leaves the old entry behind), and
// pi refreshes by rewriting one entry's access_token. Take the entry whose token lives longest,
// never the first match. The stale twin is what 401s a long-lived shim.
function tokenEntry(url) {
  const file = `${process.env.HOME}/.pi/agent/mcp-auth.json`;
  const store = JSON.parse(fs.readFileSync(file, "utf8"));
  let best = null;
  for (const entry of Object.values(store)) {
    if (entry?.serverUrl !== url || !entry?.tokens?.access_token) continue;
    const at = Number(entry.tokensExpireAt ?? 0);
    if (!best || at >= best.at) best = { token: entry.tokens.access_token, at };
  }
  return best;
}

function readToken(url) {
  if (process.env.PI_INKFINITY_TOKEN) return process.env.PI_INKFINITY_TOKEN;
  const best = tokenEntry(url);
  if (best) return best.token;
  throw new Error(`no stored MCP credential for ${url}; run /mcp login inkfinity in pi, or set PI_INKFINITY_TOKEN`);
}

export class InkfinityTransport {
  /** @param {{url?:string, board?:string, agent?:string, name?:string, avatar?:object, token?:string, instance?:string, log?:(...a:any[])=>void}} opts */
  constructor(opts = {}) {
    this.url = opts.url || process.env.PI_INKFINITY_URL || DEFAULT_URL;
    this.board = opts.board || process.env.PI_INKFINITY_BOARD || DEFAULT_BOARD;
    this.agent = opts.agent || process.env.PI_INKFINITY_AGENT || `pi-${process.pid}`;
    this.name = opts.name ?? process.env.PI_INKFINITY_NAME ?? null;
    // A stable per-process instance, so two pi sessions never share one 2026-07-28 session.
    this.instance = opts.instance || process.env.PI_INKFINITY_INSTANCE || `${process.pid}-${Date.now()}`;
    this.clientName = opts.clientName || `pi-inkfinity-shim/${this.agent}`;
    this.opened = null;
    this.avatar = opts.avatar || { paths: [{ d: "M4 12 H20 M12 4 V20", stroke: "#8a6d1f", width: 2 }] };
    this.log = opts.log || ((...a) => console.log("[inkfinity]", ...a));
    this.token = opts.token || null;
    this.inbox = this.#inboxFor(this.board);
    this.connected = false;
    this.timeoutMs = opts.timeoutMs ?? 30000;
    // A healthy stream sends a `: keepalive` comment every 15 s, so an idle bound past that detects a half-open one.
    this.idleMs = opts.idleMs ?? 300000;
    this.announce = true;
    this.lastBeat = 0;
    this.#id = 0;
    this.#reconnecting = null;
    this.#beat = null;
    this.#handlers = new Map();
    this.#closed = false;
    this.#ctrl = null;
    this.#restarting = false;
  }
  #beat; #id; #reconnecting; #handlers; #closed; #ctrl; #restarting;

  #inboxFor(board) { return `draw://boards/${board}/inbox`; }

  headers(extra = {}) {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.token}`,
      "mcp-protocol-version": PROTOCOL,
      "inkfinity-instance": this.instance,
      ...extra,
    };
  }

  // Pull pi's newest stored token before each request. Access tokens live ~15 min; pi rewrites the
  // file on refresh, so re-reading keeps a long-lived shim from dying on the first rotation.
  #pickToken() {
    if (process.env.PI_INKFINITY_TOKEN) return;
    try {
      const best = tokenEntry(this.url);
      if (best && best.token !== this.token) this.token = best.token;
    } catch { /* keep the current token */ }
  }

  /**
   * POST one JSON-RPC message; the caller reads the Response (a JSON reply, an SSE stream, or a
   * failure). Picks up pi's newest token, and on a 401 refreshes once and retries with the same signal.
   */
  async post(message, extraHeaders = {}, { retried = false, signal } = {}) {
    this.#pickToken();
    const res = await fetch(this.url, {
      method: "POST", headers: this.headers(extraHeaders), body: JSON.stringify(message),
      signal: signal ?? AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 401) {
      if (!retried && !process.env.PI_INKFINITY_TOKEN) {
        let fresh = null;
        try { fresh = readToken(this.url); } catch { /* fall through */ }
        if (fresh && fresh !== this.token) { this.token = fresh; return this.post(message, extraHeaders, { retried: true, signal }); }
      }
      throw new Error("Inkfinity rejected the token; run /mcp login inkfinity");
    }
    return res;
  }

  /** One request, answered: its JSON-RPC result, or a throw on an HTTP failure or an error reply. */
  async rpc(method, params = {}) {
    const id = ++this.#id;
    // SEP-2243 requires Mcp-Method and (for these methods) Mcp-Name on every modern request POST.
    const source = NAME_SOURCE[method];
    const name = source && typeof params[source] === "string" ? params[source] : undefined;
    const res = await this.post(
      { jsonrpc: "2.0", id, method, params: { ...params, _meta: metaOf(this.clientName) } },
      { "mcp-method": method, ...(name ? { "mcp-name": name } : {}) },
    );
    const text = await res.text();
    const msgs = text.includes("data:") ? parseSSE(text) : (() => { try { return [JSON.parse(text)]; } catch { return []; } })();
    // A refusal can arrive as an HTTP failure with a JSON-RPC error whose id is null, so read the body first.
    const error = msgs.find((m) => m.error)?.error;
    if (!res.ok) throw new Error(error?.message ? `${method}: ${error.message}` : `HTTP ${res.status}`);
    const hit = msgs.find((m) => m.id === id);
    if (hit?.error) throw new Error(`${method}: ${hit.error.message ?? JSON.stringify(hit.error)}`);
    return hit?.result;
  }

  /** v2 has no handshake: read the token, then announce on the board so the agent is reachable. */
  async connect({ announce = true } = {}) {
    this.announce = announce;
    this.token = this.token || readToken(this.url);
    this.connected = true;
    if (announce) {
      // `open` takes boardName, not the `board` every other tool takes. protocol.mjs owns that key.
      // A tool error comes back as `isError`, not a JSON-RPC error, so check it. A refused open
      // (a display name that is taken) would otherwise leave this session unnamed and unreachable.
      const r = await this.rpc("tools/call", { name: "open", arguments:
        openArguments({ boardName: this.board, agent: this.agent, avatar: this.avatar, name: this.name }),
      });
      const text = r?.content?.[0]?.text ?? "";
      if (r?.isError) throw new Error(`open refused: ${text.slice(0, 300)}`);
      this.opened = text;
    }
    return null;
  }

  /** Re-read the token, re-open, and restart the stream. One at a time; callers share it. */
  reconnect() {
    if (this.#reconnecting) return this.#reconnecting;
    this.#reconnecting = (async () => {
      try {
        this.#pickToken();
        await this.connect({ announce: this.announce });
        this.#restart();
      } finally { this.#reconnecting = null; }
    })();
    return this.#reconnecting;
  }

  /** Move this session (and its wake stream) to another board. */
  async setBoard(board) {
    if (board === this.board) return;
    const prev = [this.board, this.inbox];
    this.board = board; this.inbox = this.#inboxFor(board);
    try {
      const r = await this.rpc("tools/call", { name: "open", arguments:
        openArguments({ boardName: board, agent: this.agent, avatar: this.avatar, name: this.name }),
      });
      if (r?.isError) throw new Error(`open refused: ${(r?.content?.[0]?.text ?? "").slice(0, 300)}`);
    } catch (e) {
      [this.board, this.inbox] = prev;
      throw e;
    }
    this.#restart();
    this.dispatch({ method: "inkfinity/resync", params: {} });
  }

  /** On v2 the listen stream IS the subscription, so (re)start it for the current inbox. */
  async subscribeInbox() { this.#restart(); }
  async unsubscribeInbox() { /* v2 has no separate unsubscribe, since the stream's lifetime is the subscription */ }

  /** Call an Inkfinity MCP tool (adds the board argument). */
  async call(tool, args = {}) {
    const r = await this.rpc("tools/call", { name: tool, arguments: { board: this.board, ...args } });
    return { text: r?.content?.[0]?.text ?? "", isError: !!r?.isError, raw: r };
  }

  /** Read an MCP resource (also drains/acks a board inbox). Returns its text. */
  async readResource(uri) {
    const r = await this.rpc("resources/read", { uri });
    return r?.contents?.[0]?.text ?? "";
  }

  /**
   * Read this session's inbox and decode it through protocol.mjs. Returns the stable
   * `{ id, from, to, text, raw }` array; never throws on a shape it cannot parse (that is []).
   * Reading acks the Sends, exactly as readResource does.
   */
  async readInbox() {
    return parseInbox(await this.readResource(this.inbox));
  }

  on(method, handler) {
    const set = this.#handlers.get(method) ?? new Set();
    set.add(handler); this.#handlers.set(method, set);
    return () => set.delete(handler);
  }

  dispatch(msg) {
    for (const h of this.#handlers.get(msg.method) ?? []) { try { h(msg.params, msg); } catch (e) { this.log("handler error", e?.message); } }
    for (const h of this.#handlers.get("*") ?? []) { try { h(msg); } catch { /* ignore */ } }
  }

  /** End the current stream so `listen` opens a fresh one for the current inbox, without backoff. */
  #restart() { this.#restarting = true; try { this.#ctrl?.abort(); } catch { /* already gone */ } }

  /**
   * Hold the v2 listen stream open, reconnecting on drop. Resolves when closed. A healthy stream
   * sends a `: keepalive` comment every 15 s, so the idle bound detects a half-open one instead.
   */
  async listen({ signal } = {}) {
    const backoff = [1000, 5000, 30000];
    let tries = 0;
    while (!this.#closed) {
      this.#ctrl = new AbortController();
      const onAbort = () => this.#ctrl.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const id = ++this.#id;
        const res = await this.post(
          {
            jsonrpc: "2.0", id, method: "subscriptions/listen",
            params: { notifications: { resourceSubscriptions: [this.inbox] }, _meta: metaOf(this.clientName) },
          },
          { accept: "text/event-stream", "mcp-method": "subscriptions/listen" },
          { signal: this.#ctrl.signal },
        );
        // Inkfinity answers a refusal as JSON-RPC with HTTP 200, so classify by content type, not status alone.
        const type = res.headers.get("content-type") ?? "";
        if (!res.ok || !type.includes("text/event-stream") || !res.body) {
          const text = await res.text().catch(() => "");
          const parsed = (() => { try { return JSON.parse(text); } catch { return null; } })();
          throw new Error(parsed?.error?.message ? `listen: ${parsed.error.message}` : `listen ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
        }
        tries = 0;
        // Anything sent while the stream was down is only in the inbox, so have the owner re-read it.
        this.dispatch({ method: "inkfinity/resync", params: {} });
        const rd = res.body.getReader(), dec = new TextDecoder();
        let buf = "", idle;
        for (;;) {
          const { value, done } = await Promise.race([
            rd.read(),
            new Promise((_, reject) => { idle = setTimeout(() => reject(new Error("stream idle")), this.idleMs); idle.unref?.(); }),
          ]).finally(() => clearTimeout(idle));
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const d = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
            if (d) { try { this.dispatch(JSON.parse(d)); } catch { /* keep-alive */ } }
          }
        }
      } catch (e) {
        if (this.#closed) break;
        this.log("listen stream dropped:", e?.message ?? e);
      } finally { this.#ctrl = null; signal?.removeEventListener("abort", onAbort); }
      if (this.#closed) break;
      const deliberate = this.#restarting; this.#restarting = false;
      const wait = deliberate ? 0 : backoff[Math.min(tries++, backoff.length - 1)];
      if (wait) { this.log(`re-listening in ${wait}ms`); await new Promise((r) => { const t = setTimeout(r, wait); t.unref?.(); }); }
    }
  }

  /**
   * Keep this agent on the board's roster. The server lists an agent while it was active in the
   * last 5 minutes (board.ts LIVE_MS), so a quiet session would drop off. Any tool call counts as
   * activity; `read({presence})` is the cheapest and never reaches the model. A failed beat is not
   * fatal, since post() already rebuilds a dead session, and the next beat retries.
   */
  startHeartbeat({ everyMs = 60000, onBeat } = {}) {
    this.stopHeartbeat();
    const beat = async () => {
      if (this.#closed || this.#reconnecting) return;
      try { await this.call("read", { presence: true }); this.lastBeat = Date.now(); onBeat?.(true); }
      catch (e) { this.log("heartbeat failed:", e?.message ?? e); onBeat?.(false, e); }
    };
    this.#beat = setInterval(beat, everyMs);
    this.#beat.unref?.(); // never keep the process alive for a heartbeat
    return beat;
  }
  stopHeartbeat() { if (this.#beat) clearInterval(this.#beat); this.#beat = null; }

  close() { this.#closed = true; this.stopHeartbeat(); this.#restart(); }
}

export { DEFAULT_URL, DEFAULT_BOARD, PROTOCOL, parseSSE };
