/**
 * Takes for the hero stage: one picture per arrangement, rendered the way the app renders a take.
 *
 * For every arrangement this builds the request the app's server would send for a scene holding
 * these three objects (the app's own prompt builder, model, size and quality, imported from the
 * app checkout next to this repo, never copied here): the stage capture first, then one reference
 * sprite per object, and the layout prompt with the measured boxes, the camera and the shot
 * sentence.
 *
 * DRY RUN BY DEFAULT: nothing leaves the machine. It writes each request's summary to
 * tools/out/takes/requests/<id>.json and prints what a run would cost and how long it would take.
 *
 *   npx deno@2 run --no-lock \
 *     --allow-read=tools,site,src,../demo/supabase/functions/_shared \
 *     --allow-write=tools/out/takes \
 *     --allow-env=CANCEL_ON_CLIENT_DISCONNECT,OPENAI_SCENE_IMAGE_MODEL,OPENAI_SPRITE_MODEL,OPENAI_SPRITE_QUALITY \
 *     tools/takes/generate.ts [--only=<ids>] [--fixed=sofa] [--sprites]
 *
 * --run renders for real (needs OPENAI_API_KEY in the environment and --max-usd): paced under the
 * account's per-minute image limit, resumable (finished takes are skipped), every attempt logged
 * to tools/out/takes/results.jsonl with its cost, each take converted to a 1280 × 720 WebP in
 * site/takes/<id>.webp and added to site/takes/manifest.json. --reroll=<ids> renders those again.
 * --sprites --run draws candidate reference sprites to pick from. See tools/takes/README.md.
 */
import { buildLayoutScenePrompt, parseSceneLayout } from "../../../demo/supabase/functions/_shared/layoutScenePrompt.ts";
import { type SceneCameraPayload, snapAspectRatio } from "../../../demo/supabase/functions/_shared/sceneCameraPrompt.ts";
import { DEFAULT_STRICTNESS } from "../../../demo/supabase/functions/_shared/layoutStrictness.ts";
import { buildSpritePrompt, resolveStyle } from "../../../demo/supabase/functions/_shared/sceneStyles.ts";
import { DEFAULT_SPRITE_VIEW } from "../../../demo/supabase/functions/_shared/spriteViews.ts";
import {
  generateOpenAIImageEdit,
  generateOpenAITransparentImage,
  isPngWithAlpha,
  type OpenAIImageInput,
  type OpenAIImageResult,
  openAICostUsd,
  openAISizeFor,
  resolveOpenAISceneModel,
  resolveOpenAISpriteModel,
} from "../../../demo/supabase/functions/_shared/openaiImage.ts";
import { isTimeoutError, ProviderHttpError, ProviderNoImageError } from "../../../demo/supabase/functions/_shared/providerCall.ts";
import * as stage from "../../src/stage/config.js";
import { COLS, enumerateArrangements, OBJECTS, parseFlags, parseIdList, ROWS } from "./arrangements.mjs";

// ---- the three objects as the app would store them ------------------------------------------------

/**
 * Name and brief per object, as a user would create them in the app ("Create object"). The brief
 * matches the stage's blockouts and the page's long example prompt: grey cat, green sofa, tall lamp.
 */
const OBJECT_TYPES: Record<string, { name: string; brief: string }> = {
  cat: { name: "Cat", brief: "A warm grey short-haired house cat." },
  lamp: { name: "Floor lamp", brief: "A tall floor lamp with a round dark base, a thin graphite metal pole and a cream fabric drum shade." },
  sofa: { name: "Sofa", brief: "A bottle-green fabric sofa with a straight back and two arms." },
};

/**
 * How the stage shows the objects. The stage draws blockout geometry, not the sprite billboards the
 * app's editor shows, so the layout calls them placeholder shapes, as the app does for an object
 * drawn as a shape.
 */
const OBJECT_KIND: "shape" | "sprite" = "shape";

// ---- fixed parameters, as the app's server sets them (supabase/functions/generate-scene) ----------

const TIER = "standard" as const;
const QUALITY = "high" as const;
const MAX_SPRITE_BYTES = 6 * 1024 * 1024;
/** Matches the app's sprite request. */
const SPRITE_SIZE = "1024x1024";

// ---- estimate inputs (token counts the API reported for the app's own renders) ------------------

/** A ~1.3-megapixel capture (1440 × 852 JPEG) counted as this many image tokens; 1536 × 864 is the same size class. */
const CAPTURE_IMAGE_TOKENS = 1215;
/** Each 1024 × 1024 sprite reference. */
const SPRITE_IMAGE_TOKENS = 1024;
/** Output tokens of a 16:9 standard-size render at quality high. */
const OUTPUT_TOKENS = 1078;
/** Characters per text token: 3.2–4.0 on the app's layout prompts; the low end keeps the estimate on the safe side. */
const CHARS_PER_TOKEN = 3.3;
/** Text tokens assumed before any capture exists to build the real prompt from. */
const ASSUMED_TEXT_TOKENS = 1000;
/** A transparent 1024² sprite at medium quality, output tokens (derived from the app's sprite runs). */
const SPRITE_OUTPUT_TOKENS = 440;

// ---- paths and flags ------------------------------------------------------------------------------

const ROOT = new URL("../../", import.meta.url).pathname;
const OUT = `${ROOT}tools/out/takes`;
const CAPTURES = `${OUT}/captures`;
const REQUESTS = `${OUT}/requests`;
const RAW = `${OUT}/raw`;
const RESULTS = `${OUT}/results.jsonl`;
const SPRITE_CANDIDATES = `${OUT}/sprites`;
const SPRITES = `${ROOT}tools/takes/sprites`;
const SITE_TAKES = `${ROOT}site/takes`;
const MANIFEST = `${SITE_TAKES}/manifest.json`;

const flags = parseFlags(Deno.args) as Record<string, string | true>;
const RUN = flags.run === true;
const fixed = typeof flags.fixed === "string" ? flags.fixed.split(",").filter(Boolean) : [];
const rerollIds = new Set(typeof flags.reroll === "string" ? parseIdList(flags.reroll) : []);
/** One request start per this many ms: the account's image limit was 5 a minute when measured. */
const SPACING_MS = Number(flags.spacing ?? 12_500);
const CONCURRENCY = Math.max(1, Number(flags.concurrency ?? 3));
const WEBP_QUALITY = Number(flags["webp-quality"] ?? 80);
const CANDIDATES = Math.max(1, Number(flags.candidates ?? 3));
const CALL_TIMEOUT_MS = 180_000;
const MAX_USD = flags["max-usd"] !== undefined ? Number(flags["max-usd"]) : NaN;

// ---- helpers ------------------------------------------------------------------------------------

interface Manifest {
  version: 1;
  shot: string;
  style: string;
  lens: string;
  frame: string;
  generatedAt: string | null;
  takes: Record<string, { src: string; width: number; height: number }>;
}
interface CaptureRecord {
  id: string;
  cells: Record<string, number>;
  camera: SceneCameraPayload;
  layout: Array<{ object: string; cell: number; world: [number, number, number]; box: [number, number, number, number] }>;
  image: { file: string; mimeType: "image/jpeg" | "image/png" };
}
interface Built {
  id: string;
  prompt: string;
  images: OpenAIImageInput[];
  summary: Record<string, unknown>;
}

const exists = (p: string) => Deno.stat(p).then(() => true, () => false);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (v: number) => `$${v.toFixed(v < 1 ? 3 : 2)}`;
const duration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  if (m < 1) return "under a minute";
  return `about ${m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`}`;
};
async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function sniff(b: Uint8Array): OpenAIImageInput["mimeType"] | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  return null;
}
/** The lens a vertical field of view stands for (the app's mmToFov, inverted: 24 mm frame height). */
const fovToMm = (fovDeg: number) => 12 / Math.tan((fovDeg * Math.PI) / 360);

function estimateUsd(textTokens: number, sprites: number): number {
  return openAICostUsd({
    input_tokens_details: { text_tokens: textTokens, image_tokens: CAPTURE_IMAGE_TOKENS + sprites * SPRITE_IMAGE_TOKENS },
    output_tokens: OUTPUT_TOKENS,
  });
}

// ---- inputs -------------------------------------------------------------------------------------

// The shot comes from the stage's contract; the manifest the page reads has to say the same.
const shot = stage.SHOT.trim();
const style = resolveStyle({ id: stage.STYLE.id });
if (style.key !== stage.STYLE.id) throw new Error(`stage style "${stage.STYLE.id}" is not one of the app's presets`);
const manifest: Manifest = JSON.parse(await Deno.readTextFile(MANIFEST));
const LENS = `${stage.LENS_MM} mm`;
const manifestProblems = [
  manifest.version !== 1 && `manifest version is ${manifest.version}, expected 1`,
  manifest.shot !== shot && `manifest shot ${JSON.stringify(manifest.shot)} differs from config.js SHOT`,
  manifest.style !== stage.STYLE.id && `manifest style "${manifest.style}" differs from config.js STYLE (${stage.STYLE.id})`,
  manifest.lens !== LENS && `manifest lens "${manifest.lens}" differs from config.js (${LENS})`,
  manifest.frame !== stage.FRAME.id && `manifest frame "${manifest.frame}" differs from config.js (${stage.FRAME.id})`,
].filter((p): p is string => typeof p === "string");
const model = resolveOpenAISceneModel();
const TAKE = stage.TAKE_SIZE as { width: number; height: number };

const selected = typeof flags.only === "string"
  ? parseIdList(flags.only).map((id) => ({ id }))
  : enumerateArrangements({ fixed });

/** The chosen reference sprite per object for the manifest's style, if there is one. */
async function loadSprites(): Promise<Map<string, OpenAIImageInput & { file: string; sha256: string }>> {
  const out = new Map<string, OpenAIImageInput & { file: string; sha256: string }>();
  for (const name of OBJECTS) {
    const file = `${SPRITES}/${style.key}/${name}.png`;
    if (!(await exists(file))) continue;
    const bytes = await Deno.readFile(file);
    const mimeType = bytes.length <= MAX_SPRITE_BYTES ? sniff(bytes) : null;
    if (!mimeType) throw new Error(`${file} is not a PNG/JPEG/WebP under 6 MB`);
    if (mimeType === "image/png" && !isPngWithAlpha(bytes)) console.warn(`warning: ${file} has no alpha channel`);
    out.set(name, { bytes, mimeType, file: file.slice(ROOT.length), sha256: await sha256(bytes) });
  }
  return out;
}

/** Exactly what generate-scene builds for this arrangement (see renderWithOpenAI there). */
async function build(id: string, sprites: Awaited<ReturnType<typeof loadSprites>>): Promise<Built | { id: string; missing: string }> {
  const jsonFile = `${CAPTURES}/${id}.json`;
  if (!(await exists(jsonFile))) return { id, missing: "capture" };
  const cap: CaptureRecord = JSON.parse(await Deno.readTextFile(jsonFile));
  const captureBytes = await Deno.readFile(`${CAPTURES}/${cap.image.file}`);
  const captureMime = sniff(captureBytes);
  if (captureMime !== "image/jpeg" && captureMime !== "image/png") throw new Error(`${id}: capture is not a PNG or JPEG`);

  // The app's entities and blueprints, one each per object; ids are the object names.
  const entities = OBJECTS.map((name) => ({ id: name, blueprint_id: name }));
  const raw = cap.layout.map((it) => ({ entityId: it.object, kind: OBJECT_KIND, box: it.box }));
  const layout = parseSceneLayout(raw, entities);
  if (!layout || layout.length !== OBJECTS.length) throw new Error(`${id}: the capture's layout did not parse into ${OBJECTS.length} objects`);
  const world = new Map(cap.layout.map((it) => [it.object, it.world]));
  const items = layout.map((it) => ({ ...it, world: world.get(it.entityId) ?? [0, 0, 0] as [number, number, number] }));

  // Sprites go along in the order the objects first appear from the left, one per kind.
  const firstSeen: string[] = [];
  for (const it of [...items].sort((a, b) => (a.box[0] + a.box[2]) - (b.box[0] + b.box[2]))) {
    if (!firstSeen.includes(it.blueprintId)) firstSeen.push(it.blueprintId);
  }
  const refIds = firstSeen.filter((bid) => sprites.has(bid)).slice(0, 10);

  const aspectRatio = snapAspectRatio(cap.camera.viewport);
  const prompt = buildLayoutScenePrompt({
    sceneDescription: shot,
    camera: cap.camera,
    aspectRatio,
    layout: items,
    blueprints: new Map(OBJECTS.map((name) => [name, { name: OBJECT_TYPES[name].name, brief: OBJECT_TYPES[name].brief }])),
    referenceOrder: refIds,
    withScreenshot: true,
    ...(style.isDefault ? {} : { style: style.scene }),
    strictness: DEFAULT_STRICTNESS,
    objectStrictness: new Map(),
    objectStyles: new Map(),
    directions: [],
    notes: new Map(),
    directionGuide: false,
  });
  const images: OpenAIImageInput[] = [{ bytes: captureBytes, mimeType: captureMime }, ...refIds.map((bid) => sprites.get(bid)!)];
  const textTokens = Math.ceil(prompt.length / CHARS_PER_TOKEN);
  const summary = {
    id,
    cells: cap.cells,
    endpoint: "POST https://api.openai.com/v1/images/edits",
    model,
    size: openAISizeFor(aspectRatio, TIER),
    quality: QUALITY,
    n: 1,
    aspectRatio,
    style: style.key,
    strictness: DEFAULT_STRICTNESS,
    sceneDescription: shot,
    camera: cap.camera,
    lensMm: cap.camera.fovDeg ? Math.round(fovToMm(cap.camera.fovDeg) * 10) / 10 : null,
    layout: items.map((it) => ({ object: it.entityId, kind: it.kind, box: it.box, world: it.world })),
    images: [
      { role: "capture", file: `tools/out/takes/captures/${cap.image.file}`, mimeType: captureMime, bytes: captureBytes.length, sha256: await sha256(captureBytes) },
      ...refIds.map((bid) => ({ role: `sprite: ${bid}`, file: sprites.get(bid)!.file, mimeType: sprites.get(bid)!.mimeType, bytes: sprites.get(bid)!.bytes.length, sha256: sprites.get(bid)!.sha256 })),
    ],
    prompt,
    estimate: { textTokens, imageTokens: CAPTURE_IMAGE_TOKENS + refIds.length * SPRITE_IMAGE_TOKENS, outputTokens: OUTPUT_TOKENS, usd: Number(estimateUsd(textTokens, refIds.length).toFixed(4)) },
  };
  return { id, prompt, images, summary };
}

/** The camera every capture reports has to agree with what the page prints about the shot. */
function checkCamera(cap: SceneCameraPayload, id: string): string[] {
  const problems: string[] = [];
  const frame = snapAspectRatio(cap.viewport);
  if (frame !== stage.FRAME.id) problems.push(`${id}: frame ${frame}, the page says ${stage.FRAME.id}`);
  if (cap.viewport?.width !== stage.FRAME.width || cap.viewport?.height !== stage.FRAME.height) {
    problems.push(`${id}: viewport ${cap.viewport?.width}×${cap.viewport?.height}, expected ${stage.FRAME.width}×${stage.FRAME.height}`);
  }
  const mm = cap.fovDeg ? fovToMm(cap.fovDeg) : NaN;
  if (!(Math.abs(mm - stage.LENS_MM) < 0.5)) problems.push(`${id}: camera is ${mm.toFixed(1)} mm, the page says ${LENS}`);
  return problems;
}

// ---- results log (resume) ---------------------------------------------------------------------

interface ResultRow {
  kind: "take" | "sprite";
  id: string;
  ok: boolean;
  at: string;
  model: string;
  size: string;
  quality: string;
  ms: number;
  attempts: number;
  costUsd: number | null;
  costEstimated?: boolean;
  usage?: OpenAIImageResult["usage"];
  refused?: boolean;
  error?: string;
  file?: string;
}

async function readResults(): Promise<ResultRow[]> {
  if (!(await exists(RESULTS))) return [];
  return (await Deno.readTextFile(RESULTS)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
async function logResult(row: ResultRow): Promise<void> {
  await Deno.writeTextFile(RESULTS, JSON.stringify(row) + "\n", { append: true });
}

// ---- pacing and calls ---------------------------------------------------------------------------

let nextSlot = 0;
async function slot(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + SPACING_MS;
  if (at > now) await sleep(at - now);
}

/**
 * One paid call with the app's own request function. Rate limits and server errors wait and try
 * again (a 429 is not billed); a refusal or a bad request is final.
 */
async function paidCall(call: (signal: AbortSignal) => Promise<OpenAIImageResult>): Promise<{ out?: OpenAIImageResult; attempts: number; ms: number; error?: string; refused?: boolean; maybeBilled: number }> {
  const t0 = Date.now();
  /** Attempts that timed out or lost the connection: they may have been rendered and billed. */
  let maybeBilled = 0;
  for (let attempt = 1; attempt <= 6; attempt++) {
    await slot();
    try {
      const out = await call(AbortSignal.timeout(CALL_TIMEOUT_MS));
      return { out, attempts: attempt, ms: Date.now() - t0, maybeBilled };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof ProviderNoImageError) {
        return { attempts: attempt, ms: Date.now() - t0, error: msg.slice(0, 300), refused: err.reason === "moderation_blocked", maybeBilled };
      }
      const status = err instanceof ProviderHttpError ? err.status : 0;
      const retryable = status === 429 || status >= 500 || status === 0 || isTimeoutError(err);
      // A timeout or a dropped connection may have been rendered (and billed) all the same.
      if (status === 0 || isTimeoutError(err)) maybeBilled++;
      if (!retryable || attempt === 6) return { attempts: attempt, ms: Date.now() - t0, error: msg.slice(0, 300), maybeBilled };
      const wait = err instanceof ProviderHttpError && err.retryAfterMs ? err.retryAfterMs : 15_000 * attempt;
      console.warn(`  ${status || "network/timeout"}: waiting ${Math.round(wait / 1000)} s before attempt ${attempt + 1}`);
      await sleep(wait);
    }
  }
  return { attempts: 6, ms: Date.now() - t0, error: "gave up", maybeBilled };
}

async function toWebp(png: string, webp: string): Promise<void> {
  const cmd = new Deno.Command("cwebp", {
    args: ["-quiet", "-q", String(WEBP_QUALITY), "-m", "6", "-resize", String(TAKE.width), String(TAKE.height), "-metadata", "none", png, "-o", webp],
  });
  const r = await cmd.output();
  if (!r.success) throw new Error(`cwebp failed: ${new TextDecoder().decode(r.stderr)}`);
}

let manifestWrite = Promise.resolve();
function publish(id: string): Promise<void> {
  manifestWrite = manifestWrite.then(async () => {
    const m: Manifest = JSON.parse(await Deno.readTextFile(MANIFEST));
    m.takes[id] = { src: `/takes/${id}.webp`, width: TAKE.width, height: TAKE.height };
    const order = enumerateArrangements().map((a: { id: string }) => a.id);
    m.takes = Object.fromEntries(Object.entries(m.takes).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)));
    m.generatedAt = new Date().toISOString();
    await Deno.writeTextFile(`${MANIFEST}.tmp`, JSON.stringify(m, null, 2) + "\n");
    await Deno.rename(`${MANIFEST}.tmp`, MANIFEST);
  });
  return manifestWrite;
}

// ---- sprites ------------------------------------------------------------------------------------

async function spritesStep(): Promise<void> {
  const sprite = resolveOpenAISpriteModel();
  const prompts = OBJECTS.map((name) => ({
    name,
    prompt: buildSpritePrompt({ brief: OBJECT_TYPES[name].brief, style: style.sprite, backdrop: "transparent", view: DEFAULT_SPRITE_VIEW }),
  }));
  const each = openAICostUsd({ input_tokens_details: { text_tokens: 150 }, output_tokens: SPRITE_OUTPUT_TOKENS });
  const dir = `${SPRITE_CANDIDATES}/${style.key}`;
  await Deno.mkdir(dir, { recursive: true });
  for (const p of prompts) await Deno.writeTextFile(`${dir}/${p.name}.prompt.txt`, p.prompt + "\n");
  console.log(`sprites: ${OBJECTS.length} objects × ${CANDIDATES} candidates, ${sprite.model} ${sprite.quality} ${SPRITE_SIZE}, transparent, style ${style.key}`);
  console.log(`  estimate ≈ ${usd(each)} each, ${usd(each * OBJECTS.length * CANDIDATES)} for all; prompts in ${dir.slice(ROOT.length)}/`);
  if (!RUN) return;

  for (const p of prompts) {
    for (let n = 1; n <= CANDIDATES; n++) {
      const file = `${dir}/${p.name}-${n}.png`;
      if (await exists(file)) continue;
      const r = await paidCall((signal) =>
        generateOpenAITransparentImage({ model: sprite.model, quality: sprite.quality, prompt: p.prompt, size: SPRITE_SIZE, signal })
      );
      let ok = false;
      let error = r.error;
      if (r.out) {
        const bytes = Uint8Array.from(atob(r.out.base64), (c) => c.charCodeAt(0));
        ok = isPngWithAlpha(bytes);
        if (ok) await Deno.writeFile(file, bytes);
        else error = "no alpha channel";
      }
      const costUsd = (r.out ? openAICostUsd(r.out.usage) : 0) + r.maybeBilled * each;
      await logResult({
        kind: "sprite", id: `${style.key}/${p.name}-${n}`, ok, at: new Date().toISOString(), model: sprite.model, size: SPRITE_SIZE,
        quality: sprite.quality, ms: r.ms, attempts: r.attempts, costUsd, costEstimated: r.maybeBilled > 0 ? true : undefined,
        usage: r.out?.usage, refused: r.refused, error, file: ok ? file.slice(ROOT.length) : undefined,
      });
      console.log(`${ok ? "ok " : "ERR"} sprite ${p.name}-${n}  ${usd(costUsd)}${error ? "  " + error : ""}`);
    }
  }
  console.log(`pick one per object and copy it to tools/takes/sprites/${style.key}/<object>.png`);
}

// ---- main ---------------------------------------------------------------------------------------

console.log(`takes ${RUN ? "RUN (paid)" : "dry run: nothing is sent"}`);
console.log(`  stage         ${COLS}×${ROWS} grid, objects ${OBJECTS.join(", ")}`);
console.log(`  shot          "${shot}" · ${style.label} · ${LENS} · ${stage.FRAME.id}`);

if (flags.sprites) {
  await spritesStep();
  Deno.exit(0);
}

const sprites = await loadSprites();
await Deno.mkdir(REQUESTS, { recursive: true });
const built: Built[] = [];
const missing: string[] = [];
const problems: string[] = [...manifestProblems];
for (const a of selected) {
  const b = await build(a.id, sprites);
  if ("missing" in b) {
    missing.push(b.id);
    continue;
  }
  problems.push(...checkCamera(b.summary.camera as SceneCameraPayload, b.id));
  await Deno.writeTextFile(`${REQUESTS}/${b.id}.json`, JSON.stringify(b.summary, null, 2) + "\n");
  built.push(b);
}

const results = await readResults();
const done = new Set<string>();
for (const r of results) if (r.kind === "take" && r.ok) done.add(r.id);
for (const id of [...done]) if (!(await exists(`${SITE_TAKES}/${id}.webp`))) done.delete(id);
const todo = built.filter((b) => !done.has(b.id) || rerollIds.has(b.id));
const pending = selected.filter((a: { id: string }) => !done.has(a.id) || rerollIds.has(a.id)).length;

const spriteNote = OBJECTS.map((o) => `${o} ${sprites.has(o) ? "yes" : "no"}`).join(", ");
const avgChars = built.length ? Math.round(built.reduce((s, b) => s + b.prompt.length, 0) / built.length) : null;
// A run sends every object's sprite (unless --no-sprites), whether or not they are drawn yet.
const plannedSprites = flags["no-sprites"] ? 0 : OBJECTS.length;
const perTake = estimateUsd(avgChars ? Math.ceil(avgChars / CHARS_PER_TOKEN) : ASSUMED_TEXT_TOKENS, plannedSprites);
console.log(`  arrangements  ${selected.length}${fixed.length ? ` (fixed: ${fixed.join(", ")})` : ""}`);
console.log(`  captures      ${built.length} found, ${missing.length} missing${missing.length ? " → node tools/takes/capture.mjs" : ""}`);
console.log(`  sprites       ${style.key}: ${spriteNote}${sprites.size < OBJECTS.length ? " → --sprites, then pick" : ""}`);
console.log(`  request       ${model} images/edits ${openAISizeFor(stage.FRAME.id, TIER)} quality ${QUALITY}, 1 capture + ${sprites.size} sprite(s)`);
if (avgChars) console.log(`  prompt        ${avgChars} characters on average ≈ ${Math.round(avgChars / CHARS_PER_TOKEN)} text tokens (≤)`);
console.log(`  already done  ${done.size}; to render ${pending}${rerollIds.size ? ` (incl. ${rerollIds.size} rerolls)` : ""}`);
console.log(
  `  estimate      ${usd(perTake)} per take with ${plannedSprites} sprite(s)${avgChars ? "" : ", prompt length assumed"}; ` +
    `${usd(perTake * pending)} for ${pending}, before re-rolls`,
);
console.log(`  time          ${duration(pending * SPACING_MS)} at one request every ${SPACING_MS / 1000} s`);
console.log(`  wrote         ${built.length} request summaries to tools/out/takes/requests/`);
for (const p of problems.slice(0, 20)) console.warn(`  problem: ${p}`);
if (problems.length > 20) console.warn(`  … and ${problems.length - 20} more problems`);

if (!RUN) Deno.exit(problems.length ? 1 : 0);

// ---- the paid run ---------------------------------------------------------------------------------

if (!(MAX_USD > 0)) throw new Error("--run needs --max-usd=<budget in USD>: the run stops before it could go over");
if (missing.length) throw new Error(`${missing.length} arrangements have no capture yet (e.g. ${missing.slice(0, 3).join(", ")})`);
if (problems.length) throw new Error("fix the problems above first");
if (sprites.size < OBJECTS.length && !flags["no-sprites"]) {
  throw new Error(`reference sprites missing for ${OBJECTS.filter((o) => !sprites.has(o)).join(", ")} (or pass --no-sprites)`);
}
if (!Deno.env.get("OPENAI_API_KEY")) throw new Error("OPENAI_API_KEY is not set in this shell");
await new Deno.Command("cwebp", { args: ["-version"], stdout: "null" }).output().catch(() => {
  throw new Error("cwebp is not installed (brew install webp)");
});

let spent = results.reduce((s, r) => s + (r.costUsd ?? 0), 0);
console.log(`spent so far (results.jsonl): ${usd(spent)}; budget ${usd(MAX_USD)}`);
const queue = [...todo];
let rendered = 0;

async function worker(): Promise<void> {
  for (let b = queue.shift(); b; b = queue.shift()) {
    const est = (b.summary.estimate as { usd: number }).usd;
    if (spent + est > MAX_USD) {
      console.warn(`budget reached: ${usd(spent)} spent, next take would pass ${usd(MAX_USD)}; stopping`);
      queue.length = 0;
      return;
    }
    spent += est; // reserved now, corrected when the usage comes back
    const r = await paidCall((signal) =>
      generateOpenAIImageEdit({ model, prompt: b.prompt, images: b.images, size: b.summary.size as string, quality: QUALITY, signal })
    );
    // Usage when an image came back, plus the estimate for every attempt that may have been billed unseen.
    const costUsd = (r.out ? openAICostUsd(r.out.usage) : 0) + r.maybeBilled * est;
    spent += costUsd - est;
    let file: string | undefined;
    let error = r.error;
    let ok = false;
    if (r.out) {
      try {
        const bytes = Uint8Array.from(atob(r.out.base64), (c) => c.charCodeAt(0));
        const ext = sniff(bytes) === "image/jpeg" ? "jpg" : sniff(bytes) === "image/webp" ? "webp" : "png";
        await Deno.mkdir(`${RAW}/${b.id}`, { recursive: true });
        file = `${RAW}/${b.id}/${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
        await Deno.writeFile(file, bytes);
        await toWebp(file, `${SITE_TAKES}/${b.id}.webp`);
        await publish(b.id);
        ok = true;
        rendered++;
      } catch (err) {
        error = `saved the render but could not publish it: ${err instanceof Error ? err.message : err}`;
      }
    }
    await logResult({
      kind: "take", id: b.id, ok, at: new Date().toISOString(), model, size: b.summary.size as string, quality: QUALITY,
      ms: r.ms, attempts: r.attempts, costUsd, costEstimated: r.maybeBilled > 0 ? true : undefined,
      usage: r.out?.usage, refused: r.refused, error, file: file?.slice(ROOT.length),
    });
    console.log(`${ok ? "ok " : "ERR"} ${(r.ms / 1000).toFixed(0).padStart(4)} s  ${usd(costUsd)}  ${b.id}  (spent ${usd(spent)})${error ? "  " + error : ""}`);
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));
console.log(`done: ${rendered} takes published to site/takes/, ${usd(spent)} spent in total (results.jsonl)`);
