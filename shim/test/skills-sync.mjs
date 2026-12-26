// Live test: the shim's skills adapter pulls Inkfinity's library over MCP into a local cache.
//
//   node shim/test/skills-sync.mjs [all|library|<names>]
//
// Needs a logged-in Inkfinity MCP (`/mcp login inkfinity`). Exits 0 only if the expected files land.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { InkfinityTransport } from "../src/transport.mjs";
import { InkfinitySkills } from "../src/skills.mjs";

const filter = process.argv[2] || "library";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shim-skills-"));
const fail = (why) => { console.error("SKILLS-SYNC FAIL:", why); process.exit(1); };

const t = new InkfinityTransport({ agent: "shim-sync-test", name: "shim-sync-test", log: () => {} });
await t.connect({ announce: false });
const skills = new InkfinitySkills({ transport: t, dir, filter, log: console.error });

const t0 = Date.now();
const first = await skills.sync();
console.log(`synced ${first.names.length} skills (${first.fetched} files) in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
if (!first.names.includes("concept-seam")) fail("concept-seam missing from the library");

const md = path.join(dir, "concept-seam", "SKILL.md");
const widget = path.join(dir, "concept-seam", "widgets", "seam-row.json");
if (!fs.existsSync(md)) fail("concept-seam/SKILL.md not written");
if (!fs.existsSync(widget)) fail("concept-seam/widgets/seam-row.json not written");
const text = fs.readFileSync(md, "utf8");
if (!/^---\r?\n[\s\S]*?\nname:\s*concept-seam\b/m.test(text) && !/^---\r?\nname:\s*concept-seam\b/m.test(text)) fail("SKILL.md has no pi frontmatter");

const t1 = Date.now();
const second = await skills.sync();
if (second.fetched !== 0) fail(`re-sync fetched ${second.fetched} unchanged files`);
if (!fs.existsSync(path.join(dir, "manifest.json"))) fail("no digest manifest");

t.close();
console.log(`SKILLS-SYNC PASS (cached re-sync ${((Date.now() - t1) / 1000).toFixed(2)}s, 0 files fetched) in ${dir}`);
process.exit(0);
