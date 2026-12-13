// Renders the stage's stills for the page, from the same scene code as the live stage:
//   site/img/stage-default-{768,1536}.{webp,avif}        the default arrangement as the page shows it
//                                                       (grid on, nothing selected, no tags): the
//                                                       no-JS / no-WebGL picture under the canvas
//   site/img/stage-frame-default-{768,1536}.{webp,avif}  the same frame as SHOOT sends it (the
//                                                       capture: no grid), for "What SHOOT sends"
// Needs cwebp and ffmpeg (libsvtav1). Usage: node tools/stage/stills.mjs
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tmp = path.join(root, "tools/out/stage/stills");
const img = path.join(root, "site/img");
mkdirSync(tmp, { recursive: true });

// The live page draws its grid lines in device pixels for a frame about 500 CSS px wide; the page
// stills are drawn as that frame at 1.5× and 3× so their lines match the canvas that replaces them.
const entry = `
import { DEFAULT_ARRANGEMENT, OBJECTS, propToWorld } from "./src/stage/config.js";
import { createStageScene } from "./src/stage/scene.js";
window.still = (cssW, cssH, ratio, chrome) => {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const s = createStageScene(canvas, { preserveDrawingBuffer: true });
  s.resize(cssW, cssH, ratio);
  for (const n of OBJECTS) {
    const [x, , z] = propToWorld(n, DEFAULT_ARRANGEMENT[n]);
    s.setPropPosition(n, x, z);
  }
  s.setSelected(null);
  s.setCells(0, null);
  s.setChrome(chrome);
  s.render();
  const url = canvas.toDataURL("image/png");
  s.dispose();
  canvas.remove();
  return url;
};
window.ready = true;`;

const js = (await build({ stdin: { contents: entry, resolveDir: root }, bundle: true, format: "esm", write: false, logLevel: "warning" })).outputFiles[0].text;
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
await page.route("http://stage.test/**", (r) =>
  r.request().url().endsWith(".js")
    ? r.fulfill({ body: js, contentType: "text/javascript" })
    : r.fulfill({ body: '<!doctype html><body style="margin:0"><script type="module" src="/s.js"></script>', contentType: "text/html" })
);
await page.goto("http://stage.test/");
await page.waitForFunction(() => window.ready);

const jobs = [
  ["stage-default-1536", 512, 288, 3, true],
  ["stage-default-768", 512, 288, 1.5, true],
  ["stage-frame-default-1536", 1536, 864, 1, false],
  ["stage-frame-default-768", 768, 432, 1, false],
];
for (const [name, w, h, ratio, chrome] of jobs) {
  const url = await page.evaluate(([w, h, r, c]) => window.still(w, h, r, c), [w, h, ratio, chrome]);
  const png = path.join(tmp, `${name}.png`);
  writeFileSync(png, Buffer.from(url.split(",")[1], "base64"));
  const webp = path.join(img, `${name}.webp`);
  const avif = path.join(img, `${name}.avif`);
  execFileSync("cwebp", ["-quiet", "-q", "88", "-sharp_yuv", "-m", "6", png, "-o", webp]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", png, "-c:v", "libsvtav1", "-svtav1-params", "log-level=0", "-crf", "24", "-preset", "4", "-pix_fmt", "yuv420p", "-frames:v", "1", avif]);
  console.log(`${name}: webp ${(statSync(webp).size / 1024).toFixed(1)} KB, avif ${(statSync(avif).size / 1024).toFixed(1)} KB`);
}
await browser.close();
