// Widget semantics — recover meaning from Excalidraw's flat element bag.
// Pure functions, no DOM. See docs/widget-semantics.md for the architecture.
//
//   customData.widget = { widget, version, id, part, values? }; element id is `<id>-<part>`
//   customData.literalColor: keep the stored colour under any theme
//   a dark canvas re-inks stored colours: filter invert(93%) hue-rotate(180deg)

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgbToHex = ([r, g, b]) => "#" + [r, g, b].map((v) => clamp255(v).toString(16).padStart(2, "0")).join("");

/** CSS `invert(0.93)`: c' = (1-0.93)c + 0.93(1-c) = 0.93 - 0.86c. */
export function invert93(hex) {
  const c = hexToRgb(hex); if (!c) return hex;
  return rgbToHex(c.map((v) => (0.93 - 0.86 * (v / 255)) * 255));
}

/** CSS `hue-rotate(180deg)`: the spec matrix at cosθ=-1, sinθ=0, applied in sRGB (as browsers do). */
export function hueRotate180(hex) {
  const c = hexToRgb(hex); if (!c) return hex;
  const [r, g, b] = c.map((v) => v / 255);
  const R = -0.574 * r + 1.430 * g + 0.144 * b;
  const G = 0.426 * r + 0.430 * g + 0.144 * b;
  const B = 0.426 * r + 1.430 * g - 0.856 * b;
  return rgbToHex([R, G, B].map((v) => v * 255));
}

/** A stored colour as it shows under a dark canvas. */
export const reink = (hex) => hueRotate180(invert93(hex));

const isDark = (theme) => {
  const canvas = theme?.color?.canvas?.$value ?? theme?.color?.canvas;
  const c = hexToRgb(canvas);
  if (!c) return false;
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 < 0.5;
};

/**
 * The final paint of one element under a theme: a role maps to a theme token, `literalColor` keeps
 * the stored colour, and otherwise the stored colour is re-inked when the canvas is dark.
 */
export function resolvePaint(el, theme = {}) {
  const literal = el?.customData?.literalColor === true;
  const roleMap = theme.roles || {};
  const roleToken = el?.role ? roleMap[el.role] : undefined;
  const pick = (stored, token) => {
    if (token) return token;
    if (literal || !stored || stored === "transparent") return stored;
    return isDark(theme) ? reink(stored) : stored;
  };
  return {
    stroke: pick(el?.strokeColor, roleToken),
    fill: pick(el?.backgroundColor, roleToken && el?.backgroundColor !== "transparent" ? roleToken : undefined),
    literal,
  };
}

/** Merge the `values` an instance's parts carry; a later part wins, `null` deletes a slot. */
export function mergeValues(parts) {
  const out = {};
  for (const p of parts) {
    const v = p?.customData?.widget?.values;
    if (!v || typeof v !== "object") continue;
    for (const [k, val] of Object.entries(v)) { if (val === null) delete out[k]; else out[k] = val; }
  }
  return out;
}

const boxOf = (els) => {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const e of els) {
    const x = e.x ?? 0, y = e.y ?? 0, w = e.width ?? 0, h = e.height ?? 0;
    x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x + w); y2 = Math.max(y2, y + h);
  }
  return isFinite(x1) ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : { x: 0, y: 0, width: 0, height: 0 };
};

/** Group a scene's elements into widget instances, keyed by `customData.widget.id`. */
export function indexWidgets(elements) {
  const byId = new Map();
  for (const el of elements || []) {
    const w = el?.customData?.widget;
    if (!w?.id) continue;
    let inst = byId.get(w.id);
    if (!inst) {
      inst = { id: w.id, widget: w.widget, version: Math.max(w.version ?? 1, 1), parts: [], roles: new Set(), literal: true };
      byId.set(w.id, inst);
    }
    inst.parts.push(el);
    if (el.role) inst.roles.add(el.role);
    if (el.customData?.literalColor !== true) inst.literal = false;
    inst.version = Math.max(inst.version, w.version ?? 1);
  }
  for (const inst of byId.values()) {
    inst.values = mergeValues(inst.parts);
    inst.box = boxOf(inst.parts);
    inst.roles = [...inst.roles];
    inst.partIds = inst.parts.map((p) => p.id);
    delete inst.parts;
  }
  return byId;
}

/** Frames and their children, by `frameId`. */
export function resolveFrames(elements) {
  const frames = new Map();
  for (const el of elements || []) {
    if (el?.type === "frame" && !el.isDeleted) frames.set(el.id, { id: el.id, name: el.name ?? "", box: boxOf([el]), children: [] });
  }
  for (const el of elements || []) {
    if (!el?.frameId || el.type === "frame") continue;
    frames.get(el.frameId)?.children.push(el.id);
  }
  for (const f of frames.values()) f.count = f.children.length;
  return frames;
}

/** Match an instance to its definition: `{ bound, drift, gap }`. */
export function bindDefinition(instance, definitions = []) {
  const def = definitions.find((d) => d.widget === instance.widget);
  if (!def) return { bound: null, gap: `no definition for ${instance.widget}` };
  const drift = def.version !== instance.version ? `drawn v${instance.version}, definition v${def.version}` : null;
  return { bound: def, drift };
}
