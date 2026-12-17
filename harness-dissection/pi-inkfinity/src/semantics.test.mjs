// TDD for the semantic layer. Encodes the theme re-ink rule and the widget grouping contract
// observed on the mcp-cli board (customData.widget, literalColor, `<id>-<part>` ids).
import { test } from "node:test";
import assert from "node:assert/strict";
import { invert93, hueRotate180, reink, resolvePaint, mergeValues, indexWidgets, resolveFrames, bindDefinition } from "./semantics.mjs";

const DARK = { color: { canvas: { $value: "#0e1630" } }, roles: { service: "#ff8a3d" } };
const part = (id, o = {}) => ({ id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, customData: { widget: { widget: "w", version: 1, id: "w1", part: id.split("-").pop() }, literalColor: true }, ...o });

test("invert(93%) takes #1e1e1e to #d3d3d3", () => {
  assert.equal(invert93("#1e1e1e"), "#d3d3d3");
});

test("hue-rotate(180deg) keeps greys and moves red to teal", () => {
  assert.equal(hueRotate180("#d3d3d3"), "#d3d3d3");
  assert.equal(hueRotate180("#ff0000"), "#006d6d");
});

test("the dark re-ink matches the theme guide's worked example", () => {
  assert.equal(reink("#1e1e1e"), "#d3d3d3");
});

test("literalColor keeps the stored colour under a dark theme", () => {
  const el = { strokeColor: "#1e1e1e", backgroundColor: "transparent", customData: { literalColor: true } };
  assert.equal(resolvePaint(el, DARK).stroke, "#1e1e1e");
});

test("a non-literal colour is re-inked on a dark canvas", () => {
  const el = { strokeColor: "#1e1e1e", backgroundColor: "transparent" };
  assert.equal(resolvePaint(el, DARK).stroke, "#d3d3d3");
});

test("a role takes the theme token, beating the stored colour", () => {
  const el = { role: "service", strokeColor: "#1e1e1e", backgroundColor: "transparent" };
  assert.equal(resolvePaint(el, DARK).stroke, "#ff8a3d");
});

test("mergeValues unions parts and lets null delete a slot", () => {
  const v = mergeValues([
    { customData: { widget: { values: { a: 1, b: 2 } } } },
    { customData: { widget: { values: { b: null, c: 3 } } } },
  ]);
  assert.deepEqual(v, { a: 1, c: 3 });
});

test("indexWidgets groups a widget's parts, merges values, unions the box", () => {
  const els = [
    part("w1-a", { x: 0, y: 0, width: 20, height: 10, customData: { widget: { widget: "w", version: 2, id: "w1", part: "a", values: { k: "v" } }, literalColor: true } }),
    part("w1-b", { x: 30, y: 40, width: 10, height: 10 }),
    { id: "loose", type: "text", x: 0, y: 0, width: 5, height: 5 },
  ];
  const w = indexWidgets(els).get("w1");
  assert.equal(w.widget, "w");
  assert.equal(w.version, 2);
  assert.deepEqual(w.values, { k: "v" });
  assert.deepEqual(w.box, { x: 0, y: 0, width: 40, height: 50 });
  assert.equal(w.literal, true);
  assert.deepEqual(w.partIds, ["w1-a", "w1-b"]);
  assert.equal(indexWidgets(els).size, 1, "loose elements do not make instances");
});

test("a non-literal part clears the instance's literal flag", () => {
  const w = indexWidgets([part("w1-a"), part("w1-b", { customData: { widget: { widget: "w", version: 1, id: "w1", part: "b" } } })]).get("w1");
  assert.equal(w.literal, false);
});

test("resolveFrames links children by frameId", () => {
  const els = [
    { id: "f1", type: "frame", x: 0, y: 0, width: 100, height: 100, name: "One" },
    { id: "c1", type: "rectangle", frameId: "f1", x: 10, y: 10, width: 5, height: 5 },
    { id: "c2", type: "text", frameId: "f1", x: 20, y: 20, width: 5, height: 5 },
  ];
  const f = resolveFrames(els).get("f1");
  assert.equal(f.name, "One");
  assert.deepEqual(f.children, ["c1", "c2"]);
  assert.equal(f.count, 2);
});

test("bindDefinition reports a version drift and a missing definition", () => {
  assert.equal(bindDefinition({ widget: "w", version: 2 }, [{ widget: "w", version: 1 }]).drift, "drawn v2, definition v1");
  assert.match(bindDefinition({ widget: "nope", version: 1 }, []).gap, /no definition/);
});
