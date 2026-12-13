// Blockout props: a few matte primitives each, no textures. Built facing the camera (+X).
// None of them is orange: orange is the selection.
//
// Colours are linear albedos. The stage writes the frame without output encoding (like the app's
// composer), so what shows on screen is roughly albedo × light; the values are picked for that.
import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  SphereGeometry,
  Vector2,
} from "three";

const lin = (r, g, b) => {
  const c = new Color();
  c.r = r;
  c.g = g;
  c.b = b;
  return c;
};

function matte(albedo, extra) {
  return new MeshStandardMaterial({ color: albedo, roughness: 0.85, metalness: 0, ...extra });
}

function part(geometry, material, x, y, z) {
  const m = new Mesh(geometry, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** Sofa: seat, back and two arms, bottle green. 1.45 m wide, 0.82 m deep. */
function buildSofa() {
  const g = new Group();
  const green = matte(lin(0.2, 0.5, 0.33));
  const W = 1.45;
  const D = 0.82;
  const armW = 0.18;
  const backD = 0.22;
  const seatW = W - 2 * armW;
  const seatD = D - backD;
  const seatH = 0.4;
  g.add(part(new BoxGeometry(seatD, seatH, seatW), green, D / 2 - seatD / 2, seatH / 2, 0));
  g.add(part(new BoxGeometry(backD, 0.66, W), green, -D / 2 + backD / 2, 0.33, 0));
  const armH = 0.54;
  for (const s of [1, -1]) {
    g.add(part(new BoxGeometry(D, armH, armW), green, 0, armH / 2, s * (W / 2 - armW / 2)));
  }
  return { group: g, top: 0.66, ring: 0.9 };
}

/** Floor lamp: base disc, thin graphite pole, glowing shade. 1.45 m tall. */
function buildLamp() {
  const g = new Group();
  const graphite = matte(lin(0.3, 0.29, 0.27), { roughness: 0.6 });
  g.add(part(new CylinderGeometry(0.16, 0.18, 0.04, 40), graphite, 0, 0.02, 0));
  g.add(part(new CylinderGeometry(0.022, 0.022, 1.16, 12), graphite, 0, 0.62, 0));
  const shade = part(
    new CylinderGeometry(0.11, 0.19, 0.27, 40),
    matte(lin(0.45, 0.42, 0.36), { emissive: lin(0.72, 0.6, 0.42), emissiveIntensity: 1, roughness: 1 }),
    0,
    1.315,
    0
  );
  // A lit shade casts no hard shadow of its own; the pole and base keep the lamp on the floor.
  shade.castShadow = false;
  g.add(shade);
  // The lamp is on: a soft warm light under the shade. The floor is unlit (the cream is the
  // background), so it only warms the props near it.
  const light = new PointLight(lin(1, 0.78, 0.52), 1.3, 4.5, 2);
  light.position.set(0, 1.2, 0);
  g.add(light);
  return { group: g, top: 1.45, ring: 0.34 };
}

/** Cat, sitting, turned a little to the camera's left: body, head, two ear cones, tail. Warm grey. */
function buildCat() {
  const outer = new Group();
  const g = new Group();
  const grey = matte(lin(0.6, 0.55, 0.49));
  // Built facing local +X. A pear-shaped body: wide haunches, narrow chest and neck.
  const profile = [
    [0, 0],
    [0.12, 0],
    [0.158, 0.04],
    [0.168, 0.11],
    [0.15, 0.2],
    [0.112, 0.28],
    [0.078, 0.34],
    [0, 0.37],
  ].map(([r, y]) => new Vector2(r, y));
  const body = part(new LatheGeometry(profile, 40), grey, -0.01, 0, 0);
  body.rotation.z = -0.1;
  g.add(body);
  const head = part(new SphereGeometry(0.1, 32, 20), grey, 0.05, 0.43, 0);
  head.scale.set(1.05, 0.95, 1.08);
  g.add(head);
  for (const s of [1, -1]) {
    const ear = part(new ConeGeometry(0.04, 0.1, 20), grey, 0.045, 0.53, s * 0.056);
    ear.rotation.x = s * 0.3;
    g.add(ear);
  }
  // The tail curls round the front of the body on the floor.
  const tail = part(new CapsuleGeometry(0.027, 0.24, 6, 12), grey, 0.13, 0.028, -0.06);
  tail.rotation.x = Math.PI / 2;
  tail.rotation.z = -0.45;
  g.add(tail);
  // Facing the camera, turned about 25° to its left (toward the middle of the stage).
  g.rotation.y = -1.1;
  outer.add(g);
  return { group: outer, top: 0.58, ring: 0.34 };
}

export const PROP_BUILDERS = { cat: buildCat, lamp: buildLamp, sofa: buildSofa };
