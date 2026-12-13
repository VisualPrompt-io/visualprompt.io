// Renders the site's raster assets from HTML/SVG with Playwright: og.png (from tools/site/og.html)
// and the icons (favicon.svg's recording light on graphite): favicon.ico (16, 32, 48),
// apple-touch-icon.png (180), icon-192.png and icon-512.png (maskable: the dot sits well inside
// the safe zone). Usage: serve site/ (python3 -m http.server 8652 --directory site), then
// node tools/site/render-assets.mjs [--base http://localhost:8652]
import { chromium } from "playwright";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const i = process.argv.indexOf("--base");
const base = i > -1 ? process.argv[i + 1] : "http://localhost:8652";
const out = (f) => new URL(`../../site/${f}`, import.meta.url);

// The icon at a given size. Small sizes get a rounded tile and a stronger ring (14 % vanishes at
// 16 px); large ones are full-bleed squares the platform masks itself.
function iconSvg(size) {
  const c = size / 2;
  if (size <= 16) return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#121110"/><circle cx="8" cy="8" r="5.6" fill="#ff5f1f" fill-opacity="0.3"/><circle cx="8" cy="8" r="4.2" fill="#ff5f1f"/></svg>`;
  if (size <= 32) return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#121110"/><circle cx="16" cy="16" r="10.5" fill="#ff5f1f" fill-opacity="0.22"/><circle cx="16" cy="16" r="8" fill="#ff5f1f"/></svg>`;
  if (size <= 48) return `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="9" fill="#121110"/><circle cx="24" cy="24" r="15.5" fill="#ff5f1f" fill-opacity="0.18"/><circle cx="24" cy="24" r="11.5" fill="#ff5f1f"/></svg>`;
  // 180 / 192 / 512: dot 33/180 of the edge, ring 44/180.
  const dot = (size * 33) / 180;
  const ring = (size * 44) / 180;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#121110"/><circle cx="${c}" cy="${c}" r="${ring.toFixed(2)}" fill="#ff5f1f" fill-opacity="0.14"/><circle cx="${c}" cy="${c}" r="${dot.toFixed(2)}" fill="#ff5f1f"/></svg>`;
}

// favicon.svg: the 32 px drawing, scalable.
writeFileSync(out("favicon.svg"), iconSvg(32).replace(' width="32" height="32"', "") + "\n");

const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
const page = await browser.newPage({ deviceScaleFactor: 1 });

async function png(svg, size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

writeFileSync(out("apple-touch-icon.png"), await png(iconSvg(180), 180));
writeFileSync(out("icon-192.png"), await png(iconSvg(192), 192));
writeFileSync(out("icon-512.png"), await png(iconSvg(512), 512));

// favicon.ico: PNG entries in an ICO container (supported by every current browser).
const entries = [];
for (const s of [16, 32, 48]) entries.push({ size: s, data: await png(iconSvg(s), s) });
const header = Buffer.alloc(6 + 16 * entries.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(entries.length, 4);
let offset = header.length;
entries.forEach((e, n) => {
  const o = 6 + 16 * n;
  header.writeUInt8(e.size, o);
  header.writeUInt8(e.size, o + 1);
  header.writeUInt8(0, o + 2);
  header.writeUInt8(0, o + 3);
  header.writeUInt16LE(1, o + 4);
  header.writeUInt16LE(32, o + 6);
  header.writeUInt32LE(e.data.length, o + 8);
  header.writeUInt32LE(offset, o + 12);
  offset += e.data.length;
});
writeFileSync(out("favicon.ico"), Buffer.concat([header, ...entries.map((e) => e.data)]));

// og.png from the template, on the local server so the site's fonts and images load.
await page.setViewportSize({ width: 1200, height: 630 });
await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
await page.setContent(readFileSync(new URL("./og.html", import.meta.url), "utf8"), { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
writeFileSync(out("og.png"), await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));
// Quantize to a 256-colour palette (about 60 % smaller, no visible change at card size) when
// ffmpeg is available; otherwise keep the full-colour PNG.
try {
  const og = fileURLToPath(out("og.png"));
  const tmp = og.replace(/\.png$/, ".tmp.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", og, "-vf", "split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a", tmp]);
  renameSync(tmp, og);
} catch {
  console.warn("ffmpeg not found: og.png left unquantized");
}

await browser.close();
console.log("og.png, favicon.svg, favicon.ico, apple-touch-icon.png, icon-192.png, icon-512.png written to site/");
