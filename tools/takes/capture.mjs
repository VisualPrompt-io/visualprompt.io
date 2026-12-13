/**
 * Photographs the stage for every arrangement: what a take is rendered from.
 *
 * Opens /?capture=<id> (the stage's capture mode: only the stage canvas, 1536 × 864 CSS px at
 * device pixel ratio 1, no tags or other UI), waits for html[data-stage-ready="1"] and saves
 *   <id>.png   the frame, lossless (for looking at)
 *   <id>.jpg   the same frame as JPEG at quality 92, which is what the app's editor sends
 *   <id>.json  the camera and every object's measured box in the frame (window.__stageCapture)
 * to tools/out/takes/captures/. Free and local: no network beyond the local server.
 *
 *   node tools/takes/capture.mjs                      every arrangement (skips ones already captured)
 *   node tools/takes/capture.mjs --only=c8-l0-s4,c0-l1-s2 --force
 *   node tools/takes/capture.mjs --fixed=sofa         only arrangements with the sofa at home
 *   node tools/takes/capture.mjs --base=http://localhost:8654/ --concurrency=4
 *
 * With no server at --base (default http://localhost:8654/), it serves site/ itself on that port.
 */
import { createServer } from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import * as stage from "../../src/stage/config.js";
import { enumerateArrangements, OBJECTS, parseArrangementId, parseFlags, parseIdList } from "./arrangements.mjs";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const SITE = join(ROOT, "site");
const WIDTH = stage.FRAME.width;
const HEIGHT = stage.FRAME.height;
const READY = stage.CAPTURE_READY_ATTR;
/** The app's editor encodes its capture as JPEG at 0.92 (src/editor/viewportCapture.ts). */
const JPEG_QUALITY = 92;

const flags = parseFlags(process.argv.slice(2));
const base = new URL(typeof flags.base === "string" ? flags.base : "http://localhost:8654/");
const outDir = resolve(ROOT, typeof flags.out === "string" ? flags.out : "tools/out/takes/captures");
const concurrency = Math.max(1, Number(flags.concurrency ?? 4));
const timeoutMs = Number(flags.timeout ?? 30_000);
const fixed = typeof flags.fixed === "string" ? flags.fixed.split(",").filter(Boolean) : [];
const ids = typeof flags.only === "string"
  ? parseIdList(flags.only)
  : enumerateArrangements({ fixed }).map((a) => a.id);

// ---- local server, only when nothing answers at --base ---------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".webp": "image/webp", ".avif": "image/avif", ".png": "image/png",
  ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain",
  ".xml": "application/xml", ".webmanifest": "application/manifest+json",
};

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

function serveSite(port) {
  const server = createServer(async (req, res) => {
    try {
      let path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
      if (path.endsWith("/")) path += "index.html";
      const file = join(SITE, path);
      if (!file.startsWith(SITE)) throw new Error("outside site/");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
    }
  });
  return new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok(server)));
}

// ---- checks -------------------------------------------------------------------------------------

/** What capture mode hands over must be complete and agree with the id it was opened with. */
function checkCapture(id, info) {
  const problems = [];
  if (!info || typeof info !== "object") return ["window.__stageCapture is missing"];
  if (info.id !== id) problems.push(`id is ${JSON.stringify(info.id)}, expected ${id}`);
  const cam = info.camera;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const vec = (v) => v && num(v.x) && num(v.y) && num(v.z);
  if (!cam || !vec(cam.cameraPosition) || !vec(cam.pivot)) problems.push("camera position or pivot missing");
  if (cam && cam.isometric !== false) problems.push("camera.isometric should be false");
  if (cam && !(num(cam.fovDeg) && cam.fovDeg > 0 && cam.fovDeg < 180)) problems.push("camera.fovDeg missing");
  if (cam?.viewport?.width !== WIDTH || cam?.viewport?.height !== HEIGHT) problems.push(`camera.viewport is not ${WIDTH}×${HEIGHT}`);
  const cells = parseArrangementId(id);
  const layout = Array.isArray(info.layout) ? info.layout : [];
  for (const name of OBJECTS) {
    const item = layout.find((it) => it?.object === name);
    if (!item) { problems.push(`no layout entry for ${name}`); continue; }
    if (item.cell !== cells[name]) problems.push(`${name} is in cell ${item.cell}, the id says ${cells[name]}`);
    if (!Array.isArray(item.world) || item.world.length !== 3 || !item.world.every(num)) problems.push(`${name}: world position missing`);
    const b = item.box;
    if (!Array.isArray(b) || b.length !== 4 || !b.every(num) || b[2] <= b[0] || b[3] <= b[1]) problems.push(`${name}: box missing or empty`);
    else if (b[0] < 0 || b[1] < 0 || b[2] > 1 || b[3] > 1) problems.push(`${name}: box ${JSON.stringify(b)} leaves the frame`);
  }
  if (layout.length !== OBJECTS.length) problems.push(`layout has ${layout.length} entries, expected ${OBJECTS.length}`);
  return problems;
}

// ---- run ---------------------------------------------------------------------------------------

await mkdir(outDir, { recursive: true });
let server = null;
if (!(await reachable(base))) {
  server = await serveSite(Number(base.port || 80));
  console.log(`serving site/ at ${base.href}`);
}

const todo = [];
for (const id of ids) {
  const done = await stat(join(outDir, `${id}.json`)).then(() => true, () => false);
  if (!done || flags.force) todo.push(id);
}
console.log(`${ids.length} arrangements, ${todo.length} to capture → ${outDir}`);

const browser = await chromium.launch({
  // A machine without a usable GPU still gets WebGL, from SwiftShader.
  args: ["--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
const failures = [];
const queue = [...todo];
let glNotes = 0;
let finished = 0;

async function worker() {
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    // Chromium's own note when a screenshot reads the WebGL canvas back; not the page's doing.
    if (/GL Driver Message \(OpenGL, Performance/.test(m.text())) { glNotes++; return; }
    problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText ?? ""}`));
  page.on("request", (r) => {
    if (new URL(r.url()).origin !== base.origin && !r.url().startsWith("data:") && !r.url().startsWith("blob:")) {
      problems.push(`third-party request: ${r.url()}`);
    }
  });

  for (let id = queue.shift(); id; id = queue.shift()) {
    problems.length = 0;
    try {
      await page.goto(new URL(`/?${stage.CAPTURE_PARAM}=${encodeURIComponent(id)}`, base).href, { waitUntil: "load", timeout: timeoutMs });
      await page.waitForFunction((attr) => document.documentElement.dataset[attr] === "1", READY, { timeout: timeoutMs });
      const info = await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        const r = canvas?.getBoundingClientRect();
        return {
          capture: globalThis.__stageCapture ?? null,
          dpr: devicePixelRatio,
          canvas: r ? { x: r.x, y: r.y, width: r.width, height: r.height, pxWidth: canvas.width, pxHeight: canvas.height } : null,
        };
      });
      problems.push(...checkCapture(id, info.capture));
      if (info.dpr !== 1) problems.push(`devicePixelRatio is ${info.dpr}`);
      const c = info.canvas;
      if (!c || c.x !== 0 || c.y !== 0 || c.width !== WIDTH || c.height !== HEIGHT) {
        problems.push(`canvas is ${JSON.stringify(c)}, expected ${WIDTH}×${HEIGHT} at 0,0`);
      } else if (c.pxWidth !== WIDTH || c.pxHeight !== HEIGHT) {
        problems.push(`canvas drawing buffer is ${c.pxWidth}×${c.pxHeight}, expected ${WIDTH}×${HEIGHT}`);
      }
      const clip = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
      const png = await page.screenshot({ type: "png", clip });
      const jpg = await page.screenshot({ type: "jpeg", quality: JPEG_QUALITY, clip });
      await writeFile(join(outDir, `${id}.png`), png);
      await writeFile(join(outDir, `${id}.jpg`), jpg);
      if (problems.length) throw new Error(problems.join("; "));
      const record = {
        id,
        cells: parseArrangementId(id),
        camera: info.capture.camera,
        layout: info.capture.layout,
        image: { file: `${id}.jpg`, mimeType: "image/jpeg", width: WIDTH, height: HEIGHT, bytes: jpg.length },
        capturedAt: new Date().toISOString(),
      };
      await writeFile(join(outDir, `${id}.json`), JSON.stringify(record, null, 2) + "\n");
    } catch (err) {
      failures.push({ id, error: String(err?.message ?? err) });
    }
    finished++;
    if (finished % 25 === 0 || finished === todo.length) console.log(`  ${finished}/${todo.length}`);
  }
  await page.close();
}

await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
await browser.close();
server?.close();

for (const f of failures) console.error(`FAIL ${f.id}: ${f.error}`);
console.log(`captured ${todo.length - failures.length}/${todo.length}${failures.length ? `, ${failures.length} failed` : ""}`);
if (glNotes) console.log(`(ignored ${glNotes} Chromium GL performance notes from reading the canvas back)`);
process.exitCode = failures.length ? 1 : 0;
