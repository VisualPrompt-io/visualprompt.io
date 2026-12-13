// Drives the frontpage's interactive sections (plans switch, lens and frame keys, style keys) and the
// keyboard: tabs through the page, lists every stop with its focus outline, and screenshots the
// sections after a few presses. Usage: node tools/site/interact.mjs [--base http://localhost:8652]
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const i = process.argv.indexOf("--base");
const base = i > -1 ? process.argv[i + 1] : "http://localhost:8652";
const out = "tools/out/site/interact";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
// SwiftShader's "GPU stall due to ReadPixels" comes from the screenshots reading the canvas: harness, not page.
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && !/GPU stall due to ReadPixels/.test(m.text()) && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(base + "/", { waitUntil: "networkidle" });

// Keyboard: every tab stop, in order, with its outline.
const stops = [];
for (let n = 0; n < 80; n++) {
  await page.keyboard.press("Tab");
  const info = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return { tag: el.tagName.toLowerCase(), label, outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`, w: Math.round(r.width), h: Math.round(r.height) };
  });
  if (!info) break;
  const key = `${info.tag}|${info.label}`;
  if (stops.length && stops[0].key === key) break;
  stops.push({ key, ...info });
}
for (const s of stops) {
  const small = s.w < 44 || s.h < 44 ? "  <44px" : "";
  const noRing = s.outline.startsWith("none") ? "  NO FOCUS RING" : "";
  console.log(`${s.tag.padEnd(6)} ${s.label.padEnd(42)} ${s.w}x${s.h} ${s.outline}${small}${noRing}`);
}

// Presses.
await page.click('.billing-key[data-billing="yearly"]');
await page.locator("#pricing").screenshot({ path: `${out}/pricing-yearly.png` });
await page.click('.lens-tile[data-mm="85"]');
await page.click('.frame-tile[data-frame="9:16"]');
await page.waitForLoadState("networkidle");
await page.locator("#camera").screenshot({ path: `${out}/camera-85-9x16.png` });
await page.click('.lens-tile[data-mm="16"]');
await page.click('.frame-tile[data-frame="4:3"]');
await page.waitForLoadState("networkidle");
await page.locator("#camera").screenshot({ path: `${out}/camera-16-4x3.png` });
await page.click('.style-key[data-style="pixel"]');
await page.waitForLoadState("networkidle");
await page.locator("#styles").screenshot({ path: `${out}/styles-pixel.png` });
const state = await page.evaluate(() => ({
  billing: document.querySelector(".pricing").dataset.billing,
  readout: document.getElementById("vf-readout").textContent,
  lens: document.getElementById("lens-readout").textContent,
  sprite: document.querySelector(".sprite.is-current").dataset.style,
}));
console.log(state);
// A focused key, to see the ring.
await page.focus('.lens-tile[data-mm="35"]');
await page.keyboard.press("Shift+Tab");
await page.keyboard.press("Tab");
await page.locator(".cam-controls").screenshot({ path: `${out}/focus-lens.png` });
console.log(errors.length ? errors : "no console errors");
await browser.close();
