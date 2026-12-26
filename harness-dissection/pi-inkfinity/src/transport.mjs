// Inkfinity transport — the board as pi's coordination plane.
//
// Verified against draw.hypnodroid.com (2026-12-17): a legacy 2025-11-25 session,
// `resources/subscribe` to a board's inbox, then a held-open GET `text/event-stream`,
// receives BOTH `notifications/resources/updated {uri}` and the server's
// `notifications/claude/channel {content, meta}` (the Send body) when a Send lands.
//
// pi's built-in MCP client drops `notifications/resources/updated` (it subscribes to
// tool list changes only), so this module owns its own connection to the board.
import fs from "node:fs";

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

function readToken(url) {
  if (process.env.PI_INKFINITY_TOKEN) return process.env.PI_INKFINITY_TOKEN;
  const file = `${process.env.HOME}/.pi/agent/mcp-auth.json`;
  const store = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [key, entry] of Object.entries(store)) {
    if (entry?.serverUrl === url && entry?.tokens?.access_token) return entry.tokens.access_token;
  }
  throw new Error(`no stored MCP credential for ${url}; run /mcp login inkfinity in pi`);
}

export class InkfinityTransport {
  /** @param {{url?:string, board?:string, agent?:string, name?:string, avatar?:object, token?:string, log?:(...a:any[])=>void}} opts */
  constructor(opts = {}) {
    this.url = opts.url || process.env.PI_INKFINITY_URL || DEFAULT_URL;
    this.board = opts.board || process.env.PI_INKFINITY_BOARD || DEFAULT_BOARD;
    this.agent = opts.agent || `pi-${process.pid}`;
    this.name = opts.name || "pi";
    this.avatar = opts.avatar || { paths: [{ d: "M4 12 H20 M12 4 V20", stroke: "#8a6d1f", width: 2 }] };
    this.log = opts.log || ((...a) => console.log("[inkfinity]", ...a));
    this.token = opts.token || null;
    this.sessionId = null;
    this.capabilities = null;
    this.inbox = `draw://boards/${this.board}/inbox`;
    this.#id = 0;
    this.#handlers = new Map();
    this.#closed = false;
    this.#stream = null;
    this.#ctrl = null;
  }
  #id; #handlers; #closed; #stream; #ctrl;

  headers(extra = {}) {
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${this.token}`,
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      ...extra,
    };
  }

  async post(body, extraHeaders = {}) {
    const res = await fetch(this.url, { method: "POST", headers: this.headers(extraHeaders), body: JSON.stringify(body) });
    if (res.status === 401) throw new Error("Inkfinity rejected the token; run /mcp login inkfinity");
    if (this.#stream === null && res.headers.get("mcp-session-id")) this.sessionId = res.headers.get("mcp-session-id");
    const text = await res.text();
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

  /** Connect, draw this agent's face, and open the board. One handshake only. */
  async connect() {
    this.token = this.token || readToken(this.url);
    const id = ++this.#id;
    const msgs = await this.post({ jsonrpc: "2.0", id, method: "initialize", params: {
      protocolVersion: "2025-11-25",
      capabilities: { resources: { subscribe: true }, tools: {} },
      clientInfo: { name: `pi-inkfinity/${this.agent}`, version: "0.1.0" },
    }});
    this.capabilities = msgs.find((m) => m.id === id)?.result?.capabilities ?? null;
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    // `open` takes boardName, not the `board` every other tool takes: call it raw.
    await this.rpc("tools/call", { name: "open", arguments: {
      boardName: this.board, agent: this.agent, name: this.name, avatar: this.avatar,
    }});
    return this.capabilities;
  }

  /** Subscribe to the board's inbox. Returns the server's honoured result. */
  async subscribeInbox() { return this.rpc("resources/subscribe", { uri: this.inbox }); }
  async unsubscribeInbox() { return this.rpc("resources/unsubscribe", { uri: this.inbox }); }

  /** Call an Inkfinity MCP tool. */
  async call(tool, args = {}) {
    const r = await this.rpc("tools/call", { name: tool, arguments: { board: this.board, ...args } });
    return { text: r?.content?.[0]?.text ?? "", isError: !!r?.isError, raw: r };
  }

  /** Read an MCP resource (also drains/acks the inbox). */
  async readResource(uri) {
    const r = await this.rpc("resources/read", { uri });
    return r?.contents?.[0]?.text ?? "";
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
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        tries = 0;
        const rd = res.body.getReader(), dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await rd.read();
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
      try { await this.subscribeInbox(); } catch { /* retry on next loop */ }
    }
  }

  /**
   * Wake on the next Send. Resolves on either push, preferring the standard MCP one:
   * `notifications/resources/updated` (then the inbox is drained and returned), or the server's
   * `notifications/claude/channel` (which carries the Send body inline). Returns
   * { kind: "resource", sends } or { kind: "channel", sent }, or null on timeout.
   */
  nextSend(timeoutMs = 0) {
    return new Promise((resolve) => {
      let t = null;
      const done = (v) => { offC(); offU(); if (t) clearTimeout(t); resolve(v); };
      const offC = this.on("notifications/claude/channel", (p) => done({ kind: "channel", sent: p?.meta?.sent ?? null, send: p }));
      const offU = this.on("notifications/resources/updated", async (p) => {
        try {
          const parsed = JSON.parse(await this.readResource(this.inbox));
          done({ kind: "resource", uri: p?.uri, sends: parsed.sends ?? [] });
        } catch (e) { done({ kind: "resource", uri: p?.uri, error: e?.message }); }
      });
      if (timeoutMs) t = setTimeout(() => done(null), timeoutMs);
    });
  }

  close() { this.#closed = true; this.#ctrl?.abort(); }
}

export { DEFAULT_URL, DEFAULT_BOARD };
