// Page checks for the static site: screenshots at four sizes (with and without JavaScript),
// console errors and warnings, failed and third-party requests, layout shift and axe-core.
// Usage: node tools/site/check.mjs [--base http://localhost:8652] [--out tools/out/site] [/ /404.html ...]
// Pages are paths on the base URL; "/404-deep" serves 404.html at a nested missing path, the way
// GitHub Pages does. Serve site/ first, e.g. python3 -m http.server 8652 --directory site.
import { chromium } from "playwright";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const base = opt("--base", "http://localhost:8652");
const outDir = opt("--out", "tools/out/site");
const only = opt("--sizes", "");
const pages = args.length ? args : ["/", "/404.html", "/404-deep"];
const SIZES = [
  [1440, 900],
  [1024, 768],
  [390, 844],
  [320, 640],
].filter(([w]) => !only || only.split(",").includes(String(w)));

mkdirSync(outDir, { recursive: true });
const host = new URL(base).host;
// Headless Chromium draws WebGL in software (SwiftShader), which warns "GPU stall due to
// ReadPixels" when a screenshot reads the stage's canvas back. That is the harness, not the page:
// counted and printed apart, never a failure.
const HARNESS_NOISE = /GL Driver Message .*GPU stall due to ReadPixels/;
// Playwright's own Chromium if it is installed, else the local Google Chrome.
const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
const report = [];
let problems = 0;

const slug = (p) => (p === "/" ? "index" : p.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/-html$/, ""));

for (const page of pages) {
  for (const js of [true, false]) {
    for (const [w, h] of SIZES) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, javaScriptEnabled: js, deviceScaleFactor: 1 });
      const tab = await ctx.newPage();
      const log = { page, js, size: `${w}x${h}`, console: [], harness: 0, failed: [], thirdParty: [], cls: null, axe: [] };
      tab.on("console", (m) => {
        if (m.type() !== "error" && m.type() !== "warning") return;
        if (HARNESS_NOISE.test(m.text())) log.harness++;
        else log.console.push(`${m.type()}: ${m.text()}`);
      });
      tab.on("pageerror", (e) => log.console.push(`pageerror: ${e.message}`));
      tab.on("requestfailed", (r) => log.failed.push(`${r.url()} ${r.failure()?.errorText}`));
      tab.on("response", (r) => {
        if (r.status() >= 400 && !(page.startsWith("/404") && r.url() === base + (page === "/404-deep" ? "/deep/missing/page/" : page)))
          log.failed.push(`${r.status()} ${r.url()}`);
      });
      tab.on("request", (r) => {
        const u = new URL(r.url());
        if (u.protocol.startsWith("http") && u.host !== host) log.thirdParty.push(r.url());
      });
      let url = base + page;
      if (page === "/404-deep") {
        url = base + "/deep/missing/page/";
        await tab.route(url, (route) => route.fulfill({ status: 404, contentType: "text/html", body: readFileSync("site/404.html") }));
      }
      if (js) {
        await tab.addInitScript(() => {
          window.__cls = 0;
          try {
            new PerformanceObserver((list) => {
              for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
            }).observe({ type: "layout-shift", buffered: true });
          } catch (e) {}
        });
      }
      await tab.goto(url, { waitUntil: "networkidle" });
      // Scroll through once so lazy images load, then back to the top.
      const full = await tab.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < full; y += h) {
        await tab.mouse.wheel(0, h);
        await tab.waitForTimeout(60);
      }
      await tab.waitForLoadState("networkidle");
      await tab.waitForTimeout(400);
      await tab.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await tab.waitForTimeout(300);
      const name = `${slug(page)}-${w}x${h}${js ? "" : "-nojs"}`;
      await tab.screenshot({ path: path.join(outDir, `${name}-fold.png`) });
      await tab.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
      if (js) {
        log.cls = await tab.evaluate(() => window.__cls);
        await tab.addScriptTag({ content: axeSource });
        const res = await tab.evaluate(async () => {
          const r = await window.axe.run(document, { resultTypes: ["violations"] });
          return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
        });
        log.axe = res;
      }
      // A 404 page's own document is a 404 response; Chrome logs that once. Not a page problem.
      if (page === "/404-deep") {
        const k = log.console.findIndex((l) => l.includes("status of 404 (Not Found)"));
        if (k > -1) log.console.splice(k, 1);
      }
      const bad = log.console.length + log.failed.length + log.thirdParty.length + log.axe.length + (log.cls > 0.01 ? 1 : 0);
      problems += bad;
      report.push(log);
      console.log(`${bad ? "FAIL" : "ok  "} ${name}  cls=${log.cls === null ? "-" : log.cls.toFixed(4)}${log.harness ? `  (${log.harness} SwiftShader readback warning(s), harness only)` : ""}`);
      for (const k of ["console", "failed", "thirdParty", "axe"]) for (const line of log[k]) console.log(`     ${k}: ${line}`);
      await ctx.close();
    }
  }
}
await browser.close();
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(problems ? `${problems} problem(s)` : "all clean");
process.exit(problems ? 1 : 0);
