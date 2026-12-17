// Pixel-parity harness. For each fixture frame: render ours, diff against Inkfinity's reference,
// assert the measured PSNR/SSIM stay at or above a ratcheting floor, and write the side-by-side
// and difference images under parity/out/.
//
// Floors are the current agreement; every milestone raises them. A floor that drops is a
// regression, not a tolerance to widen.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FRAMES } from "./framing.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const oursDir = path.join(here, "ours");
const refDir = path.join(here, "ref");
const outDir = path.join(here, "out");

// Baseline measured on `render-parity` with the stripped renderer before theme/font/roughness work.
// PSNR in dB; SSIM 0..1. Raised on each accepted milestone.
const FLOOR = {
  flavor:       { psnr: 1.90, ssim: 0.265 },
  visit:        { psnr: 3.00, ssim: 0.302 },
  "ad-masthead": { psnr: 1.85, ssim: 0.281 },
  "spec-legend": { psnr: 2.18, ssim: 0.274 },
  "spec-sources": { psnr: 2.03, ssim: 0.254 },
  "cli-lab":    { psnr: 1.80, ssim: 0.134 },
  "spec-map":   { psnr: 1.85, ssim: 0.243 },
};

function runDiff(frame) {
  const out = execFileSync("bash", [
    path.join(here, "diff.sh"),
    path.join(oursDir, `${frame}.png`),
    path.join(refDir, `${frame}.png`),
    path.join(outDir, frame),
  ], { encoding: "utf8" });
  const num = (label) => {
    const m = out.match(new RegExp(`^${label} (\\S+)`, "m"));
    return m?.[1] === "inf" ? Infinity : Number(m?.[1]);
  };
  return { psnr: num("PSNR"), ssim: num("SSIM") };
}

before(() => {
  fs.mkdirSync(outDir, { recursive: true });
  if (!fs.existsSync(path.join(refDir, "flavor.png"))) {
    throw new Error("missing parity/ref/*.png; run `node parity/capture.mjs` first");
  }
  execFileSync("node", [path.join(here, "render-ours.mjs"), "--force", "--theme"], { stdio: "inherit" });
});

for (const frame of FRAMES) {
  test(`${frame}: ours agrees with Inkfinity's render`, () => {
    const { psnr, ssim } = runDiff(frame);
    const floor = FLOOR[frame];
    const db = Number.isFinite(psnr) ? psnr.toFixed(3) : "inf";
    assert.ok(psnr >= floor.psnr, `${frame} PSNR ${db} < floor ${floor.psnr}`);
    assert.ok(ssim >= floor.ssim, `${frame} SSIM ${ssim.toFixed(3)} < floor ${floor.ssim}`);
    for (const suffix of ["-sbs.png", "-diff.png"]) {
      assert.ok(fs.existsSync(path.join(outDir, `${frame}${suffix}`)), `${frame}${suffix} written`);
    }
    console.log(`  ${frame.padEnd(13)} PSNR ${db.padStart(8)}  SSIM ${ssim.toFixed(3)}`);
  });
}
