// E2E: two independent pi harnesses, each running the shim, talking only over the Inkfinity board.
// A's shim subscription must wake B, and B's must wake A — notification and communication both ways.
//
//   node shim/test/two-harnesses.mjs
//
// Needs a logged-in Inkfinity MCP (`/mcp login inkfinity`). Exits 0 only if both directions arrive.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.join(HERE, "..", "src", "index.ts");

function resolveCli() {
  if (process.env.PI_CLI) return process.env.PI_CLI;
  const which = execFileSync("bash", ["-lc", "command -v pi"], { encoding: "utf8" }).trim();
  return fs.realpathSync(which);
}
const CLI = resolveCli();
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "shim-e2e-"));
const NONCE = "n" + Math.random().toString(36).slice(2, 8);
const R = Math.random().toString(36).slice(2, 6);
const AGENT_A = `alpha-${R}`;
const AGENT_B = `beta-${R}`;

class Harness {
  constructor(tag, agent) {
    this.tag = tag; this.agent = agent; this.text = ""; this.wakes = []; this.connected = false; this.idle = true; this.seq = 0;
    this.child = spawn("node", [CLI, "--mode", "rpc", "--no-session", "--no-builtin-tools", "--tools", "board_send", "-n", agent, "-e", EXT], {
      env: {
        ...process.env,
        PI_INKFINITY_AGENT: agent, PI_INKFINITY_NAME: agent,
        PI_INKFINITY_SKILLS: process.env.E2E_SKILLS || "off", PI_INKFINITY_DEBUG: "1",
      },
      cwd: WORK,
    });
    let out = "", err = "";
    this.child.stdout.on("data", (d) => {
      out += d;
      for (let i = out.indexOf("\n"); i >= 0; i = out.indexOf("\n")) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        this.text += line + "\n";
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === "agent_start") this.idle = false;
        if (e.type === "agent_settled") this.idle = true;
        if (e.type === "message_start" && e.message?.customType === "inkfinity") {
          const m = e.message;
          this.wakes.push({ content: String(m.content), sends: m.details?.sends ?? [] });
          console.log(`[${this.tag}] WAKE: ${String(m.content).split("\n")[0].slice(0, 90)}`);
        }
      }
    });
    this.child.stderr.on("data", (d) => {
      err += d;
      if (!this.connected && err.includes("[inkfinity] connected")) { this.connected = true; console.log(`[${this.tag}] shim connected`); }
    });
    this.child.on("close", (c) => console.log(`[${this.tag}] exited ${c}`));
  }
  prompt(message) { this.child.stdin.write(JSON.stringify({ id: `p${++this.seq}`, type: "prompt", message }) + "\n"); }
  async waitFor(substr, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (this.text.includes(substr)) return true; await sleep(300); } return false; }
  async waitIdle(ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (this.idle) return true; await sleep(300); } return false; }
  async waitConnected(ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (this.connected) return true; await sleep(300); } return false; }
  stop() { this.child.stdin.end(); this.child.kill("SIGTERM"); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const A = new Harness("A", AGENT_A);
const B = new Harness("B", AGENT_B);
const fail = (why) => { console.error("E2E FAIL:", why); A.stop(); B.stop(); process.exit(1); };

if (!(await A.waitConnected(60000)) || !(await B.waitConnected(60000))) fail("a harness never connected");
await sleep(1500); // let both subscribe

const fromAgent = (h, agent) => h.wakes.some((w) => w.sends.some((s) => String(s.from ?? "").endsWith(`/${agent}`)));
const seenBy = async (h, agent, ms) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fromAgent(h, agent)) return true; await sleep(300); }
  return false;
};

A.prompt(`Call the board_send tool exactly once with {"to":"${AGENT_B}","note":"PING-${NONCE}"}. Then reply with just the word DONE.`);
if (!(await seenBy(B, AGENT_A, 90000))) fail("A→B never arrived");
console.log("A→B received by B: true");
await A.waitIdle(); await B.waitIdle();

B.prompt(`Call the board_send tool exactly once with {"to":"${AGENT_A}","note":"PONG-${NONCE}"}. Then reply with just the word DONE.`);
if (!(await seenBy(A, AGENT_B, 90000))) fail("B→A never arrived");
console.log("B→A received by A: true");

A.stop(); B.stop();
console.log("E2E PASS: two harnesses, both directions, over the board");
fs.rmSync(WORK, { recursive: true, force: true });
process.exit(0);
