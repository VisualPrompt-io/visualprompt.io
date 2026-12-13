// Entry of js/stage.js: the hero stage, or (with ?capture=<id>) the bare frame for the takes pipeline.
import { CAPTURE_PARAM, DEFAULT_ARRANGEMENT } from "./config.js";
import { runCapture } from "./capture.js";
import { mountShoot } from "./shoot.js";
import { mountStage } from "./view.js";

const NO_WEBGL = "Your browser can’t show the 3D stage, so here is a still of it.";

const params = new URLSearchParams(location.search);
if (params.has(CAPTURE_PARAM)) {
  runCapture(params.get(CAPTURE_PARAM) ?? "");
} else {
  init();
}

function init() {
  const block = document.querySelector("[data-stage]");
  if (!block) return;
  const view = block.querySelector("[data-stage-view]");
  const live = block.querySelector("[data-stage-live]");

  // Polite announcements; a repeated message still gets read (it alternates a trailing space).
  let flip = false;
  const announce = (text) => {
    flip = !flip;
    live.textContent = flip ? text : `${text} `;
  };

  const stage = mountStage(view, { cells: { ...DEFAULT_ARRANGEMENT }, announce });
  if (!stage) {
    block.classList.add("is-still");
    const line = document.createElement("p");
    line.className = "stage-nogl";
    line.textContent = NO_WEBGL;
    view.append(line);
  }
  mountShoot(block, { stage });
}
