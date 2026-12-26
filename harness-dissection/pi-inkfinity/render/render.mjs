#!/usr/bin/env node
// stripped excalidraw -> svg renderer. Derived from the geometry of redaphid/excalidraw 2.7.1
// (getCornerRadius, arrowhead sizing, line-height) but with NO DOM, NO roughjs, NO deps:
// clean vector shapes, deterministic, runnable in a Worker or any small sandbox.
//
//   node render.mjs board.excalidraw [out.svg] [--width N] [--frame f-id]
//
// Input: a .excalidraw file ({type,elements,appState,files}) or {elements:[...]} or an array.
// Rasterize the SVG with resvg / resvg-wasm / rsvg-convert (view.sh does this).
import fs from "node:fs";
import rough from "./rough.mjs";
import { resolvePaint } from "../src/semantics.mjs";

const ROUND = { LEGACY: 1, PROPORTIONAL: 2, ADAPTIVE: 3 };
const PROPORTIONAL_RADIUS = 0.25;   // DEFAULT_PROPORTIONAL_RADIUS
const ADAPTIVE_RADIUS = 32;         // DEFAULT_ADAPTIVE_RADIUS

const num = (v, d = 0) => (typeof v === "number" && isFinite(v) ? v : d);
const r2 = (v) => Math.round(v * 100) / 100;
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const color = (c, fallback = "#1e1e1e") => (typeof c === "string" && c.startsWith("#") ? c : fallback);

/** The theme's token tree, however the caller wrapped it: `{tokens:{...}}` or the tokens themselves. */
const themeTokens = (theme) => theme?.tokens ?? theme ?? {};

/** Stroke and fill for an element under a theme: role, literalColor, or the dark re-ink. */
function resolveColors(el, theme) {
  const p = resolvePaint(el, themeTokens(theme));
  const fill = p.fill && p.fill !== "transparent" && p.fill !== "none" ? p.fill : "none";
  return { stroke: color(p.stroke), fill: color(fill, "none") };
}

/** Excalidraw's getCornerRadius: x is min(width, height). */
function cornerRadius(el) {
  const x = Math.min(Math.abs(el.width), Math.abs(el.height));
  const t = el.roundness?.type;
  if (t === ROUND.PROPORTIONAL || t === ROUND.LEGACY) return x * PROPORTIONAL_RADIUS;
  if (t === ROUND.ADAPTIVE) {
    const fixed = el.roundness?.value ?? ADAPTIVE_RADIUS;
    return x <= fixed / PROPORTIONAL_RADIUS ? x * PROPORTIONAL_RADIUS : fixed;
  }
  return 0;
}

// Excalidraw fontFamily -> a family slot. usvg (resvg) matches only the first family in a stack
// and drops the text when it is missing, so a stripped renderer resolves one family per slot.
// 1 Virgil, 2 Helvetica, 3 Cascadia, 5 Excalifont, 6 Nunito, 7 Comic Shanns, 8 Liberation Sans,
// 9 Lilita One, 11 Shantell Sans (Inkfinity). Override with opts.fonts.
const FAMILY = { 1: "hand", 2: "sans", 3: "mono", 5: "excalifont", 6: "sans", 7: "comic", 8: "sans", 9: "display", 11: "hand" };
const GENERIC = { hand: "sans-serif", sans: "sans-serif", mono: "monospace", excalifont: "sans-serif", comic: "sans-serif", display: "sans-serif" };
let FONTS = { ...GENERIC };
export function setFonts(f) { FONTS = { ...GENERIC, ...f }; }
const fontFor = (f) => FONTS[FAMILY[f] ?? "sans"] || FONTS.sans;

function paint(el, theme) {
  const o = num(el.opacity, 100) / 100;
  const sw = num(el.strokeWidth, 1);
  const { stroke, fill } = resolveColors(el, theme);
  const strokeOut = el.type === "text" || el.type === "freedraw" ? "none" : stroke;
  const fillOut = el.type === "line" || el.type === "arrow" ? "none" : fill;
  const dash = el.strokeStyle === "dashed" ? ` stroke-dasharray="${r2(sw * 4)} ${r2(sw * 4)}"` : el.strokeStyle === "dotted" ? ` stroke-dasharray="${r2(sw * 1.5)} ${r2(sw * 1.5)}"` : "";
  return ` fill="${fillOut}" stroke="${strokeOut}" stroke-width="${r2(sw)}"${dash} opacity="${r2(o)}" stroke-linecap="round" stroke-linejoin="round"`;
}

/** Absolute points of a linear element (points are local to x,y). */
const absPoints = (el) => (el.points || []).map(([px, py]) => [num(el.x) + px, num(el.y) + py]);

function arrowhead(pts, atEnd, el, stroke) {
  const type = atEnd ? el.endArrowhead ?? "arrow" : el.startArrowhead ?? null;
  if (!type) return "";
  const n = pts.length;
  if (n < 2) return "";
  const [a, b] = atEnd ? [pts[n - 2], pts[n - 1]] : [pts[1], pts[0]];
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const sw = num(el.strokeWidth, 1);
  const size = Math.max(9, Math.min(30, sw * 6));
  const px = -uy, py = ux;
  const opacity = r2(num(el.opacity, 100) / 100);
  const x1 = b[0] - ux * size + px * size * 0.55, y1 = b[1] - uy * size + py * size * 0.55;
  const x2 = b[0] - ux * size - px * size * 0.55, y2 = b[1] - uy * size - py * size * 0.55;
  // Excalidraw "arrow" is a V of two strokes; "triangle" is a filled head.
  if (type === "arrow") {
    return `<path d="M${r2(b[0])} ${r2(b[1])} L${r2(x1)} ${r2(y1)} M${r2(b[0])} ${r2(b[1])} L${r2(x2)} ${r2(y2)}" fill="none" stroke="${stroke}" stroke-width="${r2(sw)}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"/>`;
  }
  return `<path d="M${r2(b[0])} ${r2(b[1])} L${r2(x1)} ${r2(y1)} L${r2(x2)} ${r2(y2)} Z" fill="${stroke}" opacity="${opacity}"/>`;
}

const rotated = (el, inner) => {
  const a = num(el.angle, 0);
  if (!a) return inner;
  const cx = num(el.x) + num(el.width) / 2, cy = num(el.y) + num(el.height) / 2;
  return `<g transform="rotate(${r2((a * 180) / Math.PI)} ${r2(cx)} ${r2(cy)})">${inner}</g>`;
};

// --- roughjs: Excalidraw's stroke generator. Pure JS, seed-deterministic, no DOM. ---
const RGH = rough.generator();
const ROUGHNESS_CARTOONIST = 2;
const ROUNDABLE = new Set(["rectangle", "diamond", "ellipse", "image"]);
const ROUGH_TYPES = new Set(["rectangle", "diamond", "ellipse", "line", "arrow"]);

/** Excalidraw's getDashArray: dashed [8, 8+sw], dotted [1.5, 6+sw]. */
function dashArray(el) {
  const sw = num(el.strokeWidth, 1);
  if (el.strokeStyle === "dashed") return [8, 8 + sw];
  if (el.strokeStyle === "dotted") return [1.5, 6 + sw];
  return null;
}

/** Excalidraw shrinks roughness on tiny shapes so they stay legible. */
function adjustRoughness(el) {
  const roughness = num(el.roughness, 1);
  const maxSize = Math.max(Math.abs(num(el.width)), Math.abs(num(el.height)));
  const minSize = Math.min(Math.abs(num(el.width)), Math.abs(num(el.height)));
  if (
    (minSize >= 20 && maxSize >= 50) ||
    (minSize >= 15 && el.roundness && ROUNDABLE.has(el.type)) ||
    ((el.type === "line" || el.type === "arrow") && maxSize >= 50)
  ) return roughness;
  return Math.min(roughness / (maxSize < 10 ? 3 : 2), 2.5);
}

function roughOptions(el, theme, continuous = false) {
  const { stroke, fill } = resolveColors(el, theme);
  const sw = num(el.strokeWidth, 1);
  const o = {
    seed: num(el.seed, 1),
    strokeLineDash: dashArray(el) || undefined,
    disableMultiStroke: el.strokeStyle !== "solid",
    strokeWidth: el.strokeStyle !== "solid" ? sw + 0.5 : sw,
    fillWeight: sw / 2,
    hachureGap: sw * 4,
    roughness: adjustRoughness(el),
    stroke,
    preserveVertices: continuous || num(el.roughness, 0) < ROUGHNESS_CARTOONIST,
  };
  if (el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse") {
    o.fillStyle = el.fillStyle || "hachure";
    o.fill = fill === "none" ? undefined : fill;
    if (el.type === "ellipse") o.curveFitting = 1;
  }
  return o;
}

/** One rough drawable -> SVG paths. `toPaths` already splits stroke, solid fill and hachure. */
function drawableToSvg(drawable, el) {
  const dash = dashArray(el);
  const dashAttr = dash ? ` stroke-dasharray="${dash.join(" ")}"` : "";
  return (drawable?.sets ?? []).flatMap((set) => {
    const d = RGH.opsToPath(set);
    const isStroke = set.type === "path" || set.type === "fillSketch";
    const stroke = set.type === "path" ? drawable.options.stroke : drawable.options.fill;
    const sw = set.type === "path" ? drawable.options.strokeWidth : drawable.options.fillWeight;
    const fill = set.type === "fillPath" ? drawable.options.fill : "none";
    return [`<path d="${d}" fill="${fill}" stroke="${isStroke ? stroke : "none"}" stroke-width="${isStroke ? sw : 0}"${isStroke ? dashAttr : ""} stroke-linecap="round" stroke-linejoin="round"/>`];
  }).join("");
}

/** A roughjs drawable for a shape, in local coordinates (caller translates by x,y). */
function roughShape(el, theme) {
  const w = num(el.width), h = num(el.height);
  if (el.type === "rectangle") {
    const r = cornerRadius(el);
    if (r > 0) {
      const d = `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} Q ${w} ${h}, ${w - r} ${h} L ${r} ${h} Q 0 ${h}, 0 ${h - r} L 0 ${r} Q 0 0, ${r} 0`;
      return RGH.path(d, roughOptions(el, theme, true));
    }
    return RGH.rectangle(0, 0, w, h, roughOptions(el, theme));
  }
  if (el.type === "diamond") return RGH.polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], roughOptions(el, theme));
  if (el.type === "ellipse") return RGH.ellipse(w / 2, h / 2, w, h, roughOptions(el, theme));
  if (el.type === "line" || el.type === "arrow") {
    const pts = (el.points?.length ? el.points : [[0, 0]]).map(([a, b]) => [num(a), num(b)]);
    const o = roughOptions(el, theme);
    if (el.roundness) return RGH.curve(pts, o);
    return o.fill ? RGH.polygon(pts, o) : RGH.linearPath(pts, o);
  }
  return null;
}

function renderElement(el, theme) {
  if (!el || el.isDeleted) return "";
  const x = num(el.x), y = num(el.y), w = num(el.width), h = num(el.height);
  const opacity = r2(num(el.opacity, 100) / 100);
  if (ROUGH_TYPES.has(el.type) && num(el.roughness, 0) > 0) {
    const inner = drawableToSvg(roughShape(el, theme), el);
    const head = el.type === "arrow"
      ? `${el.startArrowhead ? arrowhead(el.points, false, el, resolveColors(el, theme).stroke) : ""}${el.endArrowhead === null ? "" : arrowhead(el.points, true, el, resolveColors(el, theme).stroke)}`
      : "";
    return rotated(el, `<g transform="translate(${r2(x)} ${r2(y)})" opacity="${opacity}">${inner}${head}</g>`);
  }
  switch (el.type) {
    case "rectangle": {
      const rx = cornerRadius(el);
      const fill = resolveColors(el, theme).fill;
      return rotated(el, `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}"${paint(el, theme).replace(/fill="[^"]*"/, `fill="${fill}"`)}/>`);
    }
    case "ellipse":
      return rotated(el, `<ellipse cx="${r2(x + w / 2)}" cy="${r2(y + h / 2)}" rx="${r2(Math.abs(w) / 2)}" ry="${r2(Math.abs(h) / 2)}"${paint(el, theme)}/>`);
    case "diamond": {
      const p = `${r2(x + w / 2)},${r2(y)} ${r2(x + w)},${r2(y + h / 2)} ${r2(x + w / 2)},${r2(y + h)} ${r2(x)},${r2(y + h / 2)}`;
      return rotated(el, `<polygon points="${p}"${paint(el, theme)}/>`);
    }
    case "line":
    case "arrow": {
      const pts = absPoints(el);
      if (pts.length < 2) return "";
      const d = pts.map(([px, py], i) => `${i ? "L" : "M"}${r2(px)} ${r2(py)}`).join(" ");
      const { stroke } = resolveColors(el, theme);
      const sw = num(el.strokeWidth, 1);
      const dash = el.strokeStyle === "dashed" ? ` stroke-dasharray="${r2(sw * 4)} ${r2(sw * 4)}"` : "";
      const head = el.type === "arrow"
        ? `${el.startArrowhead ? arrowhead(pts, false, el, stroke) : ""}${el.endArrowhead === null ? "" : arrowhead(pts, true, el, stroke)}`
        : "";
      return rotated(el, `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${r2(sw)}"${dash} stroke-linecap="round" stroke-linejoin="round" opacity="${r2(num(el.opacity, 100) / 100)}"/>${head}`);
    }
    case "image": {
      return rotated(el, `<g transform="translate(${r2(x)} ${r2(y)})" opacity="${opacity}"><rect x="0" y="0" width="${r2(w)}" height="${r2(h)}" rx="0" fill="#f0f0f0"/></g>`);
    }
    case "stickynote": {
      const rx = Math.min(16, Math.min(w, h) * 0.04);
      const { fill } = resolveColors(el, theme);
      return rotated(el, `<g transform="translate(${r2(x)} ${r2(y)})" opacity="${opacity}"><rect x="0" y="0" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}" fill="${fill}"/></g>`);
    }
    case "freedraw": {
      const pts = absPoints(el);
      if (pts.length < 2) return "";
      const d = pts.map(([px, py], i) => `${i ? "L" : "M"}${r2(px)} ${r2(py)}`).join(" ");
      const { stroke } = resolveColors(el, theme);
      return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${r2(num(el.strokeWidth, 1) * 4)}" stroke-linecap="round" stroke-linejoin="round" opacity="${r2(num(el.opacity, 100) / 100)}"/>`;
    }
    case "text": {
      const lines = String(el.text ?? "").split("\n");
      const fs_ = num(el.fontSize, 16);
      const lh = fs_ * num(el.lineHeight, 1.25);
      const align = el.textAlign === "center" ? "middle" : el.textAlign === "right" ? "end" : "start";
      const ax = align === "middle" ? x + w / 2 : align === "end" ? x + w : x;
      const anchor = align === "middle" ? "middle" : align === "end" ? "end" : "start";
      const { stroke } = resolveColors(el, theme);
      const body = lines.map((ln, i) =>
        `<text x="${r2(ax)}" y="${r2(y + fs_ * 0.92 + i * lh)}" font-family="${fontFor(num(el.fontFamily, 1))}" font-size="${r2(fs_)}" fill="${stroke}" text-anchor="${anchor}" opacity="${r2(num(el.opacity, 100) / 100)}">${esc(ln)}</text>`).join("");
      return body;
    }
    case "frame": {
      const name = el.name ? `<text x="${r2(x)}" y="${r2(y - 8)}" font-family="${fontFor(3)}" font-size="16" fill="#5c4a32">${esc(el.name)}</text>` : "";
      return `${name}<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" fill="none" stroke="#8a8a8a" stroke-width="1" stroke-dasharray="6 6" rx="8"/>`;
    }
    default:
      return "";
  }
}

export function renderToSvg(scene, opts = {}) {
  const elements = Array.isArray(scene) ? scene : scene.elements || [];
  const keep = elements.filter((e) => e && !e.isDeleted && (opts.frame ? e.frameId === opts.frame || e.id === opts.frame : true));
  const theme = themeTokens(opts.theme);
  const bg = opts.background || theme?.color?.canvas?.$value || scene?.appState?.viewBackgroundColor || "#efe3c8";
  if (opts.fonts) setFonts(opts.fonts);
  let minX, minY, width, height, scale;
  if (opts.viewport) {
    // Explicit framing: the caller owns the viewBox (parity against a known reference size).
    ({ x: minX, y: minY, width, height } = opts.viewport);
    scale = opts.viewport.scale ?? 1;
  } else {
    let maxX = -Infinity, maxY = -Infinity;
    minX = Infinity; minY = Infinity;
    for (const e of keep) {
      if (e.type === "frame" && opts.frame && e.id !== opts.frame) continue;
      const x = num(e.x), y = num(e.y), w = num(e.width), h = num(e.height);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    }
    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 800; maxY = 600; }
    const pad = 24;
    minX -= pad; minY -= pad; maxX += pad; maxY += pad;
    width = maxX - minX; height = maxY - minY;
    scale = opts.width ? opts.width / width : 1;
  }
  const drawable = keep.filter((e) => !(e.type === "frame" && e.id === opts.frame));
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${r2(minX)} ${r2(minY)} ${r2(width)} ${r2(height)}" width="${Math.round(width * scale)}" height="${Math.round(height * scale)}">`,
    opts.background === null ? "" : `<rect x="${r2(minX)}" y="${r2(minY)}" width="${r2(width)}" height="${r2(height)}" fill="${bg}"/>`,
    // frames first, then everything else
    ...drawable.filter((e) => e.type === "frame").map((e) => renderElement(e, theme)),
    ...drawable.filter((e) => e.type !== "frame").map((e) => renderElement(e, theme)),
    `</svg>`,
  ];
  return out.join("\n");
}

// CLI
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (isMain || process.argv[1]?.endsWith("render.mjs")) {
  const args = process.argv.slice(2);
  const flags = {}; const rest = [];
  for (let i = 0; i < args.length; i++) { if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[i + 1]?.startsWith("--") ? true : args[++i]; else rest.push(args[i]); }
  const [file, outFile] = rest;
  const scene = JSON.parse(fs.readFileSync(file, "utf8"));
  const svg = renderToSvg(scene, { width: flags.width ? Number(flags.width) : undefined, frame: flags.frame });
  const target = outFile || file.replace(/\.excalidraw$/, "") + ".svg";
  fs.writeFileSync(target, svg);
  process.stderr.write(`rendered ${target} (${svg.length} bytes, ${(scene.elements || scene).length} elements)\n`);
}
