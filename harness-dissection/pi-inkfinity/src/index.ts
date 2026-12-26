// pi-inkfinity — Inkfinity as the substrate for pi, and the board as the ONLY channel between agents.
//
//  • the board is registered as an MCP server, so its tools/resources reach the model normally
//  • a Send on the board wakes a turn here (the transport pi's own MCP client cannot deliver)
//  • Inkfinity skills become native pi skills (resources_discover -> a mounted clone's skills/)
//  • `board_swarm` fans out workers, each on its own lane; they talk by DRAWING, never a side channel
//  • `board_view` renders the local clone to a PNG and hands it to the model (vision, no MCP)
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { InkfinityTransport } from "./transport.mjs";

const URL_ = process.env.PI_INKFINITY_URL || "https://draw.hypnodroid.com/mcp";
const BOARD = process.env.PI_INKFINITY_BOARD || "cc-inkfinity-movement";
const CLONE = process.env.PI_INKFINITY_CLONE || "";            // a dir made by clone/mount.sh
const PI_BIN = process.env.PI_BIN || "pi";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 18) || "swarm";

export default function (pi: ExtensionAPI) {
  let transport: InkfinityTransport | undefined;

  // ---- the board in pi's own MCP layer, and the wake bridge --------------------------------
  pi.on("session_start", async (_event, ctx) => {
    // Settings written before the server was called inkfinity still name it draw; either one is this board.
    if (!pi.getMcpServers?.().some((s: { name: string }) => s.name === "inkfinity" || s.name === "draw")) {
      pi.registerMcpServer("inkfinity", { url: URL_, description: "Inkfinity board — lanes, sends, widgets, skills" });
    }
    if (process.env.PI_INKFINITY_NOWAKE === "1") return;
    try {
      const agent = `pi-${slug(ctx.sessionManager?.getSessionId?.() ?? String(process.pid))}`;
      transport = new InkfinityTransport({ url: URL_, board: BOARD, agent, name: "pi", log: (...a) => ctx.ui.notify(a.join(" "), "info") });
      await transport.connect();
      await transport.subscribeInbox();
      transport.on("notifications/claude/channel", (p: { content?: string }) => {
        if (p?.content) pi.sendUserMessage(`[board] ${p.content}`);
      });
      transport.listen().catch(() => { /* reconnects; a failure here must never kill the session */ });
      ctx.ui.setStatus("inkfinity", `board: ${BOARD}`);
    } catch (error) {
      ctx.ui.notify(`Inkfinity: ${(error as Error).message}`, "warn");
    }
  });

  pi.on("session_shutdown", async () => { transport?.close(); });

  // ---- Inkfinity skills are first-class native pi skills -----------------------------------
  pi.on("resources_discover", async () => {
    if (!CLONE) return undefined;
    const skills = path.join(CLONE, "skills");
    return fs.existsSync(skills) ? { skillPaths: [skills] } : undefined;
  });

  // ---- look at the board: render the local clone, no MCP, no login --------------------------
  pi.registerTool({
    name: "board_view",
    label: "View board",
    description: "Render the local Inkfinity board clone to a PNG and return it as an image. Use `frame` to crop one frame.",
    parameters: Type.Object({
      frame: Type.Optional(Type.String({ description: "frame id to crop to, e.g. f-seam" })),
      width: Type.Optional(Type.Number({ description: "max raster width in px" })),
    }),
    async execute(_id, params, _signal) {
      if (!CLONE) throw new Error("set PI_INKFINITY_CLONE to a directory made by clone/mount.sh");
      const out = path.join(os.tmpdir(), `board-${Date.now()}.png`);
      const args = [path.join(CLONE, "view.sh"), out];
      if (params.frame) args.push("--frame", params.frame);
      if (params.width) args.push("--width", String(params.width));
      const res = await pi.exec("bash", args);
      if (res.code !== 0) throw new Error(`view.sh failed: ${res.stderr}`);
      const data = fs.readFileSync(out).toString("base64");
      return { content: [{ type: "image", data, mimeType: "image/png" }], details: { path: out } };
    },
  });

  // ---- orchestrate a swarm whose only channel is the board ----------------------------------
  pi.registerTool({
    name: "board_swarm",
    label: "Board swarm",
    description:
      "Fan out N worker agents, each with its own Inkfinity lane. They communicate ONLY by drawing on the board; this reads each lane back and returns a reconciliation.",
    parameters: Type.Object({
      goal: Type.String({ description: "the one sentence the workers each get, as their slice's label" }),
      slices: Type.Array(Type.String(), { description: "one self-contained brief per worker" }),
      readBack: Type.Optional(Type.Boolean({ description: "read each lane over MCP and return its contents (default true)" })),
    }),
    async execute(_id, params, signal, onUpdate, _ctx) {
      if (!transport) throw new Error("Inkfinity transport is not connected");
      const names = params.slices.map((_, i) => `${slug(params.goal)}-${i + 1}`);
      const laneLines = (await transport.call("lanes", { names })).text.split("\n").filter(Boolean);
      const lanes = laneLines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

      const workers = lanes.map((lane) => new Promise<{ name: string; out: string }>((resolve) => {
        const brief = [
          `You are \`${lane.name}\`, a worker on the Inkfinity board \`${lane.board}\`.`,
          `Your lane (verbatim): ${JSON.stringify(lane)}`,
          `Read the draw-lanes guide, draw yourself with name({ lane, avatar }) before anything else, and pass the lane handle on every call.`,
          params.slices[names.indexOf(lane.name)],
          `Communicate ONLY through the board: draw your findings in your lane. Your final message is the ids of what you drew.`,
        ].join("\n\n");
        const child = spawn(PI_BIN, ["--print", "--append-system-prompt", brief, params.goal], { stdio: ["ignore", "pipe", "pipe"] });
        let out = ""; child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", () => {});
        child.on("close", () => resolve({ name: lane.name, out }));
      }));
      const done = await Promise.all(workers);
      onUpdate?.({ content: [{ type: "text", text: `swarmed ${done.length} lane(s)` }] });

      const readBack = params.readBack !== false;
      const lines: string[] = [`board swarm on ${BOARD}: ${done.map((d) => d.name).join(", ")}`];
      for (const d of done) {
        if (!readBack) { lines.push(`— ${d.name}: ${d.out.trim().slice(0, 200)}`); continue; }
        const lane = (await transport.call("read", { lane: d.name, detail: "full" })).text;
        lines.push(`— ${d.name}\n${lane.slice(0, 1200)}`);
      }
      return { content: [{ type: "text", text: lines.join("\n\n") }], details: { lanes: names } };
    },
  });

  pi.registerCommand("board", {
    description: "Show the Inkfinity board this session is on",
    handler: async (_args, ctx) => ctx.ui.notify(`board: ${BOARD}\n${URL_}`, "info"),
  });
}
