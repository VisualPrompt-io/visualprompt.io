# Takes for the hero stage

The hero stage on the front page lets a visitor arrange three objects (cat, lamp, sofa) on a grid
and press SHOOT. The page then shows a take that was rendered in advance for exactly that
arrangement. These tools make those takes. They are rendered the same way the VisualPrompt app
renders a take, with the app's own request builder, model, size and quality.

Nothing here runs when the site is built or served. The page only reads `site/takes/manifest.json`
and the WebP files it lists. While the manifest's `takes` map is empty, SHOOT shows what it would
send instead of a picture.

## What you need

- Node with this repo's dev dependencies (`npm install` at the repo root) and Playwright's
  Chromium (`npx playwright install chromium`).
- Deno 2, run through `npx deno@2`.
- The app repository checked out next to this one as `../demo`. `generate.ts` imports its request
  builder from `../demo/supabase/functions/_shared/` and copies nothing from it.
- `cwebp` for the paid run only (`brew install webp`).

## The pieces

| File | What it does |
|---|---|
| `arrangements.mjs` | Lists every arrangement id (`c{cat}-l{lamp}-s{sofa}`) from `src/stage/config.js`. `--fixed=sofa` keeps objects in their default cell. `--count` and `--json` are also available. |
| `capture.mjs` | Opens `/?capture=<id>` for each arrangement, waits for the stage to say it is ready, checks what capture mode reports, and saves `<id>.png`, `<id>.jpg` and `<id>.json` (camera and object boxes) to `tools/out/takes/captures/`. Free and local. |
| `sheet.mjs` | Contact sheets of captures or takes, 36 per sheet, to `tools/out/takes/sheets/`, for checking by eye. |
| `generate.ts` | Builds each arrangement's request and, only with `--run`, renders it. It is a dry run by default. |
| `sprites/<style>/<object>.png` | The chosen reference sprite per object. Commit them, so that later re-rolls use the same references. |

`tools/out/` is gitignored scratch space.

## Steps

All commands run from the repo root.

### 1. Capture every arrangement (free)

```bash
node tools/takes/capture.mjs                 # all arrangements; skips ones already captured
node tools/takes/capture.mjs --only=c8-l0-s4 --force
node tools/takes/sheet.mjs captures          # then look at tools/out/takes/sheets/captures-*.png
```

`capture.mjs` uses a server at `--base` (default `http://localhost:8654/`). If nothing answers
there, it serves `site/` itself. It fails an arrangement when capture mode reports a different id,
a missing camera, a frame other than 1536 × 864 at device pixel ratio 1, an object in the wrong cell
or a box outside the frame, or when the page logs an error or makes a request to another origin.

### 2. Dry run (free, sends nothing)

```bash
npx deno@2 run --no-lock \
  --allow-read=tools,site,src,../demo/supabase/functions/_shared \
  --allow-write=tools/out/takes \
  --allow-env=CANCEL_ON_CLIENT_DISCONNECT,OPENAI_SCENE_IMAGE_MODEL,OPENAI_SPRITE_MODEL,OPENAI_SPRITE_QUALITY \
  tools/takes/generate.ts
```

The dry run prints the number of arrangements, how many captures and sprites are in place, the
request (model, size, quality, images), an estimate and the time a run would take. It writes every
request, including its prompt, to `tools/out/takes/requests/<id>.json`. It has no network
permission and reads no key. It also checks that `site/takes/manifest.json` says the same as
`src/stage/config.js` (shot, style, lens, frame), and that every capture's camera matches the lens
and frame the page prints.

Options: `--only=<ids>`, `--fixed=sofa`, `--sprites` (show the sprite requests).

### 3. Reference sprites (paid)

The app sends one sprite per kind of object along with the capture, as a reference for how it
looks. Draw candidates the way the app draws sprites, pick one per object, and copy it into place:

```bash
export OPENAI_API_KEY=…   # from wherever you keep it; the tools never read key files
npx deno@2 run --no-lock \
  --allow-read=tools,site,src,../demo/supabase/functions/_shared \
  --allow-write=tools/out/takes \
  --allow-env=CANCEL_ON_CLIENT_DISCONNECT,OPENAI_SCENE_IMAGE_MODEL,OPENAI_SPRITE_MODEL,OPENAI_SPRITE_QUALITY,OPENAI_API_KEY \
  --allow-net=api.openai.com \
  tools/takes/generate.ts --sprites --run          # 3 candidates per object; --candidates=N
cp tools/out/takes/sprites/photoreal/cat-2.png tools/takes/sprites/photoreal/cat.png   # and lamp, sofa
```

### 4. Render the takes (paid)

```bash
npx deno@2 run --no-lock \
  --allow-read=tools,site,src,../demo/supabase/functions/_shared \
  --allow-write=tools/out/takes,site/takes \
  --allow-env=CANCEL_ON_CLIENT_DISCONNECT,OPENAI_SCENE_IMAGE_MODEL,OPENAI_SPRITE_MODEL,OPENAI_SPRITE_QUALITY,OPENAI_API_KEY \
  --allow-net=api.openai.com \
  --allow-run=cwebp \
  tools/takes/generate.ts --run --max-usd=<budget> [--only=<ids>]
```

- `--max-usd` is required. The run stops before a take could take it over the budget, counting
  everything already logged in `results.jsonl`.
- Requests are paced at one start every `--spacing` ms (default 12500, which keeps under a limit of
  five image requests a minute) with up to `--concurrency` (default 3) in flight. Raise the pace only
  if the account's limits allow it. Rate-limit answers wait and retry. A refusal is logged and
  skipped.
- The run is resumable: takes that are already published are skipped. Stop it at any time.
- Every attempt goes to `tools/out/takes/results.jsonl` (time, tokens used, cost, errors), and every
  rendered image to `tools/out/takes/raw/<id>/`. Each finished take is converted to a 1280 × 720 WebP
  (`--webp-quality`, default 80) at `site/takes/<id>.webp` and added to `site/takes/manifest.json`.
- Start with a few arrangements (`--only=…`) and compare them before rendering all of them.

### 5. Review and re-roll

```bash
node tools/takes/sheet.mjs takes
# same command as step 4 with --reroll=<ids> to render those arrangements again
```

Then commit `site/takes/` and `tools/takes/sprites/`.

## What a request contains

The same as a take in the app, for a scene that holds these three objects:

1. the stage capture (JPEG, 1536 × 864), as the editor sends it;
2. one reference sprite per object, in the order the objects first appear from the left;
3. the app's layout prompt, built by its own function from the measured box of each object, the
   camera (position, target, lens), the frame, the shot sentence, the style and each object's
   one-line description (`OBJECT_TYPES` in `generate.ts`).

The model, output size and quality are the app's own (`resolveOpenAISceneModel`, `openAISizeFor`, quality
high). If the app's server overrides the model with `OPENAI_SCENE_IMAGE_MODEL`, set the same variable
in your shell. The objects are declared as placeholder shapes, because the stage draws simple
blockouts rather than the sprite pictures the app's editor shows.
