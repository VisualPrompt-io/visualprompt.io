// Launches Chromium for the stage checks. Playwright's own build first; if this machine only has an
// older cached build or a system Chrome, use that. SwiftShader (software WebGL) keeps pixels
// independent of the GPU, which is what makes captures byte-identical between runs.
import { chromium } from "playwright";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SWIFTSHADER = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

function cachedHeadlessShells() {
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return [];
  return readdirSync(cache)
    .filter((d) => d.startsWith("chromium_headless_shell-"))
    .sort()
    .reverse()
    .map((d) => path.join(cache, d, "chrome-headless-shell-mac-arm64/chrome-headless-shell"))
    .filter((p) => existsSync(p));
}

export async function launchBrowser({ software = true } = {}) {
  const args = software ? SWIFTSHADER : [];
  try {
    return await chromium.launch({ args });
  } catch {
    for (const executablePath of cachedHeadlessShells()) {
      try {
        return await chromium.launch({ executablePath, args });
      } catch {
        // try the next one
      }
    }
    return chromium.launch({ channel: "chrome", args });
  }
}
