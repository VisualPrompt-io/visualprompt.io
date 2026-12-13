// Checks capture mode: exact size, ready flag, measured layout, no console errors, and that the
// same arrangement id gives the same PNG twice (fresh page each time).
// Usage: node tools/stage/check-capture.mjs [--base http://localhost:8651] [--ids c8-l0-s4,c0-l1-s2]
import { launchBrowser } from "./browser.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FRAME } from "../../src/stage/config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const base = arg("--base", "http://localhost:8651");
const ids = arg("--ids", "c8-l0-s4,c0-l1-s2,c4-l8-s6").split(",");
const outDir = path.join(root, "tools/out/stage/capture");
mkdirSync(outDir, { recursive: true });

const browser = await launchBrowser();
let failed = false;

async function shoot(id, run) {
  const context = await browser.newContext({ viewport: { width: FRAME.width, height: FRAME.height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = [];
  // SwiftShader reports its own readback as a "GPU stall" when the screenshot reads the canvas;
  // that is the test harness, not the page.
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && !/GL Driver Message .*ReadPixels/.test(m.text()) && problems.push(`${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/?capture=${id}`);
  await page.waitForFunction(() => document.documentElement.dataset.stageReady === "1", null, { timeout: 20000 });
  const info = await page.evaluate(() => ({
    capture: window.__stageCapture,
    canvas: (() => {
      const c = document.querySelector("canvas.stage-capture-canvas");
      const r = c.getBoundingClientRect();
      return { w: c.width, h: c.height, cssW: r.width, cssH: r.height, x: r.x, y: r.y };
    })(),
    visibleOthers: [...document.body.children].filter((el) => !el.matches("canvas.stage-capture-canvas") && getComputedStyle(el).display !== "none").length,
  }));
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: FRAME.width, height: FRAME.height } });
  await context.close();
  const file = path.join(outDir, `${id}-run${run}.png`);
  writeFileSync(file, png);
  return { png, info, problems, file };
}

for (const id of ids) {
  const a = await shoot(id, 1);
  const b = await shoot(id, 2);
  const ha = createHash("sha256").update(a.png).digest("hex").slice(0, 16);
  const hb = createHash("sha256").update(b.png).digest("hex").slice(0, 16);
  const c = a.info.canvas;
  const sizeOk = c.w === FRAME.width && c.h === FRAME.height && c.cssW === FRAME.width && c.cssH === FRAME.height;
  const same = ha === hb;
  const layoutOk = a.info.capture?.layout?.length === 3 && a.info.capture.layout.every((l) => l.box.every((v) => v >= -0.05 && v <= 1.05));
  const ok = sizeOk && same && layoutOk && !a.problems.length && !b.problems.length && a.info.visibleOthers === 0;
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${id}  canvas ${c.w}x${c.h} css ${c.cssW}x${c.cssH}  png ${ha} ${same ? "==" : "!="} ${hb}  others visible ${a.info.visibleOthers}  problems ${[...a.problems, ...b.problems].join(" | ") || "none"}`);
  console.log(`     ${JSON.stringify(a.info.capture)}`);
}
await browser.close();
if (failed) process.exitCode = 1;
