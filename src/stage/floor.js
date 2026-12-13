// The floor's lines: the fine grid that fades into the cream far away (like the app's stage), and
// the cells, which show only while something is dragged. One plane, one draw call. The cream itself
// is the scene background; shadows land on a separate ShadowMaterial plane, as in the app.
import { Color, Mesh, PlaneGeometry, ShaderMaterial, Vector2 } from "three";

const vertexShader = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 uLine;
uniform vec3 uInk;
uniform vec3 uAccent;
uniform float uSpacing;
uniform float uPx;
uniform float uFadeNear;
uniform float uFadeFar;
uniform vec2 uGridHalf;
uniform float uCell;
uniform float uCells;
uniform vec2 uTarget;
uniform float uTargetOn;
varying vec3 vWorld;

// Coverage of a line of width px (screen pixels) at the integer values of coord.
float lineCoverage(vec2 coord, float px) {
  vec2 w = max(fwidth(coord), vec2(1e-5));
  vec2 d = abs(fract(coord + 0.5) - 0.5) / w;
  vec2 cov = clamp(px * 0.5 + 0.5 - d, 0.0, 1.0);
  return max(cov.x, cov.y);
}

void over(inout vec4 dst, vec3 src, float a) {
  float outA = a + dst.a * (1.0 - a);
  vec3 outC = (src * a + dst.rgb * dst.a * (1.0 - a)) / max(outA, 1e-5);
  dst = vec4(outC, outA);
}

void main() {
  vec4 col = vec4(uLine, 0.0);
  float dist = distance(vWorld, cameraPosition);
  float fade = 1.0 - smoothstep(uFadeNear, uFadeFar, dist);
  vec2 coord = vWorld.xz / uSpacing;
  // Thin out where the lines crowd together, so the distance dissolves instead of shimmering.
  float density = max(fwidth(coord).x, fwidth(coord).y);
  float thin = 1.0 - smoothstep(0.18, 0.45, density);
  over(col, uLine, lineCoverage(coord, uPx) * fade * thin * 0.55);

  if (uCells > 0.0) {
    vec2 g = (vWorld.xz + uGridHalf) / uCell;
    vec2 inside = step(vec2(-0.02), g) * step(g, 2.0 * uGridHalf / uCell + 0.02);
    float inGrid = inside.x * inside.y;
    over(col, uInk, lineCoverage(g, uPx * 1.25) * inGrid * 0.28 * uCells);
    if (uTargetOn > 0.5) {
      vec2 d = abs(vWorld.xz - uTarget) / (uCell * 0.5);
      float inCell = step(max(d.x, d.y), 1.0);
      over(col, uAccent, inCell * 0.16 * uCells);
      vec2 t = (vWorld.xz - uTarget) / uCell + 0.5;
      over(col, uAccent, lineCoverage(t, uPx * 2.0) * inCell * 0.95 * uCells);
    }
  }
  gl_FragColor = col;
}
`;

/** sRGB hex as the value written to the screen (the stage renders without output encoding, as the app does). */
export function screenColor(hex) {
  const c = new Color();
  c.r = ((hex >> 16) & 255) / 255;
  c.g = ((hex >> 8) & 255) / 255;
  c.b = (hex & 255) / 255;
  return c;
}

export function createFloorLines({ spacing, gridHalf, cell, line, ink, accent }) {
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uLine: { value: screenColor(line) },
      uInk: { value: screenColor(ink) },
      uAccent: { value: screenColor(accent) },
      uSpacing: { value: spacing },
      uPx: { value: 1 },
      uFadeNear: { value: 4 },
      uFadeFar: { value: 20 },
      uGridHalf: { value: new Vector2(gridHalf[0], gridHalf[1]) },
      uCell: { value: cell },
      uCells: { value: 0 },
      uTarget: { value: new Vector2() },
      uTargetOn: { value: 0 },
    },
  });
  const geometry = new PlaneGeometry(120, 120);
  geometry.rotateX(-Math.PI / 2);
  const mesh = new Mesh(geometry, material);
  mesh.renderOrder = 0;
  return { mesh, uniforms: material.uniforms };
}
