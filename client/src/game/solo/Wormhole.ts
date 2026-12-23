import {
  Constants,
  Effect,
  Mesh,
  MeshBuilder,
  ReflectionProbe,
  RenderTargetTexture,
  ShaderMaterial,
  TransformNode,
  Vector3,
  VertexData,
  type AbstractMesh,
  type Scene,
} from "@babylonjs/core";

/**
 * The hole the Solo mission's aliens come out of: a mass of black liquid that
 * hangs in the air, wet enough to mirror the base below it, and pulls the light
 * and the dust in around it.
 *
 * Three pieces, each one draw:
 *  - the BODY, a sphere whose surface heaves like tar while it is unstable and
 *    settles to a slow ripple once it is open. It reflects a cube map of the
 *    place it opened in, shot once, which is what makes it a thing that is there
 *    and not a decal;
 *  - the HALO, a camera-facing sheet behind it that darkens the sky and carries
 *    the thin bent ring of light and the smoke winding in;
 *  - the MOTES, dust lifted off the ground and drawn into orbit, moved entirely
 *    by the vertex shader.
 */

const NOISE = `
float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

const BODY_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float time;
uniform float chaos;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vDir;
varying float vSwell;
${NOISE}
float swell(vec3 p) {
  float slow = noise(p * 1.5 + vec3(0.0, time * 0.22, 0.0) + 0.9 * noise(p * 1.9 - time * 0.27)) - 0.5;
  float fast = noise(p * 3.4 + vec3(time * 0.7, -time * 0.45, time * 0.25)) - 0.5;
  float peak = smoothstep(0.45, 1.0, noise(p * 2.6 - vec3(time * 0.42)));
  float ripple = sin(noise(p * 1.8 + time * 0.10) * 26.0 - time * 1.3) * 0.010;
  return chaos * slow * 0.7 + chaos * chaos * (fast * 0.26 + peak * peak * 0.7) + ripple;
}
void main() {
  vec3 n = normalize(position);
  vec3 t = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0, 1, 0)) : cross(n, vec3(1, 0, 0)));
  vec3 b = cross(n, t);
  float s = swell(n);
  const float e = 0.035;
  vec3 p = n * (1.0 + s);
  vec3 pt = normalize(n + t * e); pt *= 1.0 + swell(pt);
  vec3 pb = normalize(n + b * e); pb *= 1.0 + swell(pb);
  vec3 bent = normalize(cross(pt - p, pb - p));
  if (dot(bent, n) < 0.0) bent = -bent;
  vec4 at = world * vec4(p, 1.0);
  vPos = at.xyz;
  vNormal = normalize(mat3(world) * bent);
  vDir = n;
  vSwell = s;
  gl_Position = viewProjection * at;
}
`;

const BODY_FRAGMENT = `
precision highp float;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vDir;
varying float vSwell;
uniform vec3 eye;
uniform vec3 sun;
uniform float time;
uniform float chaos;
uniform float surge;
uniform samplerCube surroundings;
${NOISE}
void main() {
  vec3 q = vDir * 9.0 + vec3(0.0, time * 0.35, 0.0);
  float r0 = noise(q);
  vec3 rough = vec3(noise(q + vec3(0.11, 0, 0)) - r0, noise(q + vec3(0, 0.11, 0)) - r0, noise(q + vec3(0, 0, 0.11)) - r0);
  vec3 n = normalize(vNormal - rough * 0.35);
  vec3 v = normalize(eye - vPos);
  float facing = max(dot(n, v), 0.0);
  float edge = pow(1.0 - facing, 4.0);
  // Oil-black: only what it mirrors shows, and mostly at grazing angles.
  vec3 r = reflect(-v, n);
  vec3 col = textureCube(surroundings, r).rgb * (0.16 + 1.3 * edge);
  // The wet shine: the sun drawn out along the folds, the base's lamps from below.
  float glint = max(dot(r, sun), 0.0);
  col += vec3(0.86, 0.92, 1.0) * (pow(glint, 90.0) * 1.5 + pow(glint, 9.0) * 0.10);
  col += vec3(1.0, 0.62, 0.30) * pow(max(-r.y, 0.0), 5.0) * 0.045;
  col += vec3(0.30, 0.38, 0.50) * pow(max(dot(r, normalize(vec3(-sun.x, 0.35, -sun.z))), 0.0), 6.0) * 0.12;
  // Depth: smoke turning somewhere inside, seen through the surface.
  vec3 inside = vDir * 2.4 - v * 0.9;
  float turn = time * 0.16 + length(inside.xz) * 1.3;
  inside.xz = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * inside.xz;
  float smoke = noise(inside * 1.5 + 2.0 * noise(inside * 2.3 + time * 0.1));
  col += vec3(0.020, 0.027, 0.036) * smoothstep(0.42, 0.95, smoke) * facing;
  // Threads of cold light that crawl over it, and flare as something comes through.
  float vein = 1.0 - abs(2.0 * noise(vDir * 3.1 + 1.3 * noise(vDir * 5.0 - time * 0.25) + vec3(0, 0, time * 0.18)) - 1.0);
  float lit = smoothstep(0.55, 0.95, noise(vDir * 1.6 + vec3(time * 0.6, 0, -time * 0.4)));
  vec3 thread = vec3(0.60, 0.76, 0.95) * (smoothstep(0.965, 1.0, vein) * 0.9 + smoothstep(0.86, 1.0, vein) * 0.10);
  col += thread * lit * (0.22 + 0.9 * chaos + 2.6 * surge);
  // Light dragged round the limb.
  col += vec3(0.62, 0.72, 0.86) * smoothstep(0.80, 1.0, 1.0 - facing) * (0.10 + 0.6 * surge);
  gl_FragColor = vec4(col, 1.0);
}
`;

const HALO_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUv;
void main() {
  vUv = (uv - 0.5) * 2.0;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

/** Half the halo sheet's width, in body radii. */
const HALO_REACH = 4;

const HALO_FRAGMENT = `
precision highp float;
varying vec2 vUv;
uniform float time;
uniform float chaos;
uniform float surge;
uniform float ring;
${NOISE}
void main() {
  float d = length(vUv);
  float r = d * ${HALO_REACH.toFixed(1)};
  vec2 dir = vUv / max(d, 1e-4);
  float fade = smoothstep(1.0, 0.55, d);
  // Smoke winding in: sampled along the direction, so there is no seam to hide.
  float wind = log(max(r, 0.05)) * 2.6 - time * 0.35;
  vec2 spun = mat2(cos(wind), -sin(wind), sin(wind), cos(wind)) * dir;
  float smoke = noise(vec3(spun * 2.2, log(max(r, 0.05)) * 3.0 + time * 0.5));
  smoke = smoothstep(0.35, 0.85, smoke + 0.25 * noise(vec3(spun * 6.0, r * 2.0 + time)));
  float dark = exp(-max(r - 0.9, 0.0) * 1.15) * (0.72 + 0.28 * smoke) + smoke * 0.34 * exp(-max(r - 1.0, 0.0) * 0.7);
  // The bent ring: thin, broken, brighter on one side, the way a lens gives it.
  float wobble = 1.07 + 0.10 * noise(vec3(dir * 1.7, time * 0.3)) + chaos * 0.35 * (noise(vec3(dir * 3.0, time)) - 0.4);
  float broken = smoothstep(0.38, 0.80, noise(vec3(dir * 1.6 + 4.0, time * 0.16)));
  float width = 0.010 + 0.022 * noise(vec3(dir * 5.0, time * 0.4));
  float arc = exp(-pow((r - wobble) / width, 2.0)) * (0.05 + 0.95 * broken);
  arc += 0.35 * exp(-pow((r - wobble - 0.10 - 0.06 * broken) / 0.012, 2.0)) * smoothstep(0.5, 0.9, noise(vec3(dir * 2.3 - 2.0, time * 0.2)));
  float glow = exp(-abs(r - wobble) * 6.0) * 0.07 * broken;
  // A shock running outward when something breaks the surface.
  float shock = ring > 0.0 && ring < 1.0 ? exp(-pow((r - 1.0 - ring * 3.0) / (0.05 + ring * 0.12), 2.0)) * (1.0 - ring) : 0.0;
  vec3 light = vec3(0.68, 0.79, 0.95) * (arc * (0.60 + 1.2 * surge) + glow * (1.0 + 4.0 * surge) + shock * 0.30);
  float alpha = clamp(dark, 0.0, 0.97) * fade;
  gl_FragColor = vec4(light * fade, alpha);
}
`;

const MOTE_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec4 color;
uniform mat4 view;
uniform mat4 viewProjection;
uniform vec3 centre;
uniform float time;
uniform float pull;
uniform float reach;
uniform float ground;
varying vec2 vCorner;
varying float vShade;
void main() {
  // color = four random numbers, one set per mote.
  float life = fract(time * (0.035 + 0.05 * color.y) + color.x);
  float turn = color.z * 6.2832 + life * (5.0 + 7.0 * color.y);
  float inward = 1.0 - life * life;
  vec3 at;
  if (color.w < 0.45) {
    // Off the ground: straight up at first, then swung in.
    float lift = smoothstep(0.0, 0.85, life);
    float wide = reach * mix(0.5 + 1.9 * color.y, 1.02, lift);
    at = centre + vec3(cos(turn) * wide, mix(ground - centre.y, (color.y - 0.5) * reach, lift), sin(turn) * wide);
  } else {
    float wide = reach * (1.02 + 2.8 * inward * color.y);
    float tilt = (color.w - 0.72) * 2.2;
    vec3 round = vec3(cos(turn), sin(turn) * sin(tilt), sin(turn) * cos(tilt));
    at = centre + round * wide;
  }
  float size = (0.04 + 0.10 * color.y * color.y) * (color.w < 0.45 ? 1.5 : 1.0);
  vec3 right = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 up = vec3(view[0][1], view[1][1], view[2][1]);
  at += (right * position.x + up * position.y) * size;
  vCorner = position.xy;
  vShade = smoothstep(0.0, 0.12, life) * smoothstep(1.0, 0.86, life) * pull;
  gl_Position = viewProjection * vec4(at, 1.0);
}
`;

const MOTE_FRAGMENT = `
precision highp float;
varying vec2 vCorner;
varying float vShade;
void main() {
  float a = smoothstep(1.0, 0.2, length(vCorner)) * vShade;
  gl_FragColor = vec4(vec3(0.56, 0.57, 0.58) * a, a * 0.85);
}
`;

let registered = false;
function registerShaders(): void {
  if (registered) return;
  registered = true;
  const store = Effect.ShadersStore;
  store["wormholeBodyVertexShader"] = BODY_VERTEX;
  store["wormholeBodyFragmentShader"] = BODY_FRAGMENT;
  store["wormholeHaloVertexShader"] = HALO_VERTEX;
  store["wormholeHaloFragmentShader"] = HALO_FRAGMENT;
  store["wormholeMotesVertexShader"] = MOTE_VERTEX;
  store["wormholeMotesFragmentShader"] = MOTE_FRAGMENT;
}

/** `stir`: a trembling knot of black. `open`: full size and settling. `swell`: forced wider. `shut`: gone. */
export type WormholeState = "stir" | "open" | "swell" | "shut";

/** Everything about the hole that moves, in one place and free of Babylon so the timing is testable. */
export interface WormholePose {
  /** Share of the full radius. */
  size: number;
  /** 0 = a calm sphere, 1 = boiling. */
  chaos: number;
  /** How hard it draws dust in. */
  pull: number;
  /** How much of the base's light it has swallowed, 0..1. */
  gloom: number;
}

/** Seconds the hole takes to tear open, and to fall shut. */
export const WORMHOLE_OPEN_SEC = 5;
export const WORMHOLE_SHUT_SEC = 3.2;
/** How wide it is forced for something too big for it, and how long that takes. */
const SWOLLEN = 1.75;
const SWELL_SEC = 6;
/** How restless the surface stays once it is open. */
const OPEN_CHAOS = 0.2;

const smooth = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/** The hole `sec` seconds after it was told to enter `state`; `from` is its size when it began to shut. */
export function wormholePose(state: WormholeState, sec: number, out: WormholePose, from = 1): WormholePose {
  if (state === "stir") {
    const grown = smooth(sec / 3);
    out.size = grown * (0.16 + 0.025 * Math.sin(sec * 7.3) + 0.02 * Math.sin(sec * 17));
    out.chaos = 1;
    out.pull = 0.5 * grown;
    out.gloom = 0.35 * grown;
  } else if (state === "open") {
    const t = sec / WORMHOLE_OPEN_SEC;
    // Swells past its size and sinks back, like a held breath let go.
    out.size = 0.16 + 0.84 * smooth(t) + 0.12 * Math.sin(Math.PI * Math.min(1, Math.max(0, t - 0.55) / 0.9));
    out.chaos = 1 - (1 - OPEN_CHAOS) * smooth((sec - 1.5) / 5.5);
    out.pull = 0.5 + 0.5 * smooth(t);
    out.gloom = 0.35 + 0.65 * smooth(t);
  } else if (state === "swell") {
    const t = sec / SWELL_SEC;
    const strain = smooth(t) * Math.max(0, 1 - Math.max(0, sec - SWELL_SEC) / 6);
    out.size = 1 + (SWOLLEN - 1) * smooth(t) + 0.03 * strain * Math.sin(sec * 11);
    out.chaos = OPEN_CHAOS + (0.75 - OPEN_CHAOS) * strain;
    out.pull = 1;
    out.gloom = 1;
  } else {
    const t = Math.min(1, sec / WORMHOLE_SHUT_SEC);
    // It fights, then it is gone all at once.
    out.size = t >= 1 ? 0 : from * (1 + 0.1 * Math.sin(sec * 9) * t) * (1 - t ** 5);
    out.chaos = OPEN_CHAOS + (1 - OPEN_CHAOS) * smooth(t * 1.6);
    out.pull = 1 - t;
    out.gloom = 1 - smooth((sec - WORMHOLE_SHUT_SEC * 0.8) / 2.5);
  }
  return out;
}

export interface WormholeOptions {
  /** Centre, in world units. */
  position: { x: number; y: number; z: number };
  radius: number;
  /** Height the lifted dust starts from. */
  groundY: number;
  /** Unit vector toward the sun, for the shine on it. */
  sun: { x: number; y: number; z: number };
  /** Dust motes to draw; 0 draws none. */
  motes?: number;
  /** Subdivisions of the surface: 40 on a desktop, fewer on a phone. */
  detail?: number;
}

/** How long a surge (something coming through) stays lit, and its ring takes to run out. */
const SURGE_SEC = 1.6;
const RING_SEC = 1.9;

export class Wormhole {
  readonly root: TransformNode;
  /** Current pose, refreshed by {@link update}. */
  readonly pose: WormholePose = { size: 0, chaos: 1, pull: 0, gloom: 0 };
  private readonly body: Mesh;
  private readonly halo: Mesh;
  private readonly motes: Mesh | null;
  private readonly bodyMaterial: ShaderMaterial;
  private readonly haloMaterial: ShaderMaterial;
  private readonly moteMaterial: ShaderMaterial | null = null;
  private readonly probe: ReflectionProbe;
  private state: WormholeState | null = null;
  private sec = 0;
  private time = 0;
  private sinceSurge = Infinity;
  private shutFrom = 1;

  constructor(private readonly scene: Scene, private readonly options: WormholeOptions) {
    registerShaders();
    const { x, y, z } = options.position;
    this.root = new TransformNode("wormhole", scene);
    this.root.position.set(x, y, z);

    this.probe = new ReflectionProbe("wormhole.surroundings", 128, scene, true, true);
    this.probe.position = this.root.position;
    this.probe.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;

    this.body = MeshBuilder.CreateIcoSphere("wormhole.body", { radius: 1, subdivisions: options.detail ?? 40, flat: false }, scene);
    this.bodyMaterial = new ShaderMaterial("wormhole.body", scene, "wormholeBody", {
      attributes: ["position"],
      uniforms: ["world", "viewProjection", "time", "chaos", "surge", "eye", "sun"],
      samplers: ["surroundings"],
    });
    this.bodyMaterial.setTexture("surroundings", this.probe.cubeTexture);
    this.bodyMaterial.setVector3("sun", new Vector3(options.sun.x, options.sun.y, options.sun.z).normalize());
    this.body.material = this.bodyMaterial;
    // The surface is displaced in the shader, so its real extent is wider than its box.
    this.body.alwaysSelectAsActiveMesh = true;

    this.halo = MeshBuilder.CreatePlane("wormhole.halo", { size: HALO_REACH * 2 }, scene);
    this.halo.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.haloMaterial = new ShaderMaterial("wormhole.halo", scene, "wormholeHalo", {
      attributes: ["position", "uv"],
      uniforms: ["worldViewProjection", "time", "chaos", "surge", "ring"],
      needAlphaBlending: true,
    });
    // Premultiplied: black smoke covers what is behind it, the ring adds to it.
    this.haloMaterial.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    this.haloMaterial.backFaceCulling = false;
    this.haloMaterial.disableDepthWrite = true;
    this.halo.material = this.haloMaterial;

    for (const mesh of [this.body, this.halo]) {
      mesh.parent = this.root;
      mesh.isPickable = false;
      mesh.applyFog = false;
    }

    const count = options.motes ?? 0;
    this.motes = count > 0 ? moteCloud(scene, count) : null;
    if (this.motes) {
      this.moteMaterial = new ShaderMaterial("wormhole.motes", scene, "wormholeMotes", {
        attributes: ["position", "color"],
        uniforms: ["view", "viewProjection", "centre", "time", "pull", "reach", "ground"],
        needAlphaBlending: true,
      });
      this.moteMaterial.alphaMode = Constants.ALPHA_PREMULTIPLIED;
      this.moteMaterial.backFaceCulling = false;
      this.moteMaterial.disableDepthWrite = true;
      this.moteMaterial.setVector3("centre", this.root.position);
      this.moteMaterial.setFloat("ground", options.groundY);
      this.motes.material = this.moteMaterial;
    }
    this.show(false);
  }

  /** Begin a change of state; `settled` jumps to how it looks once the change is long over. */
  enter(state: WormholeState, settled = false): void {
    if (!this.state && state !== "shut") this.photograph();
    if (state === "shut") this.shutFrom = this.pose.size || 1;
    this.state = state;
    this.sec = settled ? 60 : 0;
    if (!settled && state !== "stir") this.surge();
  }

  /** Something breaks the surface: the threads flare and a ring runs outward. */
  surge(): void {
    this.sinceSurge = 0;
  }

  /** Advance and pose. `eye` is the camera's position. */
  update(dtMs: number, eye: Vector3): void {
    if (!this.state) return;
    const dt = dtMs / 1000;
    this.sec += dt;
    this.time += dt;
    this.sinceSurge += dt;
    const pose = wormholePose(this.state, this.sec, this.pose, this.shutFrom);
    const visible = pose.size > 0.002;
    this.show(visible);
    if (!visible) return;
    const radius = pose.size * this.options.radius;
    this.body.scaling.setAll(radius);
    this.halo.scaling.setAll(radius);
    const surge = Math.max(0, 1 - this.sinceSurge / SURGE_SEC) ** 2;
    for (const material of [this.bodyMaterial, this.haloMaterial]) {
      material.setFloat("time", this.time);
      material.setFloat("chaos", pose.chaos);
      material.setFloat("surge", surge);
    }
    this.bodyMaterial.setVector3("eye", eye);
    this.haloMaterial.setFloat("ring", this.sinceSurge / RING_SEC);
    this.moteMaterial?.setFloat("time", this.time);
    this.moteMaterial?.setFloat("pull", pose.pull);
    this.moteMaterial?.setFloat("reach", this.options.radius * Math.max(0.35, pose.size));
  }

  private show(visible: boolean): void {
    this.body.setEnabled(visible);
    this.halo.setEnabled(visible);
    this.motes?.setEnabled(visible);
  }

  /** Shoot the cube map the surface mirrors: the place as it is, without the hole in it. */
  private photograph(): void {
    const own = new Set<AbstractMesh>([this.body, this.halo]);
    if (this.motes) own.add(this.motes);
    this.probe.renderList?.push(...this.scene.meshes.filter((mesh) => mesh.isEnabled() && !own.has(mesh)));
  }

  dispose(): void {
    for (const mesh of [this.body, this.halo, this.motes]) mesh?.dispose(false, true);
    this.probe.dispose();
    this.root.dispose();
  }
}

/** `count` quads, each vertex carrying its own corner and its mote's four random numbers. */
function moteCloud(scene: Scene, count: number): Mesh {
  const positions = new Float32Array(count * 12);
  const colors = new Float32Array(count * 16);
  const indices = new Uint16Array(count * 6);
  for (let i = 0; i < count; i++) {
    const seed = [Math.random(), Math.random(), Math.random(), Math.random()];
    [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0].forEach((v, k) => (positions[i * 12 + k] = v));
    for (let k = 0; k < 16; k++) colors[i * 16 + k] = seed[k % 4]!;
    [0, 1, 2, 0, 2, 3].forEach((v, k) => (indices[i * 6 + k] = i * 4 + v));
  }
  const data = new VertexData();
  data.positions = positions;
  data.colors = colors;
  data.indices = indices;
  const mesh = new Mesh("wormhole.motes", scene);
  data.applyToMesh(mesh);
  mesh.isPickable = false;
  // Placed by the shader, nowhere near where its vertices claim to be.
  mesh.alwaysSelectAsActiveMesh = true;
  return mesh;
}
