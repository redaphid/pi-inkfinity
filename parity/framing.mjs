// Exact framing of Inkfinity's own render, measured from parity/ref PNGs (see parity/README).
// The content region is the frame box scaled to a clamped width, below a 34px chrome band
// (32px canvas + a 2px border). Shared by render-ours and the parity tests so both agree.
export const HEADER = 34;
export const BORDER = 2;
export const BORDER_COLOR = "#252c43";
export const MIN_WIDTH = 1024;
export const MAX_WIDTH = 2048;

/** The parity fixture set: small label frames through the large protocol map. */
export const FRAMES = ["flavor", "visit", "ad-masthead", "spec-legend", "spec-sources", "cli-lab", "spec-map"];

/** The pixel viewport Inkfinity uses for a frame: content spans the frame box, header sits above. */
export function viewportFor(frame) {
  const w = frame.width, h = frame.height;
  const outWidth = Math.min(Math.max(Math.round(w), MIN_WIDTH), MAX_WIDTH);
  const scale = outWidth / w;
  // Measured: the content region is one pixel shorter than the scaled box, header included on top.
  const contentH = Math.round((outWidth * h) / w) - 1;
  return { x: frame.x, y: frame.y, width: w, height: h, scale, outWidth, contentH, outHeight: contentH + HEADER };
}
