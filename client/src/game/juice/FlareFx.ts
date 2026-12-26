import { Constants, Effect, GlowLayer, Mesh, ShaderMaterial, Vector3, Vector4, VertexData, type Scene } from "@babylonjs/core";
import type { ParticleQuality } from "./ExplosionFx.js";

/**
 * A countermeasure as it looks: a salvo of magnesium flares thrown out to both
 * sides of the ship, each with its trail of smoke, and a small cloud where they
 * left it that they light from inside.
 *
 * All of it is worked out on the graphics card from the time since the launch,
 * so a salvo is two draw calls and nothing per frame but a few numbers. The sim
 * knows one decoy at rest in the middle: the flares are thrown round that place,
 * and die with it. The smoke takes a little longer.
 */

/** Pairs are thrown this far apart, in seconds. */
const PAIR_SEC = 0.11;
const MOST = 10;
/** Pieces of smoke in the trail of each flare, and in the cloud. */
const TRAIL = 8;
const CLOUD = 14;
/** How long the smoke hangs on after the last flare is out. */
const CLEAR_SEC = 2.8;
/** The fastest a salvo is drawn out along the ship's way, however fast that is. */
const MOST_SPEED = 30;
/** Seconds into its salvo at which a flare that was already burning is drawn. */
const LATE_SEC = 3;

const PATH = `
precision highp float;
attribute vec3 position;
uniform mat4 view;
uniform mat4 viewProjection;
uniform vec3 at;
uniform vec3 way;
uniform vec4 fan[${MOST}];
uniform vec4 clock;
float h(float n) { return fract(sin(n * 91.17) * 43758.5453); }
// Where a flare is so long after it was thrown: it is out of breath in a second or two.
vec3 path(vec4 flare, float t) { return at + way * flare.w + (flare.xyz + way * 0.22) * (1.0 - exp(-1.9 * t)); }
`;

const SMOKE_VERTEX = `${PATH}
attribute vec2 uv;
uniform vec3 sun;
varying vec2 vCorner;
varying vec2 vSun;
varying float vSeed;
varying float vShow;
varying float vGlow;
void main() {
  float now = clock.x;
  float seed = position.z;
  float age, wide, thick;
  vec3 middle;
  if (uv.x < 0.0) {
    float born = 0.45 * h(seed);
    age = now - born;
    vec3 out_ = vec3(h(seed + 0.1), h(seed + 0.2), h(seed + 0.3)) * 2.0 - 1.0;
    middle = at + way * born + out_ * (3.4 * (1.0 - exp(-1.6 * age)) + 0.12 * age);
    wide = 1.0 + 2.5 * (1.0 - exp(-1.5 * age)) + 0.12 * age;
    thick = 0.55;
  } else {
    vec4 flare = fan[int(uv.x + 0.5)];
    float t = -log(1.0 - uv.y) / 1.9;
    age = now - flare.w - t;
    middle = path(flare, t) + (vec3(h(seed), h(seed + 0.4), h(seed + 0.8)) - 0.5) * 0.25 * age;
    wide = 0.28 + 1.0 * (1.0 - exp(-0.9 * age));
    thick = 0.6 * exp(-0.22 * age);
  }
  float turn = seed * 6.0 + 0.25 * age * sin(seed * 5.0);
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  vec2 c = spin * position.xy * wide;
  vec3 side = vec3(view[0][0], view[1][0], view[2][0]);
  vec3 up = vec3(view[0][1], view[1][1], view[2][1]);
  vec3 p = middle + side * c.x + up * c.y;
  vCorner = position.xy;
  vSun = vec2(dot(sun, side), dot(sun, up)) * spin;
  vSeed = seed;
  // Thin where the camera goes through it.
  float near = smoothstep(wide * 0.6, wide * 2.2, abs((view * vec4(middle, 1.0)).z));
  vShow = step(0.0, age) * smoothstep(0.0, 0.18, age) * thick * near * (1.0 - smoothstep(0.0, ${CLEAR_SEC.toFixed(1)}, clock.z + 0.6 * h(seed + 0.6) * step(0.001, clock.z)));
  vGlow = 0.0;
  for (int i = 0; i < ${MOST}; i++) {
    float t = now - fan[i].w;
    vec3 d = path(fan[i], max(t, 0.0)) - p;
    vGlow += step(0.0, t) * exp(-dot(d, d) * 0.16);
  }
  vGlow *= clock.y;
  gl_Position = viewProjection * vec4(p, 1.0);
}
`;

const SMOKE_FRAGMENT = `
precision highp float;
varying vec2 vCorner;
varying vec2 vSun;
varying float vSeed;
varying float vShow;
varying float vGlow;
float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  float r = length(vCorner);
  if (r > 1.0 || vShow < 0.004) discard;
  vec2 q = vCorner * 1.9 + vSeed * 17.0;
  float n = noise(q) * 0.6 + noise(q * 2.4) * 0.4;
  float a = smoothstep(1.0, 0.1, r + 0.8 * (n - 0.5)) * smoothstep(1.0, 0.6, r) * vShow;
  float lit = clamp(0.45 + 0.55 * dot(vCorner, vSun) + 0.7 * (n - 0.5), 0.0, 1.0);
  vec3 col = mix(vec3(0.10, 0.11, 0.13), vec3(0.74, 0.75, 0.78), lit) + vec3(1.0, 0.52, 0.22) * min(vGlow, 1.4) * (0.35 + 0.65 * n);
  gl_FragColor = vec4(col / max(1.0, col.r) * a, a);
}
`;

const FLARE_VERTEX = `${PATH}
varying vec2 vCorner;
varying float vBurn;
void main() {
  float id = position.z;
  vec4 flare = fan[int(id + 0.5)];
  float t = clock.x - flare.w;
  float flicker = 0.8 + 0.2 * h(floor(clock.x * 26.0) + id * 7.0);
  // They do not all go out at once, and none without a last struggle.
  float left = clamp(clock.w * 14.0 - 1.6 * h(id + 0.5), 0.0, 1.0);
  vBurn = step(0.0, t) * step(clock.z, 0.0) * smoothstep(0.0, 0.05, t) * flicker * left * mix(1.0, step(0.35, h(floor(clock.x * 17.0) + id)), 1.0 - left);
  vCorner = position.xy;
  vec3 middle = path(flare, max(t, 0.0));
  // Not a second sun for the pilot who threw it, and still a light from across the arena.
  float far = clamp(abs((view * vec4(middle, 1.0)).z) / 26.0, 0.4, 3.0);
  float wide = (2.3 + 1.6 * exp(-9.0 * max(t, 0.0))) * (0.6 + 0.4 * vBurn) * far;
  vec3 p = middle + wide * (vec3(view[0][0], view[1][0], view[2][0]) * position.x + vec3(view[0][1], view[1][1], view[2][1]) * position.y);
  gl_Position = vBurn > 0.0 ? viewProjection * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const FLARE_FRAGMENT = `
precision highp float;
varying vec2 vCorner;
varying float vBurn;
void main() {
  float r = length(vCorner);
  if (r > 1.0) discard;
  float edge = 1.0 - r;
  float angle = atan(vCorner.y, vCorner.x);
  float spikes = pow(abs(cos(angle * 2.0 + 0.6)), 60.0) * exp(-5.0 * r) * 0.7;
  vec3 col = vec3(1.0, 0.98, 0.92) * smoothstep(0.14, 0.05, r) * 1.6
           + vec3(1.0, 0.62, 0.28) * (exp(-9.0 * r) * 1.5 + spikes)
           + vec3(1.0, 0.36, 0.10) * exp(-3.6 * r) * 0.38;
  gl_FragColor = vec4(col * vBurn * edge, 1.0);
}
`;

interface Launch {
  /** Where the sim has the decoy. */
  at: { x: number; y: number; z: number };
  /** The way of the ship that threw it, and which way is up for it. */
  velocity: Vector3;
  up: Vector3;
  /** The decoy's size: a better pod throws more. */
  radius: number;
  /** Already burning when it was first seen. */
  late?: boolean;
}

class Salvo {
  id: number | null = null;
  /** 1 to 0 as the sim counts it down. */
  life = 1;
  seen = false;
  private sec = 0;
  private gone = 0;
  private readonly smoke: Mesh;
  private readonly flares: Mesh;
  private readonly materials: readonly [ShaderMaterial, ShaderMaterial];
  private readonly clock = new Vector4();

  constructor(private readonly scene: Scene, detail: number) {
    const trail = Math.max(3, Math.round(TRAIL * detail));
    const puffs: [number, number, number][] = Array.from({ length: Math.max(6, Math.round(CLOUD * detail)) }, (_, i) => [i * 0.37 + 0.11, -1, 0]);
    for (let i = 0; i < MOST; i++) for (let k = 0; k < trail; k++) puffs.push([i * 1.3 + k * 0.17, i, (k + 0.6) / (trail + 0.7)]);
    this.smoke = quads("flares.smoke", scene, puffs);
    // Made second, and always in the same place: drawn over the smoke, as a light in it is.
    this.flares = quads("flares.light", scene, Array.from({ length: MOST }, (_, i) => [i, 0, 0]));
    const make = (name: string, blend: number, uniforms: string[] = [], attributes: string[] = []): ShaderMaterial => {
      const material = new ShaderMaterial(name, scene, name, {
        attributes: ["position", ...attributes],
        uniforms: ["view", "viewProjection", "at", "way", "fan", "clock", ...uniforms],
        needAlphaBlending: true,
      });
      material.alphaMode = blend;
      material.backFaceCulling = false;
      material.disableDepthWrite = true;
      return material;
    };
    this.materials = [make("flareSmoke", Constants.ALPHA_PREMULTIPLIED, ["sun"], ["uv"]), make("flareLight", Constants.ALPHA_ADD)];
    this.smoke.material = this.materials[0];
    this.flares.material = this.materials[1];
  }

  launch(id: number, { at, velocity, up, radius, late }: Launch): void {
    this.id = id;
    this.life = 1;
    this.sec = late ? LATE_SEC : 0;
    this.gone = 0;
    const speed = velocity.length();
    const way = speed > 1e-3 ? velocity.scale(Math.min(speed, MOST_SPEED) / speed) : Vector3.Zero();
    const ahead = speed > 1e-3 ? velocity.scale(1 / speed) : Vector3.Cross(up, Math.abs(up.x) < 0.9 ? Vector3.Right() : Vector3.Up()).normalize();
    const right = Vector3.Cross(up, ahead).normalize();
    const fan: number[] = [];
    const pairs = Math.min(MOST / 2, Math.round(radius * 2.6));
    for (let i = 0; i < MOST; i++) {
      const pair = i >> 1;
      if (pair >= pairs) {
        fan.push(0, 0, 0, 1e6);
        continue;
      }
      // Each pair a little lower than the last, from well above the wings to below them.
      const rise = 0.95 - (1.5 * pair) / Math.max(1, pairs - 1) + 0.14 * Math.sin(id * 2.1 + i * 4.7);
      const reach = 8.5 + 1.8 * Math.sin(id * 1.3 + i * 2.9);
      const out = right.scale(i % 2 ? Math.cos(rise) : -Math.cos(rise)).addInPlace(up.scale(Math.sin(rise))).addInPlace(ahead.scale(-0.3));
      const { x, y, z } = out.normalize().scaleInPlace(reach);
      fan.push(x, y, z, pair * PAIR_SEC);
    }
    const middle = new Vector3(at.x, at.y, at.z);
    for (const material of this.materials) material.setVector3("at", middle).setVector3("way", way).setArray4("fan", fan);
    const sun = this.scene.lights.find((light) => light.name === "arenaDirLight") as { direction?: Vector3 } | undefined;
    this.materials[0].setVector3("sun", sun?.direction ? sun.direction.normalizeToNew().scaleInPlace(-1) : up);
    for (const mesh of [this.smoke, this.flares]) {
      // Only what sorts them among the other see-through things.
      mesh.position.copyFrom(middle);
      // It has its own glow, and the bloom would draw its quads as black squares.
      for (const layer of this.scene.effectLayers) if (layer instanceof GlowLayer) layer.addExcludedMesh(mesh);
    }
  }

  /** False once there is nothing left of it. */
  update(dt: number): boolean {
    this.sec += dt;
    if (!this.seen) this.gone += Math.max(dt, 1e-3);
    this.seen = false;
    const shown = this.gone < CLEAR_SEC;
    this.smoke.setEnabled(shown);
    this.flares.setEnabled(shown && this.gone === 0);
    if (!shown) this.id = null;
    // Its time, how brightly the flares light the smoke, how long they have been out, and what is left of them.
    this.clock.set(this.sec, Math.min(1, this.life * 8), this.gone, this.life);
    if (this.gone > 0) this.clock.y = 0;
    for (const material of this.materials) material.setVector4("clock", this.clock);
    return shown;
  }

  dispose(): void {
    this.smoke.dispose(false, true);
    this.flares.dispose(false, true);
  }
}

/** Every countermeasure in the arena. */
export class FlareFx {
  private readonly salvos: Salvo[] = [];
  private last: number | null = null;

  constructor(private readonly scene: Scene, private quality: ParticleQuality) {
    Effect.ShadersStore["flareSmokeVertexShader"] ??= SMOKE_VERTEX;
    Effect.ShadersStore["flareSmokeFragmentShader"] ??= SMOKE_FRAGMENT;
    Effect.ShadersStore["flareLightVertexShader"] ??= FLARE_VERTEX;
    Effect.ShadersStore["flareLightFragmentShader"] ??= FLARE_FRAGMENT;
  }

  /** How many are on screen, for tests and the dev probe. */
  get activeCount(): number {
    return this.salvos.filter(({ id }) => id !== null).length;
  }

  /** The next salvo is made for the new tier; those in the air stay as they are. */
  setQuality(quality: ParticleQuality): void {
    this.quality = quality;
    for (let i = this.salvos.length - 1; i >= 0; i--) if (this.salvos[i]!.id === null) this.salvos.splice(i, 1)[0]!.dispose();
  }

  has(id: number): boolean {
    return this.salvos.some((salvo) => salvo.id === id);
  }

  launch(id: number, how: Launch): void {
    let salvo = this.salvos.find((each) => each.id === null);
    if (!salvo) this.salvos.push((salvo = new Salvo(this.scene, this.quality.enabled ? Math.min(1, Math.max(0.5, this.quality.budgetMultiplier)) : 0.5)));
    salvo.launch(id, how);
  }

  /** The sim still has it, with so much of its life left. A salvo that is not named in a frame has burnt out. */
  burn(id: number, life: number): void {
    const salvo = this.salvos.find((each) => each.id === id);
    if (!salvo) return;
    salvo.life = life;
    salvo.seen = true;
  }

  /** `now`: the sim's own clock, so that the smoke stands still when the game does. */
  update(now: number): void {
    const dt = Math.max(0, now - (this.last ?? now));
    this.last = now;
    for (const salvo of this.salvos) if (salvo.id !== null) salvo.update(dt);
  }

  dispose(): void {
    for (const salvo of this.salvos) salvo.dispose();
    this.salvos.length = 0;
  }
}

/** One square for each of `each`: its number, and two more of its own. */
function quads(name: string, scene: Scene, each: readonly (readonly [number, number, number])[]): Mesh {
  const mesh = new Mesh(name, scene);
  const data = new VertexData();
  data.positions = each.flatMap(([seed]) => [-1, -1, seed, 1, -1, seed, 1, 1, seed, -1, 1, seed]);
  data.uvs = each.flatMap(([, u, v]) => [u, v, u, v, u, v, u, v]);
  data.indices = each.flatMap((_, i) => [0, 1, 2, 0, 2, 3].map((corner) => i * 4 + corner));
  data.applyToMesh(mesh);
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.setEnabled(false);
  return mesh;
}
