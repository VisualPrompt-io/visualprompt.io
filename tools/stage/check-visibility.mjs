// For all arrangements: each prop's unoccluded share (object-ID pass) and whether props and tags
// stay inside the frame. Prints the minimum share and the worst arrangements.
// Usage: node tools/stage/check-visibility.mjs [--min 0.6] [--cam '{"position":{...},"pivot":{...}}']
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { CAMERA } from "../../src/stage/config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const MIN_SHARE = Number(arg("--min", "0.6"));
const cams = arg("--cam", null) ? JSON.parse(arg("--cam")) : CAMERA;

const bundle = await build({
  entryPoints: [path.join(root, "tools/stage/visibility-entry.js")],
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "warning",
});
const js = bundle.outputFiles[0].text;

const browser = await launchBrowser();
const page = await browser.newPage();
await page.route("http://stage.test/**", (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/v.js") return route.fulfill({ body: js, contentType: "text/javascript" });
  return route.fulfill({ body: '<!doctype html><body style="margin:0"><script type="module" src="/v.js"></script>', contentType: "text/html" });
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto("http://stage.test/");
await page.waitForFunction(() => window.ready === true, null, { timeout: 20000 });

let failed = false;
for (const cam of Array.isArray(cams) ? cams : [cams]) {
  const rows = await page.evaluate((c) => window.evaluate(c), cam);
  const worst = {};
  let minShare = Infinity;
  let minId = "";
  let below = 0;
  let outOfFrame = [];
  for (const r of rows) {
    for (const [name, s] of Object.entries(r.share)) {
      if (!worst[name] || s < worst[name].s) worst[name] = { s, id: r.id };
      if (s < minShare) [minShare, minId] = [s, r.id];
    }
    if (Object.values(r.share).some((s) => s < MIN_SHARE)) below++;
    for (const [name, f] of Object.entries(r.frame)) {
      const [x0, y0, x1, y1] = f.box;
      if (x0 < 0.02 || x1 > 0.98 || y0 < 0.02 || y1 > 0.97) outOfFrame.push(`${r.id}:${name}`);
    }
  }
  const tops = rows.flatMap((r) => Object.values(r.frame).map((f) => f.tagY));
  const bottoms = rows.flatMap((r) => Object.values(r.frame).map((f) => f.box[3]));
  const lefts = rows.flatMap((r) => Object.values(r.frame).map((f) => f.box[0]));
  const rights = rows.flatMap((r) => Object.values(r.frame).map((f) => f.box[2]));
  const el = (Math.atan2(cam.position.y - cam.pivot.y, Math.hypot(cam.position.x - cam.pivot.x, cam.position.z - cam.pivot.z)) * 180) / Math.PI;
  console.log(
    `cam pos ${JSON.stringify(cam.position)} pivot ${JSON.stringify(cam.pivot)} elevation ${el.toFixed(1)}°\n` +
      `  min share ${minShare.toFixed(3)} (${minId}); per prop: ${Object.entries(worst).map(([n, w]) => `${n} ${w.s.toFixed(3)} @${w.id}`).join(", ")}\n` +
      `  arrangements with a prop under ${MIN_SHARE}: ${below} of ${rows.length}\n` +
      `  frame extents: tag top ${Math.min(...tops).toFixed(3)}, bottom ${Math.max(...bottoms).toFixed(3)}, left ${Math.min(...lefts).toFixed(3)}, right ${Math.max(...rights).toFixed(3)}; out of frame: ${outOfFrame.length}${outOfFrame.length ? " e.g. " + outOfFrame.slice(0, 4).join(" ") : ""}`
  );
  if (minShare < MIN_SHARE || outOfFrame.length) failed = true;
}
if (errors.length) console.log("page errors:", errors);
await browser.close();
if (failed) process.exitCode = 1;
