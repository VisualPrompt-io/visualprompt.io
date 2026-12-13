/**
 * Contact sheets for looking at captures or takes by eye: 36 per sheet, each labelled with its id
 * and where the objects stand. Written to tools/out/takes/sheets/<kind>-NN.png.
 *
 *   node tools/takes/sheet.mjs captures               tools/out/takes/captures/<id>.jpg
 *   node tools/takes/sheet.mjs takes                  site/takes/<id>.webp
 *   node tools/takes/sheet.mjs takes --only=c8-l0-s4,c7-l0-s4 --per=12
 */
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { describeCell, enumerateArrangements, OBJECTS, parseArrangementId, parseFlags, parseIdList } from "./arrangements.mjs";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const kind = process.argv[2];
const SOURCES = {
  captures: (id) => join(ROOT, "tools/out/takes/captures", `${id}.jpg`),
  takes: (id) => join(ROOT, "site/takes", `${id}.webp`),
};
if (!SOURCES[kind]) {
  console.error("usage: node tools/takes/sheet.mjs captures|takes [--only=<ids>] [--fixed=sofa] [--per=36]");
  process.exit(2);
}
const flags = parseFlags(process.argv.slice(3));
const fixed = typeof flags.fixed === "string" ? flags.fixed.split(",").filter(Boolean) : [];
const ids = typeof flags.only === "string" ? parseIdList(flags.only) : enumerateArrangements({ fixed }).map((a) => a.id);
const per = Math.max(1, Number(flags.per ?? 36));
const COLS = 6;
const THUMB_W = 300;
const THUMB_H = 169;
const outDir = join(ROOT, "tools/out/takes/sheets");
await mkdir(outDir, { recursive: true });

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const words = (id) => {
  const cells = parseArrangementId(id);
  return OBJECTS.map((o) => `${o} ${describeCell(cells[o])}`).join(" · ");
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: COLS * (THUMB_W + 12) + 12, height: 400 }, deviceScaleFactor: 1 });
let missing = 0;
const sheets = Math.ceil(ids.length / per);
for (let s = 0; s < sheets; s++) {
  const chunk = ids.slice(s * per, (s + 1) * per);
  const cells = [];
  for (const id of chunk) {
    const file = SOURCES[kind](id);
    const ok = await stat(file).then(() => true, () => false);
    if (!ok) missing++;
    cells.push(`<figure>${ok
      ? `<img src="${pathToFileURL(file).href}" width="${THUMB_W}" height="${THUMB_H}" alt="">`
      : `<div class="none">missing</div>`}<figcaption><b>${esc(id)}</b><br>${esc(words(id))}</figcaption></figure>`);
  }
  const html = `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 12px; background: #121110; color: #e8e2d6; font: 12px/1.35 system-ui, sans-serif; }
    main { display: grid; grid-template-columns: repeat(${COLS}, ${THUMB_W}px); gap: 12px; }
    figure { margin: 0; } img, .none { display: block; width: ${THUMB_W}px; height: ${THUMB_H}px; border-radius: 4px; background: #2a2725; }
    .none { display: grid; place-items: center; color: #e0785a; } figcaption { margin-top: 4px; }
  </style><main>${cells.join("")}</main>`;
  const htmlFile = join(outDir, `${kind}-${String(s + 1).padStart(2, "0")}.html`);
  await writeFile(htmlFile, html);
  await page.goto(pathToFileURL(htmlFile).href, { waitUntil: "load" });
  await page.screenshot({ path: htmlFile.replace(/\.html$/, ".png"), fullPage: true });
}
await browser.close();
console.log(`${sheets} sheet(s) of ${kind} in ${outDir}${missing ? `; ${missing} of ${ids.length} missing` : ""}`);
