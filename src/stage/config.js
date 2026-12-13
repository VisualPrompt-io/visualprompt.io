// The hero stage's shared contract (SPEC §5.1). Plain data and pure helpers only: no DOM, no
// three.js, so Node scripts (tools/takes/*) can import this file as it is.
//
// World units are metres. The camera stands on the +X side of the stage and looks toward -X,
// which is "the front" in the app's own camera terms (the server calls +X the front of a
// default layout). Seen from the camera, +Z is left and -Z is right.

/** The movable objects, in arrangement-id order. */
export const OBJECTS = Object.freeze(["cat", "lamp", "sofa"]);

/** One letter per object in an arrangement id. */
export const ID_LETTERS = Object.freeze({ cat: "c", lamp: "l", sofa: "s" });

/** Cells on the floor. Cell index = row * COLS + col; row 0 is the back, col 0 the left (seen from the camera). */
export const COLS = 3;
export const ROWS = 3;
export const CELL_COUNT = COLS * ROWS;

/** Edge of one floor cell, in metres. */
export const CELL_SIZE = 1.45;

export function cellIndex(row, col) {
  return row * COLS + col;
}

export function cellRowCol(cell) {
  return { row: Math.floor(cell / COLS), col: cell % COLS };
}

export function isCell(cell) {
  return Number.isInteger(cell) && cell >= 0 && cell < CELL_COUNT;
}

/** Floor position of a cell's centre: [x, 0, z]. */
export function cellToWorld(cell) {
  const { row, col } = cellRowCol(cell);
  const x = (row - (ROWS - 1) / 2) * CELL_SIZE;
  const z = ((COLS - 1) / 2 - col) * CELL_SIZE;
  return [round4(x), 0, round4(z)];
}

/** Where each object stands inside its cell, as [toward the front, toward the left] in metres. */
export const PROP_OFFSETS = Object.freeze({
  cat: Object.freeze([0, 0]),
  lamp: Object.freeze([0, 0]),
  sofa: Object.freeze([0, 0]),
});

/** Floor position of an object standing in a cell: [x, 0, z]. */
export function propToWorld(object, cell) {
  const [x, , z] = cellToWorld(cell);
  const [dx, dz] = PROP_OFFSETS[object] ?? [0, 0];
  return [round4(x + dx), 0, round4(z + dz)];
}

/** Default: sofa in the middle, lamp back left, cat front right (matches the long prompt on the page). */
export const DEFAULT_ARRANGEMENT = Object.freeze({ cat: 8, lamp: 0, sofa: 4 });

/** `c{cat}-l{lamp}-s{sofa}`, e.g. "c8-l0-s4". */
export function arrangementId(cells) {
  if (!isArrangement(cells)) throw new RangeError("Not a valid arrangement");
  return OBJECTS.map((o) => `${ID_LETTERS[o]}${cells[o]}`).join("-");
}

export const DEFAULT_ID = arrangementId(DEFAULT_ARRANGEMENT);

/** The cells of an id like "c8-l0-s4", or null when it is not a valid arrangement. */
export function parseArrangementId(id) {
  if (typeof id !== "string") return null;
  const parts = id.split("-");
  if (parts.length !== OBJECTS.length) return null;
  const cells = {};
  for (let i = 0; i < OBJECTS.length; i++) {
    const o = OBJECTS[i];
    const m = /^([a-z])(\d{1,3})$/.exec(parts[i]);
    if (!m || m[1] !== ID_LETTERS[o]) return null;
    cells[o] = Number(m[2]);
  }
  return isArrangement(cells) ? cells : null;
}

/** Every object on its own cell of the grid. */
export function isArrangement(cells) {
  if (!cells || typeof cells !== "object") return false;
  const seen = new Set();
  for (const o of OBJECTS) {
    const c = cells[o];
    if (!isCell(c) || seen.has(c)) return false;
    seen.add(c);
  }
  return true;
}

/** Every arrangement id, in a stable order (cat cell, then lamp, then sofa). */
export function* arrangementIds() {
  const n = OBJECTS.length;
  const cells = new Array(n);
  const used = new Array(CELL_COUNT).fill(false);
  function* place(i) {
    if (i === n) {
      yield arrangementId(Object.fromEntries(OBJECTS.map((o, k) => [o, cells[k]])));
      return;
    }
    for (let c = 0; c < CELL_COUNT; c++) {
      if (used[c]) continue;
      used[c] = true;
      cells[i] = c;
      yield* place(i + 1);
      used[c] = false;
    }
  }
  yield* place(0);
}

/** A cell in words, as the page says it: "front right", "back centre", "in the middle". */
export function describeCell(cell) {
  const { row, col } = cellRowCol(cell);
  const depth = rowWord(row);
  const side = colWord(col);
  if (depth === "middle" && side === "centre") return "in the middle";
  return `${depth} ${side}`;
}

function rowWord(row) {
  if (row === 0) return "back";
  if (row === ROWS - 1) return "front";
  if (ROWS === 3) return "middle";
  return `row ${row + 1} from the back`;
}

function colWord(col) {
  if (col === 0) return "left";
  if (col === COLS - 1) return "right";
  if (COLS === 3) return "centre";
  return `column ${col + 1} from the left`;
}

// ---------- camera and frame ----------

/** The app's lens maths (demo/src/editor/camera/frames.ts): vertical field of view over a 24 mm-high frame. */
export const mmToFov = (mm) => (2 * Math.atan(12 / mm) * 180) / Math.PI;

export const LENS_MM = 35;

/** The take's frame and output size (the app's FRAME_OUTPUT for 16:9). */
export const FRAME = Object.freeze({ id: "16:9", width: 1536, height: 864 });

/**
 * Fixed camera: at the front left of the stage, above head height (3.8 m), looking down at 34°,
 * the app's default editor tilt. `pivot` is the point it looks at (the app's orbit pivot).
 * The view is turned 27° off the front so that no prop hides straight behind another: across all
 * arrangements every prop keeps at least 69% of its pixels (tools/stage/check-visibility.mjs).
 * The app's server counts the angle the other way round and calls this place the "front-right
 * quadrant" (sceneCameraPrompt.ts); left and right on this page are as seen from the camera.
 */
export const CAMERA = Object.freeze({
  lensMm: LENS_MM,
  fovDeg: mmToFov(LENS_MM),
  position: Object.freeze({ x: 5.145, y: 3.779, z: 2.353 }),
  pivot: Object.freeze({ x: 0.628, y: 0.36, z: 0.051 }),
  near: 0.1,
  far: 200,
});

/** What the camera prints under the frame. */
export const READOUT = `${LENS_MM} mm · ${FRAME.id} · ${FRAME.width} × ${FRAME.height}`;

/** The camera in words, for the "What SHOOT sends" panel. */
export const CAMERA_WORDS = "from the front left, above head height, looking down";

// ---------- the shot ----------

export const SHOT = "A cosy living room at dusk. The lamp is on.";
export const STYLE = Object.freeze({ id: "photoreal", label: "Photoreal" });

// ---------- takes ----------

export const MANIFEST_URL = "/takes/manifest.json";
export const TAKE_SIZE = Object.freeze({ width: 1280, height: 720 });

/**
 * Capture mode: `/?capture=<arrangementId>` draws only the stage, FRAME.width × FRAME.height CSS px
 * at device pixel ratio 1, with the editor chrome hidden as the app hides it for a take (no grid
 * lines, cells, rings, tags or hint). When the frame is on screen it sets
 * `document.documentElement.dataset.stageReady = "1"` and `window.__stageCapture`:
 *   { id, camera: { cameraPosition, pivot, isometric: false, fovDeg, viewport: { width, height } },
 *     layout: [{ object, cell, world: [x, y, z], box: [x0, y0, x1, y1] }] }
 * `camera` has the shape of the app's SceneCameraPayload; `box` is each object's screen box in
 * fractions of the frame (x from the left, y from the top), measured like the app's
 * measureSceneLayout.
 */
export const CAPTURE_PARAM = "capture";
export const CAPTURE_READY_ATTR = "stageReady";

function round4(v) {
  const r = Math.round(v * 10000) / 10000;
  return r === 0 ? 0 : r;
}
