// The live stage in the hero frame: the three.js scene, a tag (a real button) above each prop as
// its keyboard and touch handle, pointer dragging that snaps to the grid and swaps on an occupied
// cell, the first-view hint and the shutter flash. Draws only when something changed, and only
// while the frame is on screen.
import { CELL_SIZE, COLS, OBJECTS, ROWS, arrangementId, cellIndex, cellRowCol, describeCell, propToWorld } from "./config.js";
import { createStageScene } from "./scene.js";

export const NAMES = Object.freeze({ cat: "Cat", lamp: "Lamp", sofa: "Sofa" });

const SETTLE_MS = 180;
const TAG_GAP = 6; // px between a prop's top and its tag
const EDGE = 6; // px a tag or the hint keeps from the frame's edge
const HIT_MIN = 44; // px: the smallest handle, at any depth
const SLOP = { mouse: 4, pen: 4, touch: 10 }; // px before a press becomes a drag (the app's values)
const DPR_CAP = 2;

const ARROWS = {
  ArrowUp: [-1, 0, "at the back"],
  ArrowDown: [1, 0, "at the front"],
  ArrowLeft: [0, -1, "on the left"],
  ArrowRight: [0, 1, "on the right"],
};

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** "at the front right", "in the middle". */
export function placeWords(cell) {
  const d = describeCell(cell);
  return d.startsWith("in ") ? d : `at the ${d}`;
}

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * Mounts the stage in `view` (the 16:9 frame that holds the still). Returns null when the browser
 * has no WebGL 2, so the caller keeps the still.
 */
export function mountStage(view, { cells: initial, announce = () => {}, onMove = () => {} }) {
  const canvas = el("canvas", "stage-canvas", { "aria-hidden": "true" });
  // Ask for the context ourselves: three.js logs an error when it can't get one.
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: true,
    depth: true,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  let stage;
  try {
    stage = createStageScene(canvas, { context: gl });
  } catch {
    return null;
  }

  // ---------- DOM ----------
  const handles = el("div", "stage-handles", { "aria-hidden": "true" });
  const tags = el("div", "stage-tags", { role: "group", "aria-label": "Objects on the stage" });
  const hint = el("p", "stage-hint", { "aria-hidden": "true" });
  hint.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10.5V1.8M2.4 5.2 6 1.6l3.6 3.6"/></svg>Drag the cat';
  const flashEl = el("div", "stage-flash", { "aria-hidden": "true" });
  const hit = {};
  const tag = {};
  for (const name of OBJECTS) {
    hit[name] = el("div", "stage-hit", { "data-object": name });
    handles.append(hit[name]);
    tag[name] = el("button", "stage-tag", { type: "button", "data-object": name });
    tag[name].textContent = name;
    tags.append(tag[name]);
  }
  view.append(canvas, handles, hint, tags, flashEl);

  // ---------- state ----------
  const cells = { ...initial };
  const pos = {};
  const tweens = new Map();
  const tagSize = new Map();
  let selected = null;
  let drag = null;
  let hinted = true;
  let w = 0;
  let h = 0;
  let dpr = 1;
  let onScreen = true;
  let raf = 0;
  let dirty = true;
  let live = false;
  let lost = false;

  function setPos(name, x, z) {
    pos[name] = [x, z];
    stage.setPropPosition(name, x, z);
  }
  for (const name of OBJECTS) {
    const [x, , z] = propToWorld(name, cells[name]);
    setPos(name, x, z);
  }

  const cellWorld = (name, cell) => propToWorld(name, cell);
  const occupant = (cell, except) => OBJECTS.find((n) => n !== except && cells[n] === cell) ?? null;

  function label(name) {
    tag[name].setAttribute("aria-label", `${NAMES[name]}, ${describeCell(cells[name])}. Arrow keys move it.`);
  }
  OBJECTS.forEach(label);

  function select(name) {
    selected = name;
    stage.setSelected(name);
    for (const n of OBJECTS) tag[n].classList.toggle("is-selected", n === name);
    invalidate();
  }

  // ---------- drawing ----------
  function invalidate() {
    dirty = true;
    if (!raf && onScreen && w > 0 && !lost) raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = 0;
    if (tweens.size) step(now);
    stage.render();
    layout();
    dirty = false;
    if (!live) {
      live = true;
      view.classList.add("is-live");
    }
    if (tweens.size) invalidate();
  }

  function step(now) {
    for (const [name, t] of tweens) {
      const k = Math.min(1, (now - t.t0) / SETTLE_MS);
      const e = 1 - (1 - k) ** 3;
      setPos(name, t.from[0] + (t.to[0] - t.from[0]) * e, t.from[1] + (t.to[1] - t.from[1]) * e);
      if (k >= 1) tweens.delete(name);
    }
  }

  function settle(name, cell) {
    const [x, , z] = cellWorld(name, cell);
    if (reducedMotion() || !live) {
      tweens.delete(name);
      setPos(name, x, z);
    } else {
      tweens.set(name, { from: [...pos[name]], to: [x, z], t0: performance.now() });
    }
    invalidate();
  }

  function finishTweens() {
    for (const [name, t] of tweens) setPos(name, t.to[0], t.to[1]);
    tweens.clear();
  }

  // Handles, tags and hint follow the props on screen.
  function measure(node) {
    let s = tagSize.get(node);
    if (!s) {
      s = [node.offsetWidth, node.offsetHeight];
      if (s[0]) tagSize.set(node, s);
    }
    return s;
  }

  function layout() {
    const rects = {};
    const order = [...OBJECTS].sort((a, b) => stage.depth(b) - stage.depth(a)); // far to near
    order.forEach((name, i) => {
      const [fx0, fy0, fx1, fy1] = stage.screenBox(name);
      const x0 = fx0 * w;
      const y0 = fy0 * h;
      const x1 = fx1 * w;
      const y1 = fy1 * h;
      // Handle: the prop's box, at least HIT_MIN square, nearer props on top.
      const bw = Math.max(HIT_MIN, x1 - x0);
      const bh = Math.max(HIT_MIN, y1 - y0);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      const s = hit[name].style;
      s.width = `${bw}px`;
      s.height = `${bh}px`;
      s.transform = `translate(${cx - bw / 2}px, ${cy - bh / 2}px)`;
      s.zIndex = String(i + 1);
      // Tag: centred above the prop's top; beside it when there is no room above.
      const [tw, th] = measure(tag[name]);
      const top = stage.project(pos[name][0], stage.props[name].top + 0.02, pos[name][1]);
      let tx = top.x - tw / 2;
      let ty = top.y - TAG_GAP - th;
      if (ty < EDGE) {
        ty = Math.max(EDGE, top.y - th / 2);
        tx = x0 - TAG_GAP - tw >= EDGE ? x0 - TAG_GAP - tw : x1 + TAG_GAP;
      }
      tx = Math.min(Math.max(EDGE, tx), w - EDGE - tw);
      ty = Math.min(Math.max(EDGE, ty), h - EDGE - th);
      rects[name] = { x: tx, y: ty, w: tw, h: th, depth: stage.depth(name) };
    });
    // Keep tags from covering each other: the farther one gives way upward, else the nearer one downward.
    const list = Object.values(rects);
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + 4;
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + 4;
          if (ox <= 0 || oy <= 0) continue;
          const [far, near] = a.depth > b.depth ? [a, b] : [b, a];
          const up = Math.min(far.y, near.y) === far.y;
          if (up && far.y - oy >= EDGE) far.y -= oy;
          else if (!up && near.y - oy >= EDGE) near.y -= oy;
          else if (up) near.y = Math.min(near.y + oy, h - EDGE - near.h);
          else far.y = Math.min(far.y + oy, h - EDGE - far.h);
        }
      }
    }
    for (const name of OBJECTS) {
      const r = rects[name];
      tag[name].style.transform = `translate(${Math.round(r.x)}px, ${Math.round(r.y)}px)`;
    }
    if (hinted) placeHint(rects.cat);
  }

  // The hint sits under the cat and points up at it.
  function placeHint(catTag) {
    const [hw, hh] = measure(hint);
    const foot = stage.project(pos.cat[0], 0, pos.cat[1]);
    let x = foot.x - hw / 2;
    let y = foot.y + 10;
    if (y + hh > h - EDGE) y = catTag.y - hh - TAG_GAP; // no room below: above the tag
    x = Math.min(Math.max(EDGE, x), w - EDGE - hw);
    y = Math.min(Math.max(EDGE, y), h - EDGE - hh);
    hint.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function dropHint() {
    if (!hinted) return;
    hinted = false;
    hint.remove();
  }

  // ---------- size, visibility, context ----------
  function resize() {
    const r = view.getBoundingClientRect();
    if (!r.width || !r.height) return;
    w = r.width;
    h = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    stage.resize(w, h, dpr);
    tagSize.clear();
    invalidate();
  }
  new ResizeObserver(resize).observe(view);
  window.addEventListener("resize", () => {
    if (Math.min(window.devicePixelRatio || 1, DPR_CAP) !== dpr) resize();
  });
  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    if (onScreen && dirty) invalidate();
  }).observe(view);
  document.fonts?.ready.then(() => {
    tagSize.clear();
    invalidate();
  });
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    live = false;
    view.classList.remove("is-live");
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    stage.renderer.shadowMap.needsUpdate = true;
    invalidate();
  });

  // ---------- moving ----------
  function moved(name, swapped) {
    dropHint();
    label(name);
    if (swapped) label(swapped);
    let text = `${NAMES[name]}, ${describeCell(cells[name])}.`;
    if (swapped) text += ` ${NAMES[swapped]} is now ${placeWords(cells[swapped])}.`;
    announce(text);
    onMove({ ...cells });
  }

  // Keyboard: arrow keys move the tag's prop one cell, swapping with whatever stands there.
  function onKey(e) {
    const name = e.currentTarget.dataset.object;
    tag[name].classList.remove("is-pointer-focus");
    if (e.key === "Escape") {
      if (drag) cancelDrag();
      return;
    }
    const arrow = ARROWS[e.key];
    if (!arrow || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (drag) return;
    select(name);
    const { row, col } = cellRowCol(cells[name]);
    const r = row + arrow[0];
    const c = col + arrow[1];
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS) {
      announce(`${NAMES[name]} is already ${arrow[2]}.`);
      return;
    }
    const from = cells[name];
    const to = cellIndex(r, c);
    const other = occupant(to, name);
    cells[name] = to;
    if (other) cells[other] = from;
    settle(name, to);
    if (other) settle(other, from);
    moved(name, other);
  }

  // Pointer: press on a prop or its tag, drag over the floor, drop on a cell.
  function local(e) {
    const r = view.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  function onDown(e) {
    if (drag || !e.isPrimary || e.button !== 0) return;
    const [px, py] = local(e);
    const fromTag = e.currentTarget.classList.contains("stage-tag");
    const name = fromTag ? e.currentTarget.dataset.object : stage.pick(px, py) ?? e.currentTarget.dataset.object;
    e.preventDefault();
    // Focus the tag so the arrow keys work next, without a keyboard focus ring for a pointer press.
    tag[name].classList.add("is-pointer-focus");
    tag[name].focus({ preventScroll: true });
    select(name);
    drag = {
      name,
      pointerId: e.pointerId,
      el: e.currentTarget,
      x0: e.clientX,
      y0: e.clientY,
      p0: [px, py],
      slop: SLOP[e.pointerType] ?? 4,
      started: false,
      origin: cells[name],
      target: cells[name],
      swap: null,
      grab: [0, 0],
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  const HALF_X = ((ROWS - 1) / 2) * CELL_SIZE + CELL_SIZE * 0.45;
  const HALF_Z = ((COLS - 1) / 2) * CELL_SIZE + CELL_SIZE * 0.45;

  function nearestCell(x, z) {
    const row = Math.min(ROWS - 1, Math.max(0, Math.round(x / CELL_SIZE + (ROWS - 1) / 2)));
    const col = Math.min(COLS - 1, Math.max(0, Math.round((COLS - 1) / 2 - z / CELL_SIZE)));
    return cellIndex(row, col);
  }

  function onMovePointer(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < drag.slop) return;
      drag.started = true;
      finishTweens();
      const p0 = stage.floorAt(drag.p0[0], drag.p0[1]);
      if (p0) drag.grab = [p0.x - pos[drag.name][0], p0.z - pos[drag.name][1]];
      view.classList.add("is-dragging");
      dropHint();
      stage.setCells(1, cellWorld(drag.name, drag.target));
    }
    const [px, py] = local(e);
    const p = stage.floorAt(px, py);
    if (!p) return;
    const x = Math.min(HALF_X, Math.max(-HALF_X, p.x - drag.grab[0]));
    const z = Math.min(HALF_Z, Math.max(-HALF_Z, p.z - drag.grab[1]));
    tweens.delete(drag.name);
    setPos(drag.name, x, z);
    const target = nearestCell(x, z);
    if (target !== drag.target) retarget(target);
    invalidate();
  }

  // While dragging, whatever stands on the target cell steps over to the dragged prop's cell.
  function retarget(target) {
    const other = occupant(target, drag.name);
    if (drag.swap && drag.swap !== other) settle(drag.swap, cells[drag.swap]);
    if (other) settle(other, drag.origin);
    drag.swap = other;
    drag.target = target;
    stage.setCells(1, cellWorld(drag.name, target));
  }

  function endDrag() {
    const { el, pointerId: id, name } = drag;
    drag = null;
    view.classList.remove("is-dragging");
    stage.setCells(0, null);
    if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id);
    // Focus left the tag during the drag (Tab, or a second finger on another button): its blur
    // kept the selection for the drag, so drop it now.
    if (selected === name && document.activeElement !== tag[name]) select(null);
    invalidate();
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.started) {
      endDrag();
      return;
    }
    const { name, origin, target, swap } = drag;
    cells[name] = target;
    if (swap) cells[swap] = origin;
    settle(name, target);
    if (swap) settle(swap, origin);
    endDrag();
    if (target !== origin) moved(name, swap);
  }

  // A cancelled pointer (or Escape) puts everything back where it was.
  function cancelDrag() {
    if (!drag) return;
    const { name, swap, started } = drag;
    if (started) {
      settle(name, cells[name]);
      if (swap) settle(swap, cells[swap]);
    }
    endDrag();
  }

  function onCancel(e) {
    if (drag && e.pointerId === drag.pointerId) cancelDrag();
  }

  for (const node of [...Object.values(hit), ...Object.values(tag)]) {
    node.addEventListener("pointerdown", onDown);
    node.addEventListener("pointermove", onMovePointer);
    node.addEventListener("pointerup", onUp);
    node.addEventListener("pointercancel", onCancel);
    node.addEventListener("lostpointercapture", onCancel);
  }
  for (const name of OBJECTS) {
    tag[name].addEventListener("keydown", onKey);
    tag[name].addEventListener("focus", () => select(name));
    tag[name].addEventListener("blur", () => {
      tag[name].classList.remove("is-pointer-focus");
      if (!drag && selected === name) select(null);
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drag?.started) cancelDrag();
  });

  resize();

  return {
    cells: () => ({ ...cells }),
    id: () => arrangementId(cells),
    isDragging: () => !!drag?.started,

    /** The frame as SHOOT sends it (the app's capture: no grid, cells, ring or tags), drawn into `out`. */
    snapshot(out) {
      finishTweens();
      if (!canvas.width) resize();
      out.width = canvas.width;
      out.height = canvas.height;
      stage.setChrome(false);
      stage.setCells(0, null);
      stage.render();
      out.getContext("2d").drawImage(canvas, 0, 0);
      stage.setChrome(true);
      if (drag?.started) stage.setCells(1, cellWorld(drag.name, drag.target));
      invalidate();
      return out;
    },

    /** The shutter: a short flash on the frame (none under reduced motion). */
    flash() {
      if (reducedMotion()) return;
      flashEl.classList.remove("is-on");
      void flashEl.offsetWidth;
      flashEl.classList.add("is-on");
    },
  };
}
