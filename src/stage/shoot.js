// The dock's SHOOT key and the take frame. A take shot in advance for the current arrangement
// (takes/manifest.json) shows after a short shutter and roll, like the app's key. Without one
// (before the takes exist) the take frame shows what SHOOT sends in the app instead.
import {
  CAMERA_WORDS,
  DEFAULT_ARRANGEMENT,
  DEFAULT_ID,
  LENS_MM,
  MANIFEST_URL,
  OBJECTS,
  SHOT,
  STYLE,
  arrangementIds,
  describeCell,
  parseArrangementId,
} from "./config.js";
import { placeWords, reducedMotion } from "./view.js";

const ROLL_MS = 600;
const KEEP = 3; // takes kept as thumbnails
const REVEAL_MARGIN = 16; // px kept between the revealed result and the window's edge

const CREDIT = "Shot in advance with VisualPrompt from exactly this stage. Unedited.";
const NOTE = "Every arrangement of this stage was shot in advance, so SHOOT is instant here. In the app a take takes under a minute.";
const CLOSING = "This page doesn’t call the AI. In the app, SHOOT turns exactly this into a picture in under a minute.";
// When only some arrangements have a take, say why this one has none.
const CLOSING_PARTIAL = "This arrangement wasn’t shot in advance, and this page doesn’t call the AI. In the app, SHOOT turns exactly this into a picture in under a minute.";

/** The manifest's takes, keyed by arrangement id; {} when there are none or it can't be read. */
export async function loadTakes() {
  try {
    const res = await fetch(MANIFEST_URL, { credentials: "same-origin" });
    if (!res.ok) return {};
    const data = await res.json();
    const takes = {};
    for (const [id, t] of Object.entries(data?.takes ?? {})) {
      if (!parseArrangementId(id) || typeof t?.src !== "string" || !/^\/takes\/[\w.-]+$/.test(t.src)) continue;
      takes[id] = { src: t.src };
    }
    return takes;
  } catch {
    return {};
  }
}

const standWords = (cells) => OBJECTS.map((o) => `${o} · ${describeCell(cells[o])}`).join(", ");
const sceneWords = (cells) => {
  const [a, b, c] = OBJECTS.map((o) => `the ${o} ${placeWords(cells[o])}`);
  return `${a}, ${b} and ${c}`;
};

function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

/** The list of what a take request carries (verified against the app's generate-scene function). */
function sendsList(cells) {
  const dl = node("dl", "stage-sends");
  const rows = [
    ["Frame", "The still above: the view through the camera, without the grid"],
    ["Where things stand", standWords(cells)],
    ["Camera", `${LENS_MM} mm · ${CAMERA_WORDS}`],
    ["Shot", SHOT, "prompt-text"],
    ["Style", STYLE.label],
    ["Objects", "What each one is, with a reference picture of it"],
  ];
  for (const [term, value, cls] of rows) dl.append(node("dt", "", term), node("dd", cls ?? "", value));
  return dl;
}

export function mountShoot(block, { stage }) {
  const key = block.querySelector("[data-shoot]");
  const sub = block.querySelector("[data-shoot-sub]");
  const fill = block.querySelector(".stage-shoot-fill");
  const matte = block.querySelector("[data-take]");
  const frame = block.querySelector("[data-take-frame]");
  const empty = block.querySelector("[data-take-empty]");
  const note = block.querySelector("[data-take-note]");
  const slate = block.querySelector("[data-take-slate]");
  const notes = block.querySelector("[data-notes]");
  if (!key || !frame || !slate || !notes) return;
  // What the page shows without JavaScript is rebuilt from here on.
  for (const n of block.querySelectorAll(".stage-nojs")) n.remove();

  let takes = {};
  let covered = false;
  let next = 1;
  let busy = false;
  const history = [];
  const cache = new Map();
  let title = null;
  let thumbs = null;
  let media = null;

  const currentCells = () => (stage ? stage.cells() : { ...DEFAULT_ARRANGEMENT });
  const currentId = () => (stage ? stage.id() : DEFAULT_ID);

  const ready = loadTakes().then((t) => {
    takes = t;
    covered = Object.keys(t).length > 0 && [...arrangementIds()].every((id) => t[id]);
    if (covered && note) note.hidden = false;
  });

  // Decode a take before it is needed: on pointerdown or focus of the key.
  function preload(src) {
    if (!cache.has(src)) {
      const img = new Image();
      img.decoding = "async";
      img.src = src;
      const p = img.decode().then(() => img);
      p.catch(() => cache.delete(src));
      cache.set(src, p);
      if (cache.size > 8) cache.delete(cache.keys().next().value);
    }
    return cache.get(src);
  }
  const warm = () => {
    const t = takes[currentId()];
    if (t) preload(t.src);
  };
  key.addEventListener("pointerdown", warm);
  key.addEventListener("focus", warm);

  function setTitle(text) {
    if (!title) {
      title = node("h2", "stage-take-title hw");
      title.tabIndex = -1;
      slate.prepend(title);
    }
    title.textContent = text;
  }

  function setMedia(next) {
    if (media) media.remove();
    media = next;
    if (empty) empty.hidden = true;
    frame.append(media);
  }

  // After a press: keyboard users get focus on the result's heading; everyone gets it in view:
  // the take frame and the notes under it when both fit, else the take frame from its top. (On
  // phones the take sits under the dock and the notes under the take, below the fold.)
  function reveal(keyboard) {
    if (keyboard) title.focus({ preventScroll: true });
    const m = matte.getBoundingClientRect();
    const n = notes.getBoundingClientRect();
    const top = Math.min(m.top, n.top) - REVEAL_MARGIN;
    const bottom = Math.max(m.bottom, n.bottom) + REVEAL_MARGIN;
    const vh = window.innerHeight;
    let dy = 0;
    if (bottom - top > vh) dy = m.top - REVEAL_MARGIN;
    else if (top < 0) dy = top;
    else if (bottom > vh) dy = bottom - vh;
    if (Math.abs(dy) >= 1) window.scrollBy({ top: dy, behavior: reducedMotion() ? "auto" : "smooth" });
  }

  function renderThumbs(current) {
    if (!thumbs) {
      thumbs = node("ul", "stage-thumbs");
      thumbs.setAttribute("aria-label", "Recent takes");
      slate.append(thumbs);
    }
    thumbs.replaceChildren(
      ...history.map((take) => {
        const li = node("li");
        const b = node("button", "stage-thumb");
        b.type = "button";
        b.setAttribute("aria-label", `Show take ${take.n}`);
        b.setAttribute("aria-pressed", String(take === current));
        const img = node("img");
        img.src = take.src;
        img.alt = "";
        img.width = 64;
        img.height = 36;
        b.append(img);
        b.addEventListener("click", (e) => showTake(take, e.detail === 0));
        li.append(b);
        return li;
      })
    );
  }

  function showTake(take, keyboard) {
    const img = node("img", "stage-take-media");
    img.src = take.src;
    img.width = 1280;
    img.height = 720;
    img.alt = `Take ${take.n}, ${STYLE.label}: the picture VisualPrompt made from this stage, with ${sceneWords(take.cells)}.`;
    setMedia(img);
    setTitle(`Take ${take.n} · ${STYLE.label}`);
    renderThumbs(take);
    const parts = [node("p", "stage-credit", CREDIT)];
    if (covered) parts.push(node("p", "stage-note", NOTE));
    notes.replaceChildren(...parts);
    reveal(keyboard);
  }

  function showSends(cells, keyboard) {
    let still;
    const alt = `The frame SHOOT sends: the stage without its grid, with ${sceneWords(cells)}.`;
    if (stage) {
      still = node("canvas", "stage-take-media");
      still.setAttribute("role", "img");
      still.setAttribute("aria-label", alt);
      stage.snapshot(still);
    } else {
      // No WebGL: the default arrangement, as captured.
      still = node("img", "stage-take-media");
      still.src = "/img/stage-frame-default-768.webp";
      still.srcset = "/img/stage-frame-default-768.webp 768w, /img/stage-frame-default-1536.webp 1536w";
      still.sizes = "(min-width: 1024px) 500px, 100vw";
      still.width = 1536;
      still.height = 864;
      still.alt = alt;
    }
    setMedia(still);
    setTitle("What SHOOT sends");
    if (thumbs) for (const b of thumbs.querySelectorAll("button")) b.setAttribute("aria-pressed", "false");
    const closing = Object.keys(takes).length > 0 ? CLOSING_PARTIAL : CLOSING;
    notes.replaceChildren(sendsList(cells), node("p", "stage-closing", closing));
    reveal(keyboard);
  }

  function roll() {
    key.classList.add("is-rolling");
    fill.style.transition = "none";
    fill.style.transform = "scaleX(0)";
    void fill.offsetWidth;
    fill.style.transition = `transform ${ROLL_MS}ms linear`;
    fill.style.transform = "scaleX(1)";
    return new Promise((resolve) => setTimeout(resolve, ROLL_MS));
  }

  key.addEventListener("click", async (e) => {
    if (busy || stage?.isDragging()) return;
    const keyboard = e.detail === 0;
    busy = true;
    key.setAttribute("aria-disabled", "true");
    const n = next++;
    sub.textContent = `Take ${next}`;
    const cells = currentCells();
    const id = currentId();
    stage?.flash();
    await ready;
    const t = takes[id];
    let img = null;
    if (t) {
      const shown = preload(t.src);
      const rolled = reducedMotion() ? null : roll();
      try {
        [img] = await Promise.all([shown, rolled]);
      } catch {
        await rolled;
        img = null;
      }
    }
    key.classList.remove("is-rolling");
    fill.removeAttribute("style");
    key.removeAttribute("aria-disabled");
    busy = false;
    if (img) {
      const take = { n, id, cells, src: t.src };
      history.push(take);
      if (history.length > KEEP) history.shift();
      showTake(take, keyboard);
    } else {
      showSends(cells, keyboard);
    }
  });
}
