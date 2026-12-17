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
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import fs from "node:fs";
import { InkfinityTransport, DEFAULT_URL, DEFAULT_BOARD } from "./transport.mjs";
import { InkfinitySkills, DEFAULT_DIR as SKILLS_DIR } from "./skills.mjs";

const URL_ = process.env.PI_INKFINITY_URL || DEFAULT_URL;
let BOARD = process.env.PI_INKFINITY_BOARD || DEFAULT_BOARD;
const SKILLS = process.env.PI_INKFINITY_SKILLS ?? "all";
const NOWAKE = process.env.PI_INKFINITY_NOWAKE === "1";
const DEBUG = process.env.PI_INKFINITY_DEBUG === "1";

const link = () => `${new globalThis.URL(URL_).origin}/b/${BOARD}`;

export default function (pi: ExtensionAPI) {
  let transport: InkfinityTransport | undefined;
  let connecting: Promise<InkfinityTransport> | undefined;
  let ctxRef: ExtensionContext | undefined;
  let busy = false;
  let dirty = false;
  const surfaced = new Set<string>();

  const log = (...a: unknown[]) => { if (DEBUG) console.error("[inkfinity]", ...a); };

  const kebab = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  // pi's action methods (getSessionName etc.) throw during extension loading, so identity is
  // resolved lazily, on first use (session_start), never at load time.
  let AGENT = kebab(process.env.PI_INKFINITY_AGENT || `pi-${process.pid}`) || `pi-${process.pid}`;
  // The board wants a unique display name; a collision makes `open` refuse and leaves the session
  // unnamed (unreachable by `send`). Default it to the agent id, which is unique per session.
  let NAME = (process.env.PI_INKFINITY_NAME || AGENT).slice(0, 32);
  function resolveIdentity() {
    if (process.env.PI_INKFINITY_AGENT) return;
    const n = kebab(`pi-${pi.getSessionName() || process.pid}`);
    if (n) { AGENT = n; if (!process.env.PI_INKFINITY_NAME) NAME = n.slice(0, 32); }
  }

  function boardTransport(): Promise<InkfinityTransport> {
    if (connecting) return connecting;
    connecting = (async () => {
      const t = new InkfinityTransport({ url: URL_, board: BOARD, agent: AGENT, name: NAME, log });
      await t.connect({ announce: true });
      transport = t;
      log("connected", BOARD, "as", AGENT, `(${NAME})`);
      return t;
    })();
    return connecting;
  }

  /** Whether a Send is for this session. The server routes precisely; this is defense in depth. */
  const mine = (s: Record<string, any>) => {
    const to = s.to ?? s.meta?.to;
    if (!to) return true;
    return to === AGENT || to === NAME || to === `@${AGENT}` || String(to).endsWith(`/${AGENT}`);
  };

  /** Surface a Send: inject a message and, if idle, wake a turn. Deduped by the send id. */
  function surface(sends: Array<Record<string, any>>) {
    const fresh = sends.filter((s) => s && (s.sent ?? s.id) && mine(s) && !surfaced.has(String(s.sent ?? s.id)));
    for (const s of fresh) surfaced.add(String(s.sent ?? s.id));
    if (!fresh.length) return;
    if (surfaced.size > 500) surfaced.clear(); // never grow without bound

    const text = fresh.map((s) => {
      const from = s.from ? `${s.from} → ` : "";
      const body = s.content ?? s.note ?? s.text ?? JSON.stringify(s);
      return `[board] ${from}${body}`;
    }).join("\n") + `\n(${link()})`;

    pi.sendMessage(
      { customType: "inkfinity", content: text, display: true, details: { sends: fresh } },
      busy ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: true },
    );
  }

  pi.on("agent_start", () => { busy = true; });
  pi.on("agent_settled", () => {
    busy = false;
    if (!dirty) return;
    dirty = false;
    ctxRef?.ui.notify("Inkfinity skills changed upstream — run /reload to pick them up.", "info");
  });

  pi.on("session_start", async (event, ctx) => {
    ctxRef = ctx;
    try { resolveIdentity(); } catch (e) { log("identity:", (e as Error).message); }
    if (event.reason !== "startup" && event.reason !== "reload") return;
    if (NOWAKE) { ctx.ui.setStatus("inkfinity", `board: ${BOARD} (wake off)`); return; }
    ctx.ui.setStatus("inkfinity", `board: ${BOARD}`);
    try {
      const t = await boardTransport();
      await t.subscribeInbox();
      t.listen({ signal: ctx.signal }).catch((e) => log("listen ended:", e?.message));

      t.on("notifications/claude/channel", (p: Record<string, any>) => {
        const meta = p?.meta ?? {};
        surface([{ ...meta, content: p?.content ?? meta.note }]);
      });
      t.on("notifications/resources/updated", async (p: Record<string, any>) => {
        if (p?.uri !== t.inbox) return;
        try {
          const parsed = JSON.parse(await t.readResource(t.inbox));
          surface(parsed?.sends ?? []);
        } catch (e) { log("inbox read failed:", (e as Error).message); }
      });
      t.on("notifications/resources/list_changed", () => { dirty = true; });
      // After any reconnect, Sends that landed while the stream was down sit only in the inbox.
      t.on("inkfinity/resync", async () => {
        try { surface(JSON.parse(await t.readResource(t.inbox))?.sends ?? []); }
        catch (e) { log("resync read failed:", (e as Error).message); }
      });
    } catch (e) {
      ctx.ui.notify(`Inkfinity: ${(e as Error).message}`, "warn");
      ctxRef?.ui.setStatus("inkfinity", `board: ${BOARD} (offline)`);
    }
  });

  // Tell the model who it is on the board. The shim's session and pi's own `draw` MCP session are
  // different sessions; a Send is addressed to THIS name, so the model must `open`/`say` as it.
  pi.on("before_agent_start", (event) => {
    if (NOWAKE) return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\nInkfinity: you are reachable on board "${BOARD}" as agent "${AGENT}" (display name "${NAME}"). ` +
        `When you use the draw tools, pass agent "${AGENT}" so replies and Sends reach you. Use board_follow to move to another board.`,
    };
  });

  pi.on("session_shutdown", () => {
    transport?.close();
    transport = undefined; connecting = undefined; ctxRef = undefined;
  });

  // ---- skills: enumerate the library over MCP, hand pi an on-disk cache ----------------------
  pi.on("resources_discover", async () => {
    if (SKILLS === "off") return undefined;
    try {
      const t = await boardTransport();
      const skills = new InkfinitySkills({ transport: t, filter: SKILLS, log });
      const res = await skills.syncSafe({ log });
      ctxRef?.ui.setStatus("inkfinity", `skills: ${res.names.length}${res.ok ? "" : " (cached)"}`);
      return res.ok || res.cached ? { skillPaths: [res.dir] } : undefined;
    } catch (e) {
      log("skills discovery failed:", (e as Error).message);
      ctxRef?.ui.setStatus("inkfinity", "skills: unavailable");
      return undefined;
    }
  });

  // The send half of the same channel. The agent's voice goes out under this session's board name,
  // so an agent that can be woken can also answer.
  pi.registerTool({
    name: "board_send",
    label: "Send to board",
    description: "Send a message to another agent on the Inkfinity board, or to everyone. It arrives as a Send that wakes them. Omit `to` to address every agent on the board.",
    parameters: Type.Object({
      to: Type.Optional(Type.String({ description: "the recipient agent's name; omit to send to every agent" })),
      note: Type.String({ description: "the message", maxLength: 4000 }),
    }),
    async execute(_toolCallId, params) {
      const t = await boardTransport();
      const r = await t.call("send", { ...(params.to ? { to: params.to } : {}), note: params.note });
      return {
        content: [{ type: "text", text: r.isError ? `refused: ${r.text}` : r.text || "sent" }],
        details: { sent: !r.isError, to: params.to ?? null },
      };
    },
  });

  pi.registerTool({
    name: "board_follow",
    label: "Follow board",
    description: "Move this session's wake subscription (and board_send) to another Inkfinity board, so Sends there reach you.",
    parameters: Type.Object({ board: Type.String({ description: "the board name", maxLength: 128 }) }),
    async execute(_id, params) {
      const t = await boardTransport();
      try {
        await t.setBoard(params.board);
        BOARD = params.board;
        ctxRef?.ui.setStatus("inkfinity", `board: ${BOARD}`);
        return { content: [{ type: "text", text: `following ${BOARD} (${link()})` }], details: { board: BOARD } };
      } catch (e) {
        return { content: [{ type: "text", text: `refused: ${(e as Error).message}` }], details: { board: BOARD } };
      }
    },
  });

  pi.registerCommand("inkfinity", {
    description: "Inkfinity shim status: the board, the wake subscription, and the skill cache",
    handler: async (_args, ctx) => {
      const dir = process.env.PI_INKFINITY_CACHE || SKILLS_DIR;
      const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n !== "manifest.json") : [];
      ctx.ui.notify(
        `board:  ${BOARD}\nlink:   ${link()}\nwake:   ${NOWAKE ? "off" : (transport ? "subscribed" : "connecting")}\nskills: ${names.length} in ${dir}`,
        "info",
      );
    },
  });
}
