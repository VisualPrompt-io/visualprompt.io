// Renders the stills for the "Change the lens" viewfinder: the hero stage (src/stage, default
// arrangement, same camera position) seen through each of the app's five lenses, 16:9, the way the
// editor viewport shows it (grid lines on, nothing selected). Frames are not rendered separately:
// the app keeps the vertical field of view when the frame changes, so the page crops each still's
// sides. Writes site/img/vf-<mm>-1280.webp and -640.webp. Re-run after the stage's look changes.
// Usage: serve site/ (python3 -m http.server 8652 --directory site), then
// node tools/site/render-viewfinder.mjs [--base http://localhost:8652]
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { launchBrowser } from "../stage/browser.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const i = process.argv.indexOf("--base");
const base = i > -1 ? process.argv[i + 1] : "http://localhost:8652";
const tmp = path.join(root, "tools/out/site/viewfinder");
mkdirSync(tmp, { recursive: true });

const LENSES = [16, 21, 35, 50, 85];
const W = 1280;
const H = 720;

const entry = `
import { createStageScene } from "./scene.js";
import { DEFAULT_ARRANGEMENT, OBJECTS, cellToWorld, mmToFov } from "./config.js";
window.renderLens = (mm, w, h) => {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const stage = createStageScene(canvas, { preserveDrawingBuffer: true });
  stage.resize(w, h, 1);
  stage.setChrome(true);
  stage.setSelected(null);
  if (stage.setCells) stage.setCells(0, null);
  for (const name of OBJECTS) {
    const [x, , z] = cellToWorld(DEFAULT_ARRANGEMENT[name]);
    stage.setPropPosition(name, x, z);
  }
  stage.camera.fov = mmToFov(mm);
  stage.camera.updateProjectionMatrix();
  stage.render();
  const url = canvas.toDataURL("image/png");
  stage.renderer.dispose();
  canvas.remove();
  return url;
};
`;
const bundle = await build({
  stdin: { contents: entry, resolveDir: path.join(root, "src/stage"), loader: "js" },
  bundle: true,
  format: "esm",
  write: false,
  logLevel: "warning",
});
const js = bundle.outputFiles[0].text;

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => console.error("pageerror:", e.message));
await page.route(`${base}/__viewfinder.html`, (r) =>
  r.fulfill({ contentType: "text/html", body: '<!doctype html><body style="margin:0"><script type="module" src="/__viewfinder.js"></script></body>' })
);
await page.route(`${base}/__viewfinder.js`, (r) => r.fulfill({ contentType: "text/javascript", body: js }));
await page.goto(`${base}/__viewfinder.html`);
await page.waitForFunction(() => typeof window.renderLens === "function");

for (const mm of LENSES) {
  const url = await page.evaluate(([m, w, h]) => window.renderLens(m, w, h), [mm, W, H]);
  const png = path.join(tmp, `vf-${mm}.png`);
  writeFileSync(png, Buffer.from(url.split(",")[1], "base64"));
  const small = path.join(tmp, `vf-${mm}-640.png`);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", png, "-vf", "scale=640:360:flags=lanczos", small]);
  for (const [src, w] of [[png, 1280], [small, 640]]) {
    execFileSync("cwebp", ["-quiet", "-q", "82", "-m", "6", "-sharp_yuv", src, "-o", path.join(root, `site/img/vf-${mm}-${w}.webp`)]);
  }
  console.log(`site/img/vf-${mm}-1280.webp, vf-${mm}-640.webp`);
}
await browser.close();
