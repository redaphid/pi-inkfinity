// Inkfinity transport — the board's push, which pi's built-in MCP client drops.
//
// pi connects MCP servers itself, but it only listens for `*/list_changed`; it ignores
// `notifications/resources/updated`. So the shim owns one connection to Inkfinity and
// holds its GET event stream open.
//
// Verified against draw.hypnodroid.com (2026-12-17) on a legacy 2025-11-25 session:
// after `resources/subscribe` to a board's inbox, a Send delivers BOTH
//   notifications/resources/updated  { uri }
//   notifications/claude/channel     { content, meta }   (the body, inline)
// on the held-open stream.
import fs from "node:fs";
import { parseInbox, openArguments } from "./protocol.mjs";

const DEFAULT_URL = "https://draw.hypnodroid.com/mcp";
const DEFAULT_BOARD = "cc-inkfinity-movement";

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
// never the first match — the stale twin is what 401s a long-lived shim.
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
  throw new Error(`no stored MCP credential for ${url}; run /mcp login draw in pi, or set PI_INKFINITY_TOKEN`);
}

export class InkfinityTransport {
  /** @param {{url?:string, board?:string, agent?:string, name?:string, avatar?:object, token?:string, log?:(...a:any[])=>void}} opts */
  constructor(opts = {}) {
    this.url = opts.url || process.env.PI_INKFINITY_URL || DEFAULT_URL;
    this.board = opts.board || process.env.PI_INKFINITY_BOARD || DEFAULT_BOARD;
    this.agent = opts.agent || process.env.PI_INKFINITY_AGENT || `pi-${process.pid}`;
    this.name = opts.name ?? process.env.PI_INKFINITY_NAME ?? null;
    this.opened = null;
    this.avatar = opts.avatar || { paths: [{ d: "M4 12 H20 M12 4 V20", stroke: "#8a6d1f", width: 2 }] };
    this.log = opts.log || ((...a) => console.log("[inkfinity]", ...a));
    this.token = opts.token || null;
    this.sessionId = null;
    this.capabilities = null;
    this.inbox = `draw://boards/${this.board}/inbox`;
    this.connected = false;
    this.#id = 0;
    this.timeoutMs = opts.timeoutMs ?? 30000;
    this.idleMs = opts.idleMs ?? 300000;
    this.#reconnecting = null;
    this.announce = true;
    this.lastBeat = 0;
    this.#beat = null;
    this.#handlers = new Map();
    this.#closed = false;
    this.#stream = null;
    this.#ctrl = null;
  }
  #beat; #id; #reconnecting; #handlers; #closed; #stream; #ctrl;

  headers(extra = {}) {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.token}`,
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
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

  async post(body, extraHeaders = {}, { init = false, retried = false } = {}) {
    this.#pickToken();
    const res = await fetch(this.url, {
      method: "POST", headers: this.headers(extraHeaders), body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 401) {
      // pi may have refreshed the stored token since we read it: pick it up once before giving up.
      if (!retried && !process.env.PI_INKFINITY_TOKEN) {
        let fresh = null;
        try { fresh = readToken(this.url); } catch { /* fall through */ }
        if (fresh && fresh !== this.token) { this.token = fresh; return this.post(body, extraHeaders, { init, retried: true }); }
      }
      throw new Error("Inkfinity rejected the token; run /mcp login draw");
    }
    // A dead session answers 404 (or 400 "session"): start over once, then replay the call.
    if (!init && !retried && !this.#reconnecting && this.sessionId && (res.status === 404 || res.status === 400) && body.method !== "initialize") {
      this.log(`session lost (${res.status}); reconnecting`);
      await this.reconnect();
      return this.post(body, extraHeaders, { init, retried: true });
    }
    if (init && res.headers.get("mcp-session-id")) this.sessionId = res.headers.get("mcp-session-id");
    const text = await res.text();
    if (!res.ok && !text) throw new Error(`HTTP ${res.status}`);
    if (text.includes("event-stream") || text.includes("data:")) return parseSSE(text);
    try { return [JSON.parse(text)]; } catch { return []; }
  }

  async rpc(method, params) {
    const id = ++this.#id;
    const msgs = await this.post({ jsonrpc: "2.0", id, method, params });
    const hit = msgs.find((m) => m.id === id);
    if (hit?.error) throw new Error(`${method}: ${hit.error.message ?? JSON.stringify(hit.error)}`);
    return hit?.result;
  }

  /** Connect, advertise resource-subscribe, and (optionally) announce on the board. One handshake. */
  async connect({ announce = true } = {}) {
    this.announce = announce;
    this.sessionId = null;
    this.token = this.token || readToken(this.url);
    const id = ++this.#id;
    const msgs = await this.post({ jsonrpc: "2.0", id, method: "initialize", params: {
      protocolVersion: "2025-11-25",
      capabilities: { resources: { subscribe: true }, tools: {} },
      clientInfo: { name: `pi-inkfinity-shim/${this.agent}`, version: "0.1.0" },
    }}, {}, { init: true });
    this.capabilities = msgs.find((m) => m.id === id)?.result?.capabilities ?? null;
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    this.connected = true;
    if (announce) {
      // `open` takes boardName, not the `board` every other tool takes: protocol.mjs owns that key.
      // A tool error comes back as `isError`, not a JSON-RPC error, so check it: a refused open
      // (a display name that is taken) would otherwise leave this session unnamed and unreachable.
      const r = await this.rpc("tools/call", { name: "open", arguments:
        openArguments({ boardName: this.board, agent: this.agent, avatar: this.avatar, name: this.name }),
      });
      const text = r?.content?.[0]?.text ?? "";
      if (r?.isError) throw new Error(`open refused: ${text.slice(0, 300)}`);
      this.opened = text;
    }
    return this.capabilities;
  }

  /** Re-handshake, re-open and re-subscribe on a fresh session. One at a time; callers share it. */
  reconnect() {
    if (this.#reconnecting) return this.#reconnecting;
    this.#reconnecting = (async () => {
      try {
        await this.connect({ announce: this.announce });
        await this.subscribeInbox();
        this.dispatch({ method: "inkfinity/resync", params: {} });
      } finally { this.#reconnecting = null; }
    })();
    return this.#reconnecting;
  }

  /** Move this session (and its wake subscription) to another board. */
  async setBoard(board) {
    if (board === this.board) return;
    try { await this.unsubscribeInbox(); } catch { /* old board may be gone */ }
    const prev = [this.board, this.inbox];
    this.board = board; this.inbox = `draw://boards/${board}/inbox`;
    try {
      const r = await this.rpc("tools/call", { name: "open", arguments:
        openArguments({ boardName: board, agent: this.agent, avatar: this.avatar, name: this.name }),
      });
      if (r?.isError) throw new Error(`open refused: ${(r?.content?.[0]?.text ?? "").slice(0, 300)}`);
      await this.subscribeInbox();
    } catch (e) {
      [this.board, this.inbox] = prev;
      try { await this.subscribeInbox(); } catch { /* best effort */ }
      throw e;
    }
    this.dispatch({ method: "inkfinity/resync", params: {} });
  }

  /** Subscribe to the board's inbox. Returns the server's honoured result. */
  async subscribeInbox() { return this.rpc("resources/subscribe", { uri: this.inbox }); }
  async unsubscribeInbox() { return this.rpc("resources/unsubscribe", { uri: this.inbox }); }

  /** Call a draw MCP tool (adds the board argument). */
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

  /** Hold the GET event stream open, reconnecting on drop. Resolves when closed. */
  async listen({ signal } = {}) {
    const backoff = [1000, 5000, 30000];
    let tries = 0;
    while (!this.#closed) {
      this.#ctrl = new AbortController();
      const onAbort = () => this.#ctrl.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const res = await fetch(this.url, { headers: this.headers({ accept: "text/event-stream" }), signal: this.#ctrl.signal });
        this.#stream = res;
        if (res.status === 404 || res.status === 400) { try { await this.reconnect(); } catch { /* backoff */ } }
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        tries = 0;
        // Anything sent while the stream was down is only in the inbox: have the owner re-read it.
        this.dispatch({ method: "inkfinity/resync", params: {} });
        const rd = res.body.getReader(), dec = new TextDecoder();
        let buf = "", idle;
        for (;;) {
          const { value, done } = await Promise.race([
            rd.read(),
            new Promise((_, rej) => { idle = setTimeout(() => rej(new Error("stream idle")), this.idleMs); }),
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
        this.log("stream dropped:", e?.message ?? e);
      } finally { this.#stream = null; signal?.removeEventListener("abort", onAbort); }
      if (this.#closed) break;
      const wait = backoff[Math.min(tries++, backoff.length - 1)];
      this.log(`reconnecting in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
      try { await this.subscribeInbox(); } catch (e) {
        // a subscribe that fails here usually means the session died: rebuild it
        try { await this.reconnect(); } catch (e2) { this.log("reconnect failed:", e2?.message); }
      }
    }
  }

  /**
   * Keep this agent on the board's roster. The server lists an agent while it was active in the
   * last 5 minutes (board.ts LIVE_MS), so a quiet session would drop off. Any tool call counts as
   * activity; `read({presence})` is the cheapest and never reaches the model. A failed beat is not
   * fatal: post() already rebuilds a dead session, and the next beat retries.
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

  close() { this.#closed = true; this.stopHeartbeat(); this.#ctrl?.abort(); }
}

export { DEFAULT_URL, DEFAULT_BOARD, parseSSE };
