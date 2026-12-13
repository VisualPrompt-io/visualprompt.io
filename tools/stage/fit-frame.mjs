// Framing check and search for the stage camera, without a browser: every prop's screen box (the
// app's measureSceneLayout: Box3 over the prop, 8 corners projected) in every cell of the grid, in
// fractions of the 16:9 frame. A prop's box does not depend on where the others stand, so 9 cells ×
// 3 props cover all arrangements.
// Usage:
//   node tools/stage/fit-frame.mjs                      margins of the camera in config.js
//   node tools/stage/fit-frame.mjs --fit 0.04           closest camera on the same view direction
//                                                       whose boxes keep that margin on every side
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { CAMERA, CELL_COUNT, COLS, FRAME, OBJECTS, ROWS, cellRowCol, propToWorld } from "../../src/stage/config.js";
import { PROP_BUILDERS } from "../../src/stage/props.js";

const args = process.argv.slice(2);
const fitAt = args.includes("--fit") ? Number(args[args.indexOf("--fit") + 1]) : null;
// --dir <elevation>,<azimuth> (degrees): try another view direction instead of the config's.
const dir = args.includes("--dir") ? args[args.indexOf("--dir") + 1].split(",").map(Number) : null;
// --cell <metres>: try another cell size (props unchanged).
const cellSize = args.includes("--cell") ? Number(args[args.indexOf("--cell") + 1]) : null;
const where = (name, cell) => {
  if (!cellSize) return propToWorld(name, cell);
  const { row, col } = cellRowCol(cell);
  return [(row - (ROWS - 1) / 2) * cellSize, 0, ((COLS - 1) / 2 - col) * cellSize];
};

// Each prop's local box, built once.
const localBox = {};
for (const name of OBJECTS) {
  const { group } = PROP_BUILDERS[name]();
  group.updateWorldMatrix(true, true);
  const box = new Box3();
  group.traverse((o) => {
    if (o.isMesh) {
      o.geometry.computeBoundingBox();
      box.union(new Box3().copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld));
    }
  });
  localBox[name] = box;
}

const cam = new PerspectiveCamera(CAMERA.fovDeg, FRAME.width / FRAME.height, CAMERA.near, CAMERA.far);
const P = new Vector3();

function boxesFor(position, pivot) {
  cam.position.copy(position);
  cam.lookAt(pivot);
  cam.updateMatrixWorld();
  const out = [];
  for (const name of OBJECTS) {
    for (let cell = 0; cell < CELL_COUNT; cell++) {
      const [wx, , wz] = where(name, cell);
      const b = localBox[name];
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        P.set(x + wx, y, z + wz).project(cam);
        const sx = (P.x + 1) / 2;
        const sy = (1 - P.y) / 2;
        x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
      }
      out.push({ name, cell, box: [x0, y0, x1, y1] });
    }
  }
  return out;
}

function margins(position, pivot) {
  const all = boxesFor(position, pivot);
  const m = { left: Infinity, top: Infinity, right: Infinity, bottom: Infinity };
  const at = {};
  for (const { name, cell, box } of all) {
    const [x0, y0, x1, y1] = box;
    for (const [k, v] of [["left", x0], ["top", y0], ["right", 1 - x1], ["bottom", 1 - y1]]) {
      if (v < m[k]) { m[k] = v; at[k] = `${name}@${cell}`; }
    }
  }
  return { m, at, min: Math.min(m.left, m.top, m.right, m.bottom) };
}

// Prop heights in the frame (the cat is the smallest), at the camera's typical cells.
function sizes(position, pivot) {
  const all = boxesFor(position, pivot);
  const h = {};
  for (const { name, box } of all) {
    const px = (box[3] - box[1]) * FRAME.height;
    h[name] = h[name] ? [Math.min(h[name][0], px), Math.max(h[name][1], px)] : [px, px];
  }
  return Object.entries(h).map(([n, [a, b]]) => `${n} ${a.toFixed(0)}–${b.toFixed(0)} px`).join(", ");
}

const piv0 = new Vector3(CAMERA.pivot.x, CAMERA.pivot.y, CAMERA.pivot.z);
const pos0 = new Vector3(CAMERA.position.x, CAMERA.position.y, CAMERA.position.z);
if (dir) {
  const [el, az] = dir.map((d) => (d * Math.PI) / 180);
  const d = pos0.distanceTo(piv0);
  pos0.set(piv0.x + d * Math.cos(el) * Math.cos(az), piv0.y + d * Math.sin(el), piv0.z + d * Math.cos(el) * Math.sin(az));
}
const fmt = (v) => `{ x: ${v.x.toFixed(3)}, y: ${v.y.toFixed(3)}, z: ${v.z.toFixed(3)} }`;
const report = (label, pos, piv) => {
  const { m, at } = margins(pos, piv);
  const rel = pos.clone().sub(piv);
  const el = (Math.atan2(rel.y, Math.hypot(rel.x, rel.z)) * 180) / Math.PI;
  const az = (Math.atan2(rel.z, rel.x) * 180) / Math.PI;
  console.log(`${label}: position ${fmt(pos)} pivot ${fmt(piv)}  distance ${rel.length().toFixed(3)}  elevation ${el.toFixed(2)}°  azimuth ${az.toFixed(2)}°`);
  console.log(`  box margins: left ${m.left.toFixed(4)} (${at.left}), top ${m.top.toFixed(4)} (${at.top}), right ${m.right.toFixed(4)} (${at.right}), bottom ${m.bottom.toFixed(4)} (${at.bottom})`);
  console.log(`  box heights at 1536 × 864: ${sizes(pos, piv)}`);
};

report("config", pos0, piv0);

if (fitAt != null) {
  // Same view direction; search the camera position. The camera's right/up/forward axes stay fixed.
  const forward = piv0.clone().sub(pos0).normalize();
  const right = new Vector3().crossVectors(forward, new Vector3(0, 1, 0)).normalize();
  const up = new Vector3().crossVectors(right, forward).normalize();
  const place = (a, b, c) => pos0.clone().addScaledVector(right, a).addScaledVector(up, b).addScaledVector(forward, c);
  const pivotOf = (p) => p.clone().addScaledVector(forward, piv0.distanceTo(pos0));

  // For a forward offset c, centre the boxes (balance left/right and top/bottom), return the margin.
  function centred(c) {
    let a = 0;
    let b = 0;
    for (let i = 0; i < 60; i++) {
      const p = place(a, b, c);
      const { m } = margins(p, pivotOf(p));
      const dx = (m.right - m.left) / 2;
      const dy = (m.top - m.bottom) / 2;
      if (Math.abs(dx) < 1e-5 && Math.abs(dy) < 1e-5) break;
      // A shift of the camera moves the picture the other way; scale by the view's width in metres.
      a -= dx * 2.2;
      b -= dy * 1.3;
    }
    const p = place(a, b, c);
    return { p, ...margins(p, pivotOf(p)) };
  }

  let lo = -4; // closer
  let hi = 2; // farther
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (centred(-mid).min >= fitAt) hi = mid;
    else lo = mid;
  }
  const best = centred(-hi);
  const pivot = pivotOf(best.p);
  // The pivot as the point on the view ray at the old pivot's height.
  const t = (piv0.y - best.p.y) / forward.y;
  const pivotAtHeight = best.p.clone().addScaledVector(forward, t);
  report(`fit ${fitAt}`, best.p, pivotAtHeight);
  void pivot;
}
