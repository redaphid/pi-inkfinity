// Skills: enumerate Inkfinity's library over MCP and hand pi an on-disk cache. pi has no
// SEP-2640 support, so `resources_discover` is the only way in.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { InkfinitySkills, DEFAULT_DIR as SKILLS_DIR } from "./skills.mjs";
import { boardTransport, log, type ShimState } from "./state";

interface SkillSyncResult {
  dir: string;
  names: string[];
  fetched?: number;
  ok: boolean;
  cached?: boolean;
  error?: string;
}

/** Where the library is materialized; the cached copy still serves when the server is unreachable. */
export function skillsCacheDir(): string {
  return process.env.PI_INKFINITY_CACHE || SKILLS_DIR;
}

export function registerSkillsDiscovery(pi: ExtensionAPI, state: ShimState): void {
  pi.on("resources_discover", async () => {
    if (state.config.skills === "off") return undefined;
    try {
      const debugLog = (...a: unknown[]) => log(state, ...a);
      const t = await boardTransport(state);
      const skills = new InkfinitySkills({ transport: t, filter: state.config.skills, log: debugLog });
      const res = (await skills.syncSafe({ log: debugLog })) as SkillSyncResult;
      state.ctx?.ui.setStatus("inkfinity", `skills: ${res.names.length}${res.ok ? "" : " (cached)"}`);
      return res.ok || res.cached ? { skillPaths: [res.dir] } : undefined;
    } catch (e) {
      log(state, "skills discovery failed:", (e as Error).message);
      state.ctx?.ui.setStatus("inkfinity", "skills: unavailable");
      return undefined;
    }
  });
}
