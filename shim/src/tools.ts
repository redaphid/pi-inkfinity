// The send half of the same channel: the agent's voice goes out under this session's board name,
// so an agent that can be woken can also answer. Plus board_follow and the /inkfinity status.
import fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { boardTransport, link, type ShimState } from "./state";
import { skillsCacheDir } from "./skills-discovery";
import type { ToolCallResult } from "./types";

export function registerBoardTools(pi: ExtensionAPI, state: ShimState): void {
  pi.registerTool({
    name: "board_send",
    label: "Send to board",
    description: "Send a message to another agent on the Inkfinity board, or to everyone. It arrives as a Send that wakes them. Omit `to` to address every agent on the board.",
    parameters: Type.Object({
      to: Type.Optional(Type.String({ description: "the recipient agent's name; omit to send to every agent" })),
      note: Type.String({ description: "the message", maxLength: 4000 }),
    }),
    async execute(_toolCallId, params) {
      const t = await boardTransport(state);
      const r = (await t.call("send", {
        ...(params.to ? { to: params.to } : {}),
        note: params.note,
      })) as ToolCallResult;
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
      const t = await boardTransport(state);
      try {
        await t.setBoard(params.board);
        state.board = params.board;
        state.ctx?.ui.setStatus("inkfinity", `board: ${state.board}`);
        return { content: [{ type: "text", text: `following ${state.board} (${link(state)})` }], details: { board: state.board } };
      } catch (e) {
        return { content: [{ type: "text", text: `refused: ${(e as Error).message}` }], details: { board: state.board } };
      }
    },
  });
}

export function registerInkfinityCommand(pi: ExtensionAPI, state: ShimState): void {
  pi.registerCommand("inkfinity", {
    description: "Inkfinity shim status: the board, the wake subscription, and the skill cache",
    handler: async (_args, ctx) => {
      const dir = skillsCacheDir();
      const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n !== "manifest.json") : [];
      ctx.ui.notify(
        `board:  ${state.board}\nlink:   ${link(state)}\nwake:   ${state.config.nowake ? "off" : (state.transport ? "subscribed" : "connecting")}\nbeat:   ${state.transport?.lastBeat ? `${Math.round((Date.now() - state.transport.lastBeat) / 1000)}s ago` : "none yet"}\nskills: ${names.length} in ${dir}`,
        "info",
      );
    },
  });
}
