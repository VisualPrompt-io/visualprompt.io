// Capture mode (`/?capture=<arrangementId>`): the frame the takes pipeline photographs, the
// equivalent of the app's viewport capture (demo/src/editor/viewportCapture.ts). Only the stage,
// FRAME.width × FRAME.height CSS px at pixel ratio 1, with the editor chrome hidden as the app
// hides it for a take (mountEditor.ts): no grid lines, cells, ring, tags or hint.
import { CAMERA, CAPTURE_READY_ATTR, FRAME, OBJECTS, parseArrangementId, propToWorld } from "./config.js";
import { createStageScene } from "./scene.js";

/** Measured layout and camera for a take request: the app's SceneCameraPayload and layout boxes. */
export function describeCapture(stage, id, cells) {
  return {
    id,
    camera: {
      cameraPosition: { ...CAMERA.position },
      pivot: { ...CAMERA.pivot },
      isometric: false,
      fovDeg: CAMERA.fovDeg,
      viewport: { width: FRAME.width, height: FRAME.height },
    },
    layout: OBJECTS.map((object) => ({
      object,
      cell: cells[object],
      world: propToWorld(object, cells[object]),
      box: stage.screenBox(object),
    })),
  };
}

export function runCapture(id) {
  const root = document.documentElement;
  const cells = parseArrangementId(id);
  if (!cells) {
    root.dataset.stageError = "invalid-arrangement";
    return;
  }

  for (const el of document.body.children) el.style.display = "none";
  root.classList.add("stage-capture");
  Object.assign(document.body.style, { margin: "0", overflow: "hidden", background: "#fffef9" });

  const canvas = document.createElement("canvas");
  canvas.className = "stage-capture-canvas";
  canvas.width = FRAME.width;
  canvas.height = FRAME.height;
  Object.assign(canvas.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: `${FRAME.width}px`,
    height: `${FRAME.height}px`,
    display: "block",
  });
  document.body.append(canvas);

  let stage;
  try {
    stage = createStageScene(canvas, { preserveDrawingBuffer: true });
  } catch {
    root.dataset.stageError = "no-webgl";
    return;
  }
  stage.resize(FRAME.width, FRAME.height, 1);
  stage.setChrome(false);
  for (const name of OBJECTS) {
    const [x, , z] = propToWorld(name, cells[name]);
    stage.setPropPosition(name, x, z);
  }
  stage.render();

  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      window.__stageCapture = describeCapture(stage, id, cells);
      root.dataset[CAPTURE_READY_ATTR] = "1";
    })
  );
}
