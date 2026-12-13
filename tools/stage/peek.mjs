// Dev tool: renders arrangements with a given camera (page look, grid on) into one contact sheet.
// Usage: node tools/stage/peek.mjs <cameraJson|-> <id,id,...> <out.png>   ("-" = the camera in config.js)
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
import { launchBrowser } from "./browser.mjs";
const [camArg, ids, out] = process.argv.slice(2);
const { CAMERA } = await import("../../src/stage/config.js");
const camJson = camArg === "-" ? JSON.stringify(CAMERA) : camArg;
const entry = `
import { OBJECTS, propToWorld, parseArrangementId } from "${root}/src/stage/config.js";
import { createStageScene } from "${root}/src/stage/scene.js";
const canvas = document.createElement("canvas"); document.body.append(canvas);
const s = createStageScene(canvas, { preserveDrawingBuffer: true }); s.resize(768, 432, 1);
window.shot = (cam, id, chrome) => { s.camera.position.set(cam.position.x, cam.position.y, cam.position.z); s.camera.lookAt(cam.pivot.x, cam.pivot.y, cam.pivot.z); s.camera.updateMatrixWorld();
  const c = parseArrangementId(id); for (const n of OBJECTS) { const [x,,z] = propToWorld(n, c[n]); s.setPropPosition(n, x, z); } s.setChrome(chrome); s.render(); return canvas.toDataURL("image/png"); };
window.ready = true;`;
const js = (await build({ stdin: { contents: entry, resolveDir: root }, bundle: true, format: "esm", write: false, logLevel: "warning" })).outputFiles[0].text;
const b = await launchBrowser(); const p = await b.newPage({ viewport: { width: 800, height: 600 } });
await p.route("http://stage.test/**", (r) => r.request().url().endsWith(".js") ? r.fulfill({ body: js, contentType: "text/javascript" }) : r.fulfill({ body: '<!doctype html><body style="margin:0"><script type="module" src="/p.js"></script>', contentType: "text/html" }));
await p.goto("http://stage.test/"); await p.waitForFunction(() => window.ready);
const fs = await import("node:fs"); const urls = [];
for (const id of ids.split(",")) urls.push(await p.evaluate(([c, i]) => window.shot(c, i, true), [JSON.parse(camJson), id]));
const html = `<body style="margin:0;background:#222;display:grid;grid-template-columns:repeat(2,768px);gap:4px">${urls.map((u, i) => `<div style="position:relative"><img src="${u}"><span style="position:absolute;left:6px;top:4px;font:14px sans-serif;background:#000;color:#fff;padding:2px 4px">${ids.split(",")[i]}</span></div>`).join("")}</body>`;
await p.setViewportSize({ width: 1540, height: Math.ceil(urls.length / 2) * 436 }); await p.setContent(html); await p.screenshot({ path: out, fullPage: true });
await b.close();
