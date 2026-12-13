// Builds site/js/stage.js from src/stage/ (esbuild, minified ES module) and reports its size.
// Usage: node tools/stage/build.mjs [--watch]
import { build, context } from "esbuild";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outfile = path.join(root, "site/js/stage.js");
const BUDGET_GZIP = 180 * 1024;

const options = {
  entryPoints: [path.join(root, "src/stage/main.js")],
  outfile,
  bundle: true,
  format: "esm",
  minify: true,
  target: ["es2020", "chrome100", "firefox100", "safari15"],
  legalComments: "eof",
  sourcemap: false,
  metafile: true,
  logLevel: "warning",
  define: { "process.env.NODE_ENV": '"production"' },
};

function report() {
  const bytes = readFileSync(outfile);
  const gz = gzipSync(bytes, { level: 9 }).length;
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  const ok = gz <= BUDGET_GZIP;
  console.log(`site/js/stage.js  ${kb(bytes.length)} raw, ${kb(gz)} gzip (budget ${kb(BUDGET_GZIP)}) ${ok ? "ok" : "OVER BUDGET"}`);
  return ok;
}

if (process.argv.includes("--watch")) {
  const ctx = await context({
    ...options,
    plugins: [{ name: "report", setup: (b) => b.onEnd((r) => !r.errors.length && report()) }],
  });
  await ctx.watch();
  console.log("watching src/stage/ …");
} else {
  await build(options);
  if (!report()) process.exitCode = 1;
}
