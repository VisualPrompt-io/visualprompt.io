// The stage in three.js: renderer, camera, light, floor, props, selection ring. Mirrors the app's
// viewport (demo/src/editor/scene/SceneSetup.ts, GroundPlane.ts, Grid.ts, DragSystem.ts rings):
// cream background, ambient + hemisphere + one shadow-casting key light, shadows on an invisible
// ground, orange selection ring on the floor. No post-processing; like the app's composer, the
// frame is written without output encoding.
import {
  AmbientLight,
  Box3,
  DirectionalLight,
  HemisphereLight,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  PCFSoftShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Raycaster,
  RingGeometry,
  Scene,
  ShadowMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  DoubleSide,
} from "three";
import { CAMERA, CELL_SIZE, COLS, ROWS, OBJECTS } from "./config.js";
import { createFloorLines, screenColor } from "./floor.js";
import { PROP_BUILDERS } from "./props.js";

// Token values (site/css/tokens.css). The stage is drawn in these exact colours.
const STAGE = 0xfffef9;
const STAGE_GRID = 0xf5d3aa;
const STAGE_INK = 0x121110;
const ACCENT = 0xff5f1f;

const SCRATCH = new Vector3();
const NDC = new Vector2();
const FLOOR = new Plane(new Vector3(0, 1, 0), 0);

export function createStageScene(canvas, { preserveDrawingBuffer = false, context } = {}) {
  const renderer = new WebGLRenderer({
    canvas,
    context,
    antialias: true,
    alpha: false,
    preserveDrawingBuffer,
    powerPreference: "low-power",
  });
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  const scene = new Scene();
  scene.background = screenColor(STAGE);

  const camera = new PerspectiveCamera(CAMERA.fovDeg, 16 / 9, CAMERA.near, CAMERA.far);
  camera.position.set(CAMERA.position.x, CAMERA.position.y, CAMERA.position.z);
  camera.lookAt(CAMERA.pivot.x, CAMERA.pivot.y, CAMERA.pivot.z);
  camera.updateMatrixWorld();

  // The app's lights (SceneSetup.ts): ambient, hemisphere and one shadow-casting key light. The key
  // is high and a little to the camera's right, so shadows are short, soft and stay with each prop.
  scene.add(new AmbientLight(0xffffff, 0.5));
  scene.add(new HemisphereLight(0xffffff, 0xdedcc8, 1.0));
  const key = new DirectionalLight(0xffffff, 1.2);
  key.position.set(14, 30, -3);
  key.castShadow = true;
  const sc = key.shadow.camera;
  sc.left = -5;
  sc.right = 5;
  sc.top = 5;
  sc.bottom = -5;
  sc.near = 20;
  sc.far = 60;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.01;
  scene.add(key);
  scene.add(key.target);

  // Shadows on an invisible ground (GroundPlane.ts): the cream is the background.
  const groundGeo = new PlaneGeometry(60, 60);
  groundGeo.rotateX(-Math.PI / 2);
  const shadowPlane = new Mesh(
    groundGeo,
    new ShadowMaterial({ opacity: 0.3, transparent: true, depthWrite: false })
  );
  shadowPlane.receiveShadow = true;
  shadowPlane.renderOrder = 1;
  scene.add(shadowPlane);

  const gridHalf = [(ROWS * CELL_SIZE) / 2, (COLS * CELL_SIZE) / 2];
  const lines = createFloorLines({
    spacing: CELL_SIZE / 2,
    gridHalf,
    cell: CELL_SIZE,
    line: STAGE_GRID,
    ink: STAGE_INK,
    accent: ACCENT,
  });
  const camDist = camera.position.distanceTo(new Vector3(CAMERA.pivot.x, 0, CAMERA.pivot.z));
  lines.uniforms.uFadeNear.value = camDist * 0.9;
  lines.uniforms.uFadeFar.value = camDist * 3.2;
  lines.mesh.position.y = 0.001;
  scene.add(lines.mesh);

  // Selection ring (DragSystem.ts makeRing): flat on the floor, signal orange.
  const ringMat = new MeshBasicMaterial({
    color: screenColor(ACCENT),
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: DoubleSide,
  });
  const ringGeo = new RingGeometry(0.84, 1, 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ring = new Mesh(ringGeo, ringMat);
  ring.renderOrder = 2;
  ring.visible = false;
  scene.add(ring);

  const props = {};
  for (const name of OBJECTS) {
    const built = PROP_BUILDERS[name]();
    built.group.name = name;
    scene.add(built.group);
    props[name] = built;
  }

  let selected = null;
  let chrome = true;
  let width = 1;
  let height = 1;

  function syncRing() {
    const p = selected && props[selected];
    ring.visible = chrome && !!p;
    if (!p) return;
    ring.position.set(p.group.position.x, 0.004, p.group.position.z);
    ring.scale.setScalar(p.ring);
  }

  const raycaster = new Raycaster();

  return {
    renderer,
    scene,
    camera,
    props,

    setPropPosition(name, x, z) {
      props[name].group.position.set(x, 0, z);
      if (name === selected) syncRing();
      renderer.shadowMap.needsUpdate = true;
    },

    setSelected(name) {
      selected = name;
      syncRing();
    },

    /** Cells overlay strength (0 hides it) and the highlighted target cell centre (or null). */
    setCells(strength, target) {
      lines.uniforms.uCells.value = strength;
      lines.uniforms.uTargetOn.value = target ? 1 : 0;
      if (target) lines.uniforms.uTarget.value.set(target[0], target[2]);
    },

    /** Editor chrome: grid lines, cells and ring. Off for a capture (the app hides them too). */
    setChrome(visible) {
      chrome = visible;
      lines.mesh.visible = visible;
      syncRing();
    },

    resize(w, h, pixelRatio) {
      width = Math.max(1, Math.round(w));
      height = Math.max(1, Math.round(h));
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      lines.uniforms.uPx.value = Math.max(1, pixelRatio * 0.85);
    },

    render() {
      renderer.render(scene, camera);
    },

    /** CSS pixels (from the canvas's top left) of a world point. */
    project(x, y, z, out = { x: 0, y: 0 }) {
      SCRATCH.set(x, y, z).project(camera);
      out.x = ((SCRATCH.x + 1) / 2) * width;
      out.y = ((1 - SCRATCH.y) / 2) * height;
      return out;
    },

    /** Where a canvas point (CSS px) meets the floor, or null above the horizon. */
    floorAt(px, py) {
      NDC.set((px / width) * 2 - 1, 1 - (py / height) * 2);
      raycaster.setFromCamera(NDC, camera);
      const hit = raycaster.ray.intersectPlane(FLOOR, new Vector3());
      if (!hit) return null;
      // Rays that only graze the floor far away are not a useful drop point.
      if (hit.distanceTo(camera.position) > 60) return null;
      return hit;
    },

    /** The prop under a canvas point (CSS px), or null. */
    pick(px, py) {
      NDC.set((px / width) * 2 - 1, 1 - (py / height) * 2);
      raycaster.setFromCamera(NDC, camera);
      const hits = raycaster.intersectObjects(
        OBJECTS.map((n) => props[n].group),
        true
      );
      for (const hit of hits) {
        for (let o = hit.object; o; o = o.parent) {
          if (OBJECTS.includes(o.name) && props[o.name]?.group === o) return o.name;
        }
      }
      return null;
    },

    /** Distance from the camera to a prop's foot, for stacking the handles. */
    depth(name) {
      return camera.position.distanceTo(props[name].group.position);
    },

    /** A prop's screen box in fractions of the frame: [x0, y0, x1, y1] (sceneLayout.ts). */
    screenBox(name) {
      camera.updateMatrixWorld();
      const group = props[name].group;
      group.updateWorldMatrix(true, true);
      const box = new Box3();
      group.traverse((o) => {
        if (o.isMesh) {
          if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
          box.union(new Box3().copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld));
        }
      });
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            SCRATCH.set(x, y, z).project(camera);
            const sx = (SCRATCH.x + 1) / 2;
            const sy = (1 - SCRATCH.y) / 2;
            x0 = Math.min(x0, sx);
            y0 = Math.min(y0, sy);
            x1 = Math.max(x1, sx);
            y1 = Math.max(y1, sy);
          }
        }
      }
      return [x0, y0, x1, y1].map((v) => Math.round(v * 10000) / 10000);
    },

    dispose() {
      renderer.dispose();
    },
  };
}
