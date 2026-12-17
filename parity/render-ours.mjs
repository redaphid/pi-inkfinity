#!/usr/bin/env node
// Render each parity frame with our stripped renderer into parity/ours/<frame>.png, at the same
// viewport Inkfinity's reference uses (see framing.mjs). With --theme, feed the captured board
// theme to the renderer so stored colours resolve through role / literalColor / dark re-ink.
//
//   node render-ours.mjs [--force] [--theme] [frame...]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderToSvg } from "../harness-dissection/pi-inkfinity/render/render.mjs";
import { FRAMES, viewportFor, HEADER, BORDER, BORDER_COLOR } from "./framing.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.join(here, "..", "fixtures", "mcp-cli", "mcp-cli.excalidraw");
const THEME = path.join(here, "theme.json");
const oursDir = path.join(here, "ours");
const FONT_DIRS = [
  path.join(here, "..", "harness-dissection", "pi-inkfinity", "render", "fonts"),
  path.join(here, "fonts"),
];
// The board's families, resolved against the fonts above. Slots match render.mjs's FAMILY map.
const FONTS = {
  hand: "Shantell Sans",
  sans: "Nunito",
  mono: "Cascadia Code",
  comic: "Comic Shanns Regular",
  excalifont: "Excalifont",
  display: "Lilita One",
};

/** rsvg-convert resolves fonts through fontconfig, so point it at our dirs plus the system config. */
function fontEnv() {
  const cache = path.join(os.tmpdir(), "parity-fontconfig");
  fs.mkdirSync(cache, { recursive: true });
  const conf = path.join(cache, "fontconfig.conf");
  const dirs = FONT_DIRS.map((d) => `  <dir>${d}</dir>`).join("\n");
  fs.writeFileSync(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <include>/etc/fonts/fonts.conf</include>\n${dirs}\n  <cachedir>${cache}</cachedir>\n</fontconfig>\n`);
  return { ...process.env, FONTCONFIG_FILE: conf, XDG_CACHE_HOME: cache };
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function parseArgs(argv) {
  const opts = { force: false, theme: false, frames: [] };
  for (const a of argv) {
    if (a === "--force") opts.force = true;
    else if (a === "--theme") opts.theme = true;
    else opts.frames.push(a);
  }
  if (!opts.frames.length) opts.frames = FRAMES;
  return opts;
}

/** Wrap a content SVG in Inkfinity's frame chrome (name band + border) at the reference size. */
function withChrome(inner, frameEl, vp, bg) {
  const nested = inner.replace(
    /^<svg[^>]*>/,
    `<svg x="0" y="${HEADER}" width="${vp.outWidth}" height="${vp.contentH}" viewBox="${vp.x} ${vp.y} ${vp.width} ${vp.height}" preserveAspectRatio="none">`,
  );
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vp.outWidth}" height="${vp.outHeight}" viewBox="0 0 ${vp.outWidth} ${vp.outHeight}">`,
    `<rect width="${vp.outWidth}" height="${HEADER}" fill="${bg}"/>`,
    `<text x="8" y="21" font-family="sans-serif" font-size="14" fill="#8e8a83">${esc(frameEl.name)}</text>`,
    `<rect y="${HEADER - BORDER}" width="${vp.outWidth}" height="${BORDER}" fill="${BORDER_COLOR}"/>`,
    `<rect x="0.5" y="${HEADER + 0.5}" width="${vp.outWidth - 1}" height="${vp.contentH - 1}" fill="none" stroke="${BORDER_COLOR}" stroke-width="1"/>`,
    nested,
    `</svg>`,
  ].join("\n");
}

function renderFrame(scene, frameEl, opts, theme) {
  const vp = viewportFor(frameEl);
  const content = renderToSvg(scene, {
    frame: frameEl.id,
    viewport: { x: vp.x, y: vp.y, width: vp.width, height: vp.height, scale: vp.scale },
    theme: opts.theme ? theme : undefined,
    fonts: FONTS,
  });
  const tokens = theme?.tokens ?? theme ?? {};
  const appStateBg = scene.appState?.viewBackgroundColor || "#efe3c8";
  const bg = (opts.theme && tokens?.color?.canvas?.$value) || appStateBg;
  const svg = withChrome(content, frameEl, vp, bg);
  const tmp = path.join(os.tmpdir(), `parity-${frameEl.id}.svg`);
  fs.writeFileSync(tmp, svg);
  try {
    const out = path.join(oursDir, `${frameEl.id}.png`);
    execFileSync("rsvg-convert", ["-o", out, tmp], { stdio: ["ignore", "ignore", "inherit"], env: fontEnv() });
    return { frame: frameEl.id, out, vp };
  } finally { fs.rmSync(tmp, { force: true }); }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(oursDir, { recursive: true });
  const scene = JSON.parse(fs.readFileSync(BOARD, "utf8"));
  const theme = opts.theme && fs.existsSync(THEME) ? JSON.parse(fs.readFileSync(THEME, "utf8")) : null;
  const byId = new Map(scene.elements.filter((e) => e.type === "frame").map((e) => [e.id, e]));
  for (const frame of opts.frames) {
    const out = path.join(oursDir, `${frame}.png`);
    if (!opts.force && fs.existsSync(out)) continue;
    const frameEl = byId.get(frame);
    if (!frameEl) throw new Error(`no frame ${frame}`);
    const { vp } = renderFrame(scene, frameEl, opts, theme);
    const bytes = fs.statSync(out).size;
    process.stdout.write(`ours ${frame}.png ${vp.outWidth}x${vp.outHeight} (${bytes} bytes)\n`);
  }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main();
}
