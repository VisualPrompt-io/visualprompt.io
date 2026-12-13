// Test page for tools/stage/check-visibility.mjs (bundled on the fly, never shipped).
// For every arrangement: how much of each prop the camera sees (object-ID pass, the prop's pixels
// with the others in place ÷ its pixels alone), and whether props and their tags stay in frame.
import { Color, MeshBasicMaterial } from "three";
import { CAMERA, FRAME, OBJECTS, arrangementIds, propToWorld, parseArrangementId } from "../../src/stage/config.js";
import { createStageScene } from "../../src/stage/scene.js";

const W = 384;
const H = 216;
const canvas = document.createElement("canvas");
document.body.append(canvas);
const stage = createStageScene(canvas, { preserveDrawingBuffer: true });
stage.resize(W, H, 1);
const { renderer, scene, camera, props } = stage;
stage.setChrome(false);

const ID_COLOURS = { cat: [1, 0, 0], lamp: [0, 1, 0], sofa: [0, 0, 1] };
const idMats = {};
const realMats = new Map();
for (const name of OBJECTS) {
  const c = new Color();
  [c.r, c.g, c.b] = ID_COLOURS[name];
  idMats[name] = new MeshBasicMaterial({ color: c });
  props[name].group.traverse((o) => o.isMesh && realMats.set(o, o.material));
}

function idMode(on) {
  for (const name of OBJECTS) {
    props[name].group.traverse((o) => {
      if (o.isMesh) o.material = on ? idMats[name] : realMats.get(o);
    });
  }
  scene.background = on ? new Color(0, 0, 0) : stage.background;
  scene.children.forEach((o) => {
    if (o.isMesh && !OBJECTS.includes(o.name) && o.material?.isShadowMaterial) o.visible = !on;
  });
}

const px = new Uint8Array(W * H * 4);
function count() {
  renderer.render(scene, camera);
  const gl = renderer.getContext();
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const n = { cat: 0, lamp: 0, sofa: 0 };
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] > 160 && px[i + 1] < 90 && px[i + 2] < 90) n.cat++;
    else if (px[i + 1] > 160 && px[i] < 90 && px[i + 2] < 90) n.lamp++;
    else if (px[i + 2] > 160 && px[i] < 90 && px[i + 1] < 90) n.sofa++;
  }
  return n;
}

function setCamera(cam) {
  camera.position.set(cam.position.x, cam.position.y, cam.position.z);
  camera.lookAt(cam.pivot.x, cam.pivot.y, cam.pivot.z);
  camera.updateMatrixWorld();
}

window.evaluate = (cam = CAMERA, tagLift = 0.12) => {
  setCamera(cam);
  idMode(true);
  const rows = [];
  for (const id of arrangementIds()) {
    const cells = parseArrangementId(id);
    for (const name of OBJECTS) {
      const [x, , z] = propToWorld(name, cells[name]);
      stage.setPropPosition(name, x, z);
    }
    const all = count();
    const share = {};
    for (const name of OBJECTS) {
      for (const other of OBJECTS) props[other].group.visible = other === name;
      const alone = count()[name];
      share[name] = alone ? all[name] / alone : 0;
    }
    for (const name of OBJECTS) props[name].group.visible = true;
    // Framing: each prop's box and its tag anchor (a little above its top), in fractions of the frame.
    const frame = {};
    for (const name of OBJECTS) {
      const box = stage.screenBox(name);
      const g = props[name].group.position;
      const tag = stage.project(g.x, props[name].top + tagLift, g.z);
      frame[name] = { box, tagY: tag.y / H, tagX: tag.x / W };
    }
    rows.push({ id, share, frame });
  }
  idMode(false);
  return rows;
};

window.frameSize = { w: W, h: H, capture: FRAME };
window.ready = true;
