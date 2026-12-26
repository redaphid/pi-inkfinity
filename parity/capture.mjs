#!/usr/bin/env node
// Fetch Inkfinity's own render of each parity frame into parity/ref/<frame>.png.
//
// The reference is the baseline: Inkfinity's server-side picture of the board. We ask the same
// `read` tool the MCP exposes and keep the image content block. The credential is read from
// ~/.pi/agent/mcp-auth.json (or PI_INKFINITY_TOKEN) at call time and never written down.
//
//   node capture.mjs [--force] [--view-width N] [frame...]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InkfinityTransport } from "../harness-dissection/pi-inkfinity/src/transport.mjs";

import { FRAMES } from "./framing.mjs";

const BOARD = "mcp-cli";

const here = path.dirname(fileURLToPath(import.meta.url));
const refDir = path.join(here, "ref");

function parseArgs(argv) {
  const opts = { force: false, viewWidth: undefined, frames: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--force") opts.force = true;
    else if (argv[i] === "--view-width") opts.viewWidth = Number(argv[++i]);
    else opts.frames.push(argv[i]);
  }
  if (!opts.frames.length) opts.frames = FRAMES;
  return opts;
}

/** Ask the board for a frame as a picture and return the decoded PNG bytes. */
async function fetchRef(tr, frame, viewWidth) {
  const args = { board: BOARD, area: { frame }, as: "image" };
  if (viewWidth) args.viewWidth = viewWidth;
  const res = await tr.rpc("tools/call", { name: "read", arguments: args });
  if (res?.isError) throw new Error(`read ${frame}: ${res.content?.[0]?.text ?? "error"}`);
  const img = (res?.content ?? []).find((c) => c.type === "image" && c.data);
  if (!img) throw new Error(`read ${frame}: no image block`);
  return Buffer.from(img.data, "base64");
}

/** The `theme` reply is a JSON object followed by a token-paths glossary; keep only the JSON. */
function firstJsonObject(text) {
  const start = text.indexOf("{");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error("theme: no JSON object in reply");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(refDir, { recursive: true });

  const tr = new InkfinityTransport({ board: BOARD, agent: "parity-capture" });
  await tr.connect();
  try {
    // The theme is the board's design spec, not a secret: keep it offline so renders reproduce.
    const theme = await tr.rpc("tools/call", { name: "theme", arguments: { board: BOARD, action: "get" } });
    const parsed = firstJsonObject(theme.content[0].text);
    fs.writeFileSync(path.join(here, "theme.json"), JSON.stringify(parsed, null, 2) + "\n");
    process.stdout.write("theme.json\n");

    const pending = opts.frames.filter((f) => opts.force || !fs.existsSync(path.join(refDir, `${f}.png`)));
    if (!pending.length) { console.log(`refs up to date (${opts.frames.length} frames)`); return; }
    for (const frame of pending) {
      const png = await fetchRef(tr, frame, opts.viewWidth);
      const out = path.join(refDir, `${frame}.png`);
      fs.writeFileSync(out, png);
      process.stdout.write(`ref ${frame}.png (${png.length} bytes)\n`);
    }
  } finally { tr.close(); }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((e) => { console.error(`capture: ${e.message}`); process.exit(1); });
}
