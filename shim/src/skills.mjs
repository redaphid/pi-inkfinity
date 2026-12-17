// Inkfinity skills → native pi skills, over MCP (no git clone).
//
// Inkfinity advertises the SEP-2640 skills extension
// (`extensions: {"io.modelcontextprotocol/skills": {}}`) and answers `skills/list`
// with each skill's frontmatter plus every file it ships (SKILL.md, widgets/, templates/,
// references/, scripts/). pi has no SEP-2640 support and cannot enumerate them itself, so
// the shim pulls the library over its own connection and materializes it into a cache dir
// with pi's own on-disk skill layout. `resources_discover` then hands pi that directory.
//
// The cache is digest-keyed: a re-sync reads only files whose digest changed, and an
// unreachable server still yields the last good copy (skills work offline).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const DEFAULT_DIR = path.join(os.homedir(), ".cache", "pi-inkfinity", "skills");
const SKILL_SUFFIX = "/SKILL.md";

const sha256 = (s) => "sha256:" + crypto.createHash("sha256").update(s, "utf8").digest("hex");

/** Parse `--- key: value ---` frontmatter enough to name a skill. */
function frontmatterName(md, fallback) {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  if (m) { const n = /^name:\s*(.+)$/m.exec(m[1]); if (n) return n[1].trim().replace(/^["']|["']$/g, ""); }
  return fallback;
}

const dirName = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64) || "skill";

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const at = i++; out[at] = await fn(items[at], at); }
  }));
  return out;
}

export class InkfinitySkills {
  /** @param {{transport:import("./transport.mjs").InkfinityTransport, dir?:string, filter?:string, log?:(...a:any[])=>void}} opts */
  constructor(opts) {
    this.transport = opts.transport;
    this.dir = opts.dir || process.env.PI_INKFINITY_CACHE || DEFAULT_DIR;
    this.filter = (opts.filter ?? process.env.PI_INKFINITY_SKILLS ?? "all").trim();
    this.log = opts.log || ((...a) => console.log("[inkfinity-skills]", ...a));
  }

  enabled() { return this.filter !== "off"; }

  /** Ask the server for its skills. Prefers SEP-2640; falls back to plain resources. */
  async enumerate() {
    try {
      const res = await this.transport.rpc("skills/list", {});
      if (res?.skills?.length) return res.skills.map((s) => ({ root: s.uri.replace(/\/SKILL\.md$/, ""), name: s.frontmatter?.name, resources: s.resources ?? [] }));
    } catch (e) { this.log("skills/list unavailable:", e.message); }
    return this.#enumerateResources();
  }

  async #enumerateResources() {
    const byRoot = new Map();
    let cursor;
    do {
      const page = await this.transport.rpc("resources/list", cursor ? { cursor } : {});
      for (const r of page?.resources ?? []) {
        if (!r.uri?.endsWith(SKILL_SUFFIX)) continue;
        const root = r.uri.slice(0, -SKILL_SUFFIX.length);
        byRoot.set(root, { root, name: r.name, resources: [{ uri: r.uri }] });
      }
      cursor = page?.nextCursor;
    } while (cursor);
    return [...byRoot.values()];
  }

  #select(skills) {
    if (this.filter === "all") return skills;
    if (this.filter === "library") return skills.filter((s) => s.root.includes("/library/"));
    const wanted = new Set(this.filter.split(",").map((x) => x.trim()).filter(Boolean));
    return skills.filter((s) => wanted.has(s.name) || [...wanted].some((w) => s.root.endsWith(`/${w}`)));
  }

  /** Materialize the selected skills into `dir`. Returns { dir, names, fetched, pruned, ok }. */
  async sync({ log = this.log } = {}) {
    const manifestPath = path.join(this.dir, "manifest.json");
    const prev = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : { resources: {} };
    const next = { updated: new Date().toISOString(), resources: {} };
    const names = [];
    let fetched = 0;

    const enumerated = await this.enumerate();
    const skills = this.#select(enumerated).sort((a, b) => a.root.localeCompare(b.root));

    for (const skill of skills) {
      const anchor = skill.resources.find((r) => r.uri === `${skill.root}${SKILL_SUFFIX}`) ?? {};
      const name = dirName(skill.name ?? skill.root.split("/").pop());
      names.push(name);
      const rootDir = path.join(this.dir, name);

      const jobs = skill.resources.filter((r) => r.uri.startsWith(skill.root + "/"));
      const results = await pool(jobs, 8, async (res) => {
        const rel = res.uri.slice(skill.root.length + 1);
        const target = path.join(rootDir, rel);
        const known = prev.resources[res.uri];
        const digest = res.digest;
        if (digest && known === digest && fs.existsSync(target)) return { uri: res.uri, digest, skipped: true };
        const text = await this.transport.readResource(res.uri);
        const got = digest || sha256(text);
        if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== text) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, text);
          fetched++;
        }
        return { uri: res.uri, digest: got, skipped: false };
      });

      for (const r of results) next.resources[r.uri] = r.digest;
      // If the server names the skill differently from its directory, keep frontmatter authoritative.
      const mdPath = path.join(rootDir, "SKILL.md");
      if (fs.existsSync(mdPath)) {
        const fm = frontmatterName(fs.readFileSync(mdPath, "utf8"), name);
        if (dirName(fm) !== name) log(`note: ${skill.root} declares name "${fm}"`);
      }
      void anchor;
    }

    // Prune skill directories that no longer exist upstream.
    const keep = new Set(names);
    if (fs.existsSync(this.dir)) {
      for (const entry of fs.readdirSync(this.dir)) {
        const full = path.join(this.dir, entry);
        if (entry === "manifest.json" || !fs.statSync(full).isDirectory() || keep.has(entry)) continue;
        fs.rmSync(full, { recursive: true, force: true });
      }
    }
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(next, null, 2));
    return { dir: this.dir, names, fetched, ok: true };
  }

  /** Sync, never throw. On failure, return the last good cache dir if it exists. */
  async syncSafe({ log = this.log } = {}) {
    try { return await this.sync({ log }); }
    catch (e) {
      const haveCache = fs.existsSync(path.join(this.dir, "manifest.json"));
      log(`sync failed: ${e.message}${haveCache ? " (serving cached skills)" : ""}`);
      return { dir: this.dir, names: [], fetched: 0, ok: false, cached: haveCache, error: e.message };
    }
  }
}

export { DEFAULT_DIR, dirName, frontmatterName };
