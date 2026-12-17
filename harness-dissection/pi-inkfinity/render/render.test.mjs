// renderer tests. TDD: these encode Excalidraw's documented semantics (getCornerRadius, absolute
// points, text escaping, frame filtering) and fail if the stripped renderer drifts from them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToSvg, setFonts } from "./render.mjs";

const scene = (elements) => ({ type: "excalidraw", elements });
const rect = (o = {}) => ({ id: "r", type: "rectangle", x: 0, y: 0, width: 200, height: 100, angle: 0, opacity: 100, strokeWidth: 1, strokeColor: "#1e1e1e", backgroundColor: "transparent", ...o });

test("viewBox is the element bounds plus 24 padding", () => {
  const svg = renderToSvg(scene([rect({ x: 10, y: 20, width: 100, height: 50 })]));
  assert.match(svg, /viewBox="-14 -4 148 98"/);
});

test("a rectangle with no roundness is sharp", () => {
  assert.match(renderToSvg(scene([rect()])), /rx="0"/);
});

test("roundness type 2 (proportional) is min(w,h) * 0.25", () => {
  const svg = renderToSvg(scene([rect({ width: 1000, height: 1000, roundness: { type: 2 } })]));
  assert.match(svg, /rx="250"/);
});

test("roundness type 3 (adaptive) caps at its value: 32 over the cutoff", () => {
  const svg = renderToSvg(scene([rect({ width: 1000, height: 1000, roundness: { type: 3, value: 32 } })]));
  assert.match(svg, /rx="32"/);
});

test("roundness type 3 under the cutoff falls back to proportional", () => {
  const svg = renderToSvg(scene([rect({ width: 100, height: 100, roundness: { type: 3, value: 32 } })]));
  assert.match(svg, /rx="25"/); // 100 <= 32/0.25=128 -> 100*0.25
});

test("an ellipse centres in its box", () => {
  const svg = renderToSvg(scene([{ ...rect(), type: "ellipse", x: 0, y: 0, width: 120, height: 60 }]));
  assert.match(svg, /<ellipse cx="60" cy="30" rx="60" ry="30"/);
});

test("a diamond goes through the edge midpoints", () => {
  const svg = renderToSvg(scene([{ ...rect(), type: "diamond", width: 100, height: 100 }]));
  assert.match(svg, /<polygon points="50,0 100,50 50,100 0,50"/);
});

test("an arrow spans its absolute points and grows a head", () => {
  const svg = renderToSvg(scene([{ ...rect(), type: "arrow", x: 5, y: 7, width: 100, height: 0, points: [[0, 0], [100, 0]], strokeColor: "#ff0000" }]));
  assert.match(svg, /<path d="M5 7 L105 7"/);
  assert.match(svg, /<path d="M105 7 L/, "expected an arrowhead");
});

test("endArrowhead null draws no head", () => {
  const svg = renderToSvg(scene([{ ...rect(), type: "arrow", points: [[0, 0], [100, 0]], endArrowhead: null }]));
  const paths = svg.match(/<path /g) || [];
  assert.equal(paths.length, 1, "only the shaft");
});

test("text is XML-escaped", () => {
  const svg = renderToSvg(scene([{ ...rect(), type: "text", text: "a<b&c", fontSize: 16, fontFamily: 1 }]));
  assert.match(svg, /a&lt;b&amp;c/);
  assert.ok(!svg.includes("a<b&c"));
});

test("deleted elements are skipped", () => {
  const svg = renderToSvg(scene([rect({ isDeleted: true })]));
  assert.equal((svg.match(/<rect/g) || []).length, 1, "only the background rect");
});

test("transparent background renders no fill", () => {
  const svg = renderToSvg(scene([rect()]));
  assert.match(svg, /fill="none"/);
});

test("a solid background colour is the fill", () => {
  const svg = renderToSvg(scene([rect({ backgroundColor: "#c2dcfa" })]));
  assert.match(svg, /fill="#c2dcfa"/);
});

test("a dashed stroke becomes a dash array", () => {
  const svg = renderToSvg(scene([rect({ strokeStyle: "dashed", strokeWidth: 2 })]));
  assert.match(svg, /stroke-dasharray="8 8"/);
});

test("--frame keeps only that frame's elements", () => {
  const svg = renderToSvg(scene([
    rect({ id: "a", frameId: "f1", x: 0, y: 0 }),
    rect({ id: "b", frameId: "f2", x: 500, y: 500 }),
  ]), { frame: "f1" });
  assert.match(svg, /viewBox="-24 -24 248 148"/, "bounds are f1's box only");
  assert.equal((svg.match(/<rect/g) || []).length, 2, "background + one element");
});

test("the background can be turned off", () => {
  const svg = renderToSvg(scene([rect()]), { background: null });
  assert.ok(!svg.includes("#efe3c8"));
});

test("fonts can be overridden", () => {
  setFonts({ mono: "Fira Code" });
  const svg = renderToSvg(scene([{ ...rect(), type: "text", text: "x", fontSize: 12, fontFamily: 3 }]));
  assert.match(svg, /font-family="Fira Code"/);
  setFonts(); // reset
});

const DARK = { tokens: { color: { canvas: { $value: "#0e1630" } } } };

test("a dark theme re-inks a non-literal stroke", () => {
  const svg = renderToSvg(scene([rect({ strokeColor: "#1e1e1e" })]), { theme: DARK });
  assert.match(svg, /stroke="#d3d3d3"/);
});

test("literalColor keeps the stored stroke under a dark theme", () => {
  const svg = renderToSvg(scene([rect({ strokeColor: "#1e1e1e", customData: { literalColor: true } })]), { theme: DARK });
  assert.match(svg, /stroke="#1e1e1e"/);
});

test("the theme canvas is the background", () => {
  const svg = renderToSvg(scene([rect()]), { theme: DARK });
  assert.match(svg, /fill="#0e1630"/);
});

test("an explicit background beats the theme canvas", () => {
  const svg = renderToSvg(scene([rect()]), { theme: DARK, background: "#ffffff" });
  assert.match(svg, /fill="#ffffff"/);
});

test("the focused frame's own dashed outline is not drawn", () => {
  const svg = renderToSvg(scene([{ ...rect(), id: "f1", type: "frame", name: "F" }]), { frame: "f1" });
  assert.ok(!svg.includes("stroke-dasharray"), "frame outline belongs to chrome, not the renderer");
});

test("Excalidraw font numbers resolve to their family slots", () => {
  setFonts({ hand: "Shantell Sans", sans: "Nunito", comic: "Comic Shanns Regular" });
  const svg = (ff) => renderToSvg(scene([{ ...rect(), type: "text", text: "x", fontFamily: ff }]));
  assert.match(svg(11), /font-family="Shantell Sans"/);
  assert.match(svg(6), /font-family="Nunito"/);
  assert.match(svg(7), /font-family="Comic Shanns Regular"/);
  setFonts(); // reset
});

test("a roughness-1 shape is drawn as rough paths, not clean vectors", () => {
  const svg = renderToSvg(scene([rect({ roughness: 1 })]));
  assert.ok(!svg.includes('<rect x="0" y="0" width="200"'), "no clean rect for a rough element");
  assert.match(svg, /<path d="M/);
});

test("roughness 0 stays on clean vectors", () => {
  const svg = renderToSvg(scene([rect({ roughness: 0 })]));
  assert.match(svg, /<rect x="0" y="0" width="200" height="100" rx="0"/);
});

test("rough strokes are seed-deterministic", () => {
  const a = renderToSvg(scene([rect({ roughness: 1, seed: 42 })]));
  const b = renderToSvg(scene([rect({ roughness: 1, seed: 42 })]));
  assert.equal(a, b);
});

test("arrowhead types: 'arrow' is a V, 'triangle' is filled", () => {
  const base = { ...rect(), type: "arrow", x: 0, y: 0, points: [[0, 0], [100, 0]], strokeColor: "#ff0000" };
  const v = renderToSvg(scene([{ ...base, endArrowhead: "arrow" }]));
  const t = renderToSvg(scene([{ ...base, endArrowhead: "triangle" }]));
  assert.match(v, /M100 0 L[0-9.-]+ [0-9.-]+ M100 0 L/, "V drawn from the tip");
  assert.match(t, /Z" fill="#ff0000"/, "filled triangle");
});
