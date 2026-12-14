// Checks the hero stage on the served page, at four sizes, in every state: idle, dragging, after a
// drop, keyboard focus and moves, SHOOT without takes (an empty manifest) and with takes (a fake
// full manifest and a placeholder picture), both served by route interception so the checks don't
// depend on which takes site/ holds, without JavaScript, without WebGL, under reduced motion, and touch scrolling on phones.
// Records console problems, failed and third-party requests, layout shift and axe-core results.
// Usage: serve site/ (python3 -m http.server 8651 --directory site), then
//   node tools/stage/check-stage.mjs [--base http://localhost:8651] [--sizes 1440,390]
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { arrangementIds } from "../../src/stage/config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = arg("--base", "http://localhost:8651");
const only = arg("--sizes", "");
const out = path.join(root, "tools/out/stage/page");
mkdirSync(out, { recursive: true });

const SIZES = [
  [1440, 900],
  [1024, 768],
  [390, 844],
  [320, 640],
].filter(([w]) => !only || only.split(",").includes(String(w)));

// SwiftShader prints this when a screenshot reads the WebGL canvas back; it is the harness, not the page.
const HARNESS_NOISE = /GPU stall due to ReadPixels/;
const host = new URL(base).host;
const browser = await launchBrowser();
const report = [];
let problems = 0;

function note(entry) {
  report.push(entry);
  const bad = entry.problems?.length;
  if (bad) problems += bad;
  console.log(`${bad ? "FAIL" : "ok  "} ${entry.name}${bad ? `\n       ${entry.problems.join("\n       ")}` : ""}${entry.info ? `\n       ${entry.info.join("\n       ")}` : ""}`);
}

async function placeholderTake() {
  const page = await browser.newPage();
  const url = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1280;
    c.height = 720;
    const g = c.getContext("2d");
    g.fillStyle = "#3d4a40";
    g.fillRect(0, 0, 1280, 720);
    g.fillStyle = "#f2efea";
    g.font = "600 56px sans-serif";
    g.textAlign = "center";
    g.fillText("Test placeholder take", 640, 350);
    g.font = "32px sans-serif";
    g.fillText("(served by check-stage.mjs, not a real picture)", 640, 410);
    return c.toDataURL("image/png");
  });
  await page.close();
  return Buffer.from(url.split(",")[1], "base64");
}
const placeholder = await placeholderTake();
const fakeManifest = {
  version: 1,
  shot: "A cosy living room at dusk. The lamp is on.",
  style: "photoreal",
  lens: "35 mm",
  frame: "16:9",
  generatedAt: null,
  takes: Object.fromEntries([...arrangementIds()].map((id) => [id, { src: `/takes/${id}.webp`, width: 1280, height: 720 }])),
};

async function open([w, h], { takes = false, js = true, noWebgl = false, reduced = false, touch = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: 1,
    javaScriptEnabled: js,
    reducedMotion: reduced ? "reduce" : "no-preference",
    hasTouch: touch,
    isMobile: touch,
  });
  const log = { console: [], failed: [], thirdParty: [] };
  if (takes) {
    await ctx.route("**/takes/manifest.json", (r) => r.fulfill({ json: fakeManifest }));
    await ctx.route("**/takes/*.webp", (r) => r.fulfill({ body: placeholder, contentType: "image/png" }));
  } else {
    await ctx.route("**/takes/manifest.json", (r) => r.fulfill({ json: { version: 1, takes: {} } }));
  }
  if (noWebgl) {
    await ctx.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        return /webgl/i.test(type) ? null : get.call(this, type, ...rest);
      };
    });
  }
  // Layout shifts from the first paint on (CLS without recent input).
  await ctx.addInitScript(() => {
    window.__cls = 0;
    window.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          window.__cls += e.value;
          window.__shifts.push({ value: e.value, sources: (e.sources || []).map((s) => s.node?.className || s.node?.nodeName || "?") });
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  const page = await ctx.newPage();
  page.on("console", (m) => {
    if ((m.type() === "error" || m.type() === "warning") && !HARNESS_NOISE.test(m.text())) log.console.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => log.console.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => log.failed.push(`${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => {
    if (r.status() >= 400) log.failed.push(`${r.status()} ${r.url()}`);
  });
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith("http") && u.host !== host) log.thirdParty.push(r.url());
  });
  await page.goto(base + "/", { waitUntil: "load" });
  if (js && !noWebgl) await page.waitForSelector(".stage-view.is-live", { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  return { ctx, page, log };
}

const logProblems = (log) => [
  ...log.console,
  ...log.failed.map((f) => `failed request: ${f}`),
  ...log.thirdParty.map((f) => `third-party request: ${f}`),
];

async function axe(page, label) {
  await page.addScriptTag({ content: axeSource });
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ["violations"] });
    return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`);
  });
  return res.map((v) => `axe ${label}: ${v}`);
}

const shot = async (page, name, full = false) => {
  const file = path.join(out, `${name}.png`);
  if (full) {
    const box = await page.locator("[data-stage]").boundingBox();
    const y = Math.max(0, box.y + (await page.evaluate(() => scrollY)) - 24);
    await page.screenshot({ path: file, fullPage: true, clip: { x: 0, y, width: page.viewportSize().width, height: box.height + 48 } });
  } else {
    await page.screenshot({ path: file });
  }
  return path.relative(root, file);
};

const center = (b) => [b.x + b.width / 2, b.y + b.height / 2];
const liveText = (page) => page.evaluate(() => document.querySelector("[data-stage-live]").textContent.trim());
const arrangement = (page) =>
  page.evaluate(() =>
    Object.fromEntries([...document.querySelectorAll(".stage-tag")].map((t) => [t.dataset.object, t.getAttribute("aria-label")]))
  );

for (const size of SIZES) {
  const tag = `${size[0]}x${size[1]}`;

  // ---- idle, drag, drop, keyboard, SHOOT without takes ----
  {
    const { ctx, page, log } = await open(size);
    const info = [];
    const p = [];
    info.push(`idle: ${await shot(page, `${tag}-1-idle`)}`);
    const cls = await page.evaluate(() => ({ cls: window.__cls, shifts: window.__shifts }));
    info.push(`layout shift after load: ${cls.cls.toFixed(4)}`);
    if (cls.cls > 0.001) p.push(`layout shift ${cls.cls.toFixed(4)}: ${JSON.stringify(cls.shifts)}`);
    // Every tag inside the frame, none overlapping.
    const tags = await page.evaluate(() => {
      const v = document.querySelector(".stage-view").getBoundingClientRect();
      return [...document.querySelectorAll(".stage-tag")].map((t) => {
        const r = t.getBoundingClientRect();
        return { name: t.dataset.object, inside: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom, r: [r.left, r.top, r.right, r.bottom] };
      });
    });
    for (const t of tags) if (!t.inside) p.push(`tag ${t.name} leaves the frame`);
    for (let i = 0; i < tags.length; i++)
      for (let j = i + 1; j < tags.length; j++) {
        const [a, b] = [tags[i].r, tags[j].r];
        if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) p.push(`tags ${tags[i].name} and ${tags[j].name} overlap`);
      }

    // Drag the cat onto the sofa: hold mid-way for a screenshot, then drop (they swap).
    const cat = center(await page.locator('.stage-hit[data-object="cat"]').boundingBox());
    const sofa = center(await page.locator('.stage-hit[data-object="sofa"]').boundingBox());
    await page.mouse.move(...cat);
    await page.mouse.down();
    const steps = 12;
    for (let i = 1; i <= steps; i++) await page.mouse.move(cat[0] + ((sofa[0] - cat[0]) * i) / steps, cat[1] + ((sofa[1] - cat[1]) * i) / steps);
    await page.waitForTimeout(250);
    info.push(`dragging: ${await shot(page, `${tag}-2-dragging`)}`);
    await page.mouse.up();
    await page.waitForTimeout(400);
    info.push(`after drop: ${await shot(page, `${tag}-3-dropped`)}`);
    const afterDrop = await arrangement(page);
    if (!/^Cat, in the middle/.test(afterDrop.cat) || !/^Sofa, front right/.test(afterDrop.sofa)) p.push(`drop: expected a swap, got ${JSON.stringify(afterDrop)}`);
    const said = await liveText(page);
    if (said !== "Cat, in the middle. Sofa is now at the front right.") p.push(`drop announced "${said}"`);

    // Click on the empty stage clears the selection.
    const view = await page.locator(".stage-view").boundingBox();
    await page.mouse.click(view.x + 8, view.y + view.height - 8);
    await page.waitForTimeout(100);
    if (await page.locator(".stage-tag.is-selected").count()) p.push("selection stays after clicking the empty stage");

    // Keyboard: Tab to the first tag, move it, Tab on to SHOOT and press it.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Tab");
    let reached = false;
    for (let i = 0; i < 30 && !reached; i++) {
      reached = await page.evaluate(() => document.activeElement?.classList.contains("stage-tag"));
      if (!reached) await page.keyboard.press("Tab");
    }
    if (!reached) p.push("Tab never reaches a stage tag");
    const focused = await page.evaluate(() => document.activeElement.dataset.object);
    await page.waitForTimeout(150);
    info.push(`keyboard focus on ${focused}: ${await shot(page, `${tag}-4-focus`)}`);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(300);
    info.push(`after ArrowRight: "${await liveText(page)}"`);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(300);
    const edge = await liveText(page);
    if (!/already on the right/.test(edge)) p.push(`edge announcement "${edge}"`);
    info.push(`keyboard move: ${await shot(page, `${tag}-5-keyboard-move`)}`);
    // Escape cancels a drag.
    const catNow = center(await page.locator('.stage-hit[data-object="cat"]').boundingBox());
    const before = await arrangement(page);
    await page.mouse.move(...catNow);
    await page.mouse.down();
    await page.mouse.move(catNow[0] - 60, catNow[1] + 20, { steps: 5 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(300);
    if (JSON.stringify(before) !== JSON.stringify(await arrangement(page))) p.push("Escape did not cancel the drag");

    // SHOOT by keyboard, no takes: What SHOOT sends, heading focused.
    await page.locator("[data-shoot]").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    const active = await page.evaluate(() => document.activeElement?.className);
    if (!/stage-take-title/.test(active)) p.push(`after keyboard SHOOT focus is on "${active}"`);
    const sends = await page.evaluate(() => document.querySelector("[data-notes]").innerText);
    if (!/Where things stand/.test(sends) || !/doesn’t call the AI/.test(sends)) p.push("What SHOOT sends is missing");
    const sub = await page.locator("[data-shoot-sub]").textContent();
    if (sub !== "Take 2") p.push(`sub-line after one press: "${sub}"`);
    info.push(`after SHOOT, no takes: ${await shot(page, `${tag}-6-shoot-sends`, true)}`);
    info.push(`viewport: ${await shot(page, `${tag}-6-shoot-sends-viewport`)}`);
    p.push(...(await axe(page, "after SHOOT (no takes)")));
    p.push(...logProblems(log));
    note({ name: `${tag} stage, no takes`, problems: p, info });
    await ctx.close();
  }

  // ---- SHOOT with takes (fake manifest, placeholder picture) ----
  {
    const { ctx, page, log } = await open(size, { takes: true });
    const info = [];
    const p = [];
    const noteShown = await page.locator("[data-take-note]").isVisible();
    if (!noteShown) p.push("the 'shot in advance' note is not shown with a full manifest");
    info.push(`idle with takes: ${await shot(page, `${tag}-7-takes-idle`)}`);
    // Press during the roll for a screenshot of the rolling key and the flash.
    await page.locator("[data-shoot]").click();
    await page.waitForTimeout(250);
    info.push(`rolling: ${await shot(page, `${tag}-8-rolling`)}`);
    await page.waitForTimeout(700);
    const title = await page.locator(".stage-take-title").textContent();
    if (title !== "Take 1 · Photoreal") p.push(`take title "${title}"`);
    // Two more takes from other arrangements, then bring the first back.
    for (const key of ["ArrowUp", "ArrowLeft"]) {
      await page.locator('.stage-tag[data-object="sofa"]').focus();
      await page.keyboard.press(key);
      await page.locator("[data-shoot]").click();
      await page.waitForTimeout(1000);
    }
    const thumbs = await page.locator(".stage-thumb").count();
    if (thumbs !== 3) p.push(`${thumbs} thumbnails after three takes`);
    info.push(`after three takes: ${await shot(page, `${tag}-9-takes`, true)}`);
    await page.locator(".stage-thumb").first().click();
    await page.waitForTimeout(200);
    const back = await page.locator(".stage-take-title").textContent();
    if (back !== "Take 1 · Photoreal") p.push(`thumbnail brought back "${back}"`);
    p.push(...(await axe(page, "after SHOOT (takes)")));
    p.push(...logProblems(log));
    note({ name: `${tag} SHOOT with takes`, problems: p, info });
    await ctx.close();
  }

  // ---- no JavaScript ----
  {
    const { ctx, page, log } = await open(size, { js: false });
    const p = [];
    const info = [`no JS: ${await shot(page, `${tag}-10-nojs`, true)}`];
    if (await page.locator("[data-shoot]").isVisible()) p.push("SHOOT visible without JavaScript");
    if (!(await page.locator(".stage-still").isVisible())) p.push("still not visible without JavaScript");
    p.push(...logProblems(log));
    note({ name: `${tag} no JavaScript`, problems: p, info });
    await ctx.close();
  }
}

// ---- no WebGL (1440 and 390) ----
for (const size of SIZES.filter(([w]) => w === 1440 || w === 390)) {
  const tag = `${size[0]}x${size[1]}`;
  for (const takes of [false, true]) {
    const { ctx, page, log } = await open(size, { noWebgl: true, takes });
    const p = [];
    const info = [];
    if (!(await page.locator(".stage-nogl").isVisible())) p.push("no-WebGL line missing");
    if (!(await page.locator(".stage-still").isVisible())) p.push("still hidden without WebGL");
    await page.locator("[data-shoot]").click();
    await page.waitForTimeout(1200);
    const title = await page.locator(".stage-take-title").textContent();
    const want = takes ? "Take 1 · Photoreal" : "What SHOOT sends";
    if (title !== want) p.push(`no WebGL, SHOOT shows "${title}"`);
    info.push(`no WebGL${takes ? ", takes" : ""}: ${await shot(page, `${tag}-11-nowebgl${takes ? "-takes" : ""}`, true)}`);
    p.push(...(await axe(page, "no WebGL")));
    p.push(...logProblems(log));
    note({ name: `${tag} no WebGL${takes ? " with takes" : ""}`, problems: p, info });
    await ctx.close();
  }
}

// ---- reduced motion: no flash, no roll ----
{
  const { ctx, page, log } = await open([1440, 900], { takes: true, reduced: true });
  const p = [];
  await page.evaluate(() => {
    window.__seen = { flash: false, roll: false };
    new MutationObserver(() => {
      if (document.querySelector(".stage-flash.is-on")) window.__seen.flash = true;
      if (document.querySelector(".stage-shoot.is-rolling")) window.__seen.roll = true;
    }).observe(document.querySelector("[data-stage]"), { attributes: true, subtree: true, attributeFilter: ["class"] });
  });
  await page.locator("[data-shoot]").click();
  await page.waitForTimeout(400);
  const seen = await page.evaluate(() => window.__seen);
  if (seen.flash || seen.roll) p.push(`reduced motion still shows ${JSON.stringify(seen)}`);
  const title = await page.locator(".stage-take-title").textContent().catch(() => null);
  if (title !== "Take 1 · Photoreal") p.push(`reduced motion: take not shown at once ("${title}")`);
  p.push(...logProblems(log));
  note({ name: "reduced motion", problems: p });
  await ctx.close();
}

// ---- render on demand, paused off screen, pixel ratio capped at 2 ----
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
  await ctx.addInitScript(() => {
    window.__raf = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      window.__raf++;
      return raf(cb);
    };
  });
  const page = await ctx.newPage();
  const log = { console: [], failed: [], thirdParty: [] };
  page.on("console", (m) => {
    if ((m.type() === "error" || m.type() === "warning") && !HARNESS_NOISE.test(m.text())) log.console.push(`${m.type()}: ${m.text()}`);
  });
  await page.goto(base + "/");
  await page.waitForSelector(".stage-view.is-live");
  await page.waitForTimeout(800);
  const p = [];
  const sizes = await page.evaluate(() => {
    const c = document.querySelector(".stage-canvas");
    return { device: c.width, css: c.getBoundingClientRect().width };
  });
  const ratio = sizes.device / sizes.css;
  if (Math.abs(ratio - 2) > 0.02) p.push(`canvas pixel ratio ${ratio.toFixed(2)} at devicePixelRatio 3 (want 2)`);
  const idle0 = await page.evaluate(() => window.__raf);
  await page.waitForTimeout(1500);
  const idle1 = await page.evaluate(() => window.__raf);
  if (idle1 !== idle0) p.push(`${idle1 - idle0} animation frames requested while idle`);
  // Off screen: a change (a resize) must not draw until the stage is back in view.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(300);
  const off0 = await page.evaluate(() => window.__raf);
  await page.setViewportSize({ width: 380, height: 844 });
  await page.waitForTimeout(600);
  const off1 = await page.evaluate(() => window.__raf);
  if (off1 !== off0) p.push(`${off1 - off0} frames drawn while off screen`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  const on = await page.evaluate(() => window.__raf);
  if (on === off1) p.push("did not redraw when back on screen");
  p.push(...logProblems(log));
  note({ name: "render on demand / off-screen pause / pixel ratio cap", problems: p, info: [`canvas ${sizes.device} px for ${sizes.css} CSS px at devicePixelRatio 3; idle frames ${idle1 - idle0}; off-screen frames ${off1 - off0}; frames on return ${on - off1}`] });
  await ctx.close();
}

// ---- touch on a phone: a swipe on the empty stage scrolls, a drag on the cat moves it ----
{
  const { ctx, page, log } = await open([390, 844], { touch: true });
  const p = [];
  const cdp = await ctx.newCDPSession(page);
  const swipe = async (from, to) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from[0] + ((to[0] - from[0]) * i) / 10, y: from[1] + ((to[1] - from[1]) * i) / 10 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
  };
  const view = await page.locator(".stage-view").boundingBox();
  const y0 = await page.evaluate(() => scrollY);
  await swipe([view.x + 20, view.y + view.height - 20], [view.x + 20, view.y + view.height - 140]);
  const y1 = await page.evaluate(() => scrollY);
  if (y1 <= y0) p.push(`swiping the empty stage did not scroll (scrollY ${y0} → ${y1})`);
  const before = await arrangement(page);
  const cat = center(await page.locator('.stage-hit[data-object="cat"]').boundingBox());
  const sofa = center(await page.locator('.stage-hit[data-object="sofa"]').boundingBox());
  const y2 = await page.evaluate(() => scrollY);
  await swipe(cat, sofa);
  const y3 = await page.evaluate(() => scrollY);
  const after = await arrangement(page);
  if (JSON.stringify(before) === JSON.stringify(after)) p.push("touch drag on the cat did not move it");
  if (y3 !== y2) p.push(`touch drag on the cat scrolled the page (${y2} → ${y3})`);
  p.push(...logProblems(log));
  note({ name: "touch (390 × 844)", problems: p, info: [`swipe scrolled ${y1 - y0}px; cat drag: ${after.cat}`] });
  await ctx.close();
}

await browser.close();
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(problems ? `\n${problems} problem(s)` : "\nall stage checks passed");
process.exitCode = problems ? 1 : 0;
