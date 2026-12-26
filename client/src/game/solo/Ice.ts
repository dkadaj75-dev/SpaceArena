import { Constants, CreateIcoSphereVertexData, Effect, Mesh, ShaderMaterial, Vector3, Vector4, VertexData, type AbstractMesh, type InstancedMesh, type Scene } from "@babylonjs/core";
import type { MissionDeepLight } from "@space-arena/shared";
import { NOISE } from "./Anchor.js";

/**
 * What the ice of Europa does: it steams where it is melted, it breaks up in
 * fountains, and once, something bright goes by beneath it.
 */

const PUFFS = 12;
/** A cloud of vapour and ice dust, rising out of a point and spreading as it goes: there is no air to hold it together. */
const PLUME_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 viewProjection;
uniform vec3 at;
uniform vec3 eye;
uniform vec3 sun;
uniform vec3 size;
uniform vec4 clock;
varying vec2 vCorner;
varying vec2 vSun;
varying float vAge;
varying float vSeed;
varying float vShow;
void main() {
  // clock: now, when it began, when it stopped, puffs' lives a second.
  float seed = position.z * 7.0;
  float life = clock.x * clock.w + position.z;
  float age = fract(life);
  float born = clock.x - age / clock.w;
  vSeed = seed + floor(life) * 1.7;
  float rise = size.x * (1.0 - pow(1.0 - age, 1.6));
  float wide = mix(size.z, size.y, pow(age, 0.8));
  float a = vSeed * 2.399;
  vec3 middle = at + vec3(cos(a), 0.0, sin(a)) * wide * 0.42 * age + vec3(0.0, rise, 0.0);
  vec3 toEye = normalize(eye - middle);
  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), toEye));
  vec3 up = cross(toEye, side);
  float turn = a + age * 0.8 * sin(vSeed * 5.0);
  vec2 c = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * position.xy;
  vCorner = position.xy;
  // Which way the sun is, on the puff itself.
  vec2 s = vec2(dot(sun, side), dot(sun, up));
  vSun = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * s;
  vAge = age;
  float near = smoothstep(wide * 0.35, wide * 1.3, distance(eye, middle));
  vShow = step(clock.y, born) * step(born, clock.z) * smoothstep(0.0, 0.10, age) * pow(1.0 - age, 1.25) * near;
  gl_Position = viewProjection * vec4(middle + (side * c.x + up * c.y) * wide, 1.0);
}
`;
const PLUME_FRAGMENT = `
precision highp float;
varying vec2 vCorner;
varying vec2 vSun;
varying float vAge;
varying float vSeed;
varying float vShow;
uniform float thick;
uniform vec3 under;
${NOISE}
void main() {
  float r = length(vCorner);
  if (r > 1.0 || vShow < 0.004) discard;
  vec3 p = vec3(vCorner * 1.7, vSeed * 3.1 + vAge * 0.8);
  float n = noise(p) * 0.6 + noise(p * 2.3 + 5.0) * 0.4;
  float a = smoothstep(1.0, 0.15, r + 0.75 * (n - 0.5)) * smoothstep(0.18, 0.62, n + 0.35 * (1.0 - r));
  a *= vShow * thick;
  // The side toward the sun is white, the other nearly gone; and lit from under where it comes out.
  float lit = clamp(0.42 + 0.75 * dot(vCorner, vSun) + 0.5 * (n - 0.5), 0.0, 1.0);
  vec3 col = mix(vec3(0.13, 0.18, 0.24), vec3(0.92, 0.95, 1.0), lit * lit) + under * exp(-vAge * 6.0);
  gl_FragColor = vec4(col * a, a);
}
`;

/** Broken ice, thrown up and coming down. `seed`: which shard it is; `uv`: the corner's own shade. */
const SHARDS = 56;
const SHARD_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
uniform mat4 viewProjection;
uniform vec3 at;
uniform vec3 size;
uniform vec3 sun;
uniform float since;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying float vShade;
float h(float n) { return fract(sin(n * 91.17) * 43758.5453); }
void main() {
  float id = uv.x;
  float t = max(0.0, since - 0.25 * h(id + 0.7));
  float a = h(id) * 6.2831853;
  float big = size.z * (0.25 + 1.0 * pow(h(id + 0.3), 3.0));
  vec3 fly = vec3(cos(a), 0.0, sin(a)) * size.y * (0.25 + h(id + 0.5)) + vec3(0.0, size.x * (0.45 + 0.55 * h(id + 0.9)), 0.0);
  vec3 axis = normalize(vec3(h(id + 1.1) - 0.5, h(id + 1.3) - 0.5, h(id + 1.7) - 0.5));
  float spin = t * (1.0 + 4.0 * h(id + 2.1)) + id;
  vec3 q = position * cos(spin) + cross(axis, position) * sin(spin) + axis * dot(axis, position) * (1.0 - cos(spin));
  vec3 n = normal * cos(spin) + cross(axis, normal) * sin(spin) + axis * dot(axis, normal) * (1.0 - cos(spin));
  vec3 p = at + fly * t - vec3(0.0, 7.0 * t * t, 0.0) + q * big * step(0.001, t);
  vPos = p;
  vNormal = n;
  vOwn = position * big + id;
  vShade = uv.y;
  gl_Position = viewProjection * vec4(p, 1.0);
}
`;
/** Ice broken a moment ago: clear blue inside, frosted where it cracked, and the light of the pit in it. */
const SHARD_FRAGMENT = `
precision highp float;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying float vShade;
uniform vec3 eye;
uniform vec3 sun;
${NOISE}
void main() {
  vec3 toEye = normalize(eye - vPos);
  vec3 n = normalize(vNormal + 0.35 * (vec3(noise(vOwn * 1.3), noise(vOwn * 1.3 + 7.0), noise(vOwn * 1.3 + 13.0)) - 0.5));
  if (dot(n, toEye) < 0.0) n = -n;
  float light = max(dot(n, sun), 0.0);
  float frost = smoothstep(0.35, 0.75, 0.55 * noise(vOwn * 0.9 + 3.0) + 0.3 * noise(vOwn * 3.1) + 0.3 * vShade);
  float crack = pow(1.0 - abs(2.0 * noise(vOwn * 0.7 + 21.0) - 1.0), 14.0);
  vec3 clear = vec3(0.10, 0.26, 0.34) + vec3(0.05, 0.20, 0.25) * pow(1.0 - abs(dot(n, toEye)), 2.0);
  vec3 col = mix(clear, vec3(0.50, 0.60, 0.66), max(frost, 0.8 * crack)) * (0.42 + 0.30 * n.y) + mix(vec3(0.22, 0.34, 0.40), vec3(0.74, 0.79, 0.82), frost) * light;
  col += vec3(1.0, 0.97, 0.92) * pow(max(dot(reflect(-toEye, n), sun), 0.0), 40.0) * (1.0 - 0.7 * frost);
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Over the ground as it is drawn: where the light below it shows through. */
const DEEP_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vPos;
void main() {
  vec4 at = world * vec4(position, 1.0);
  vPos = at.xyz;
  gl_Position = viewProjection * at;
  gl_Position.z -= 0.00004 * gl_Position.w;
}
`;
const DEEP_FRAGMENT = `
precision highp float;
varying vec3 vPos;
uniform vec4 body;
uniform float size;
uniform float time;
uniform float strength;
${NOISE}
float vein(vec3 p) { return pow(1.0 - abs(2.0 * noise(p) - 1.0), 9.0); }
void main() {
  // body: where its middle is, and which way it swims.
  vec2 d = vPos.xz - body.xy;
  float u = dot(d, body.zw) / size;
  float v = dot(d, vec2(-body.w, body.z)) / size;
  // It bends as it goes.
  v += 0.10 * sin(u * 2.6 - time * 1.1);
  float wide = 0.30 * sqrt(max(0.0, 1.0 - u * u * 0.8)) + 0.05;
  float glow = exp(-u * u * 1.7 - v * v / (wide * wide));
  if (glow < 0.004) discard;
  // Lights along its flanks, in rows, brightening one after another.
  float row = exp(-pow((abs(v) - wide * 0.55) / 0.035, 2.0)) * pow(0.5 + 0.5 * cos(u * 42.0), 6.0) * (0.5 + 0.5 * sin(u * 5.0 + time * 3.0));
  float spine = exp(-pow(v / 0.05, 2.0)) * (0.55 + 0.45 * sin(u * 9.0 + time * 2.2));
  float ice = 0.35 + 0.5 * noise(vPos * 0.11) + 1.5 * vein(vPos * 0.05) + 0.9 * vein(vPos * 0.13 + 3.0);
  // Thinner ice, lower down, lets more of it through.
  float deep = 1.0 + 1.3 * smoothstep(-4.0, -44.0, vPos.y);
  vec3 light = vec3(0.03, 0.21, 0.33) * glow * ice * deep + vec3(0.30, 0.85, 0.95) * glow * (row * 1.5 + spine * 0.45);
  gl_FragColor = vec4(light * strength, 1.0);
}
`;

let registered = false;
function registerShaders(): void {
  if (registered) return;
  registered = true;
  const store = Effect.ShadersStore;
  store["icePlumeVertexShader"] = PLUME_VERTEX;
  store["icePlumeFragmentShader"] = PLUME_FRAGMENT;
  store["iceShardVertexShader"] = SHARD_VERTEX;
  store["iceShardFragmentShader"] = SHARD_FRAGMENT;
  store["iceDeepVertexShader"] = DEEP_VERTEX;
  store["iceDeepFragmentShader"] = DEEP_FRAGMENT;
}

export interface PlumeOptions {
  height: number;
  /** Half its width at the top and at the foot. */
  width: number;
  foot: number;
  /** How solid it is, and how long a puff of it lasts. */
  thick: number;
  lifeSec: number;
  /** Light on the foot of it. */
  under?: Vector3;
}

export class Plume {
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  private began = Infinity;
  private stopped = Infinity;
  private life = 1;

  constructor(scene: Scene, sun: Vector3) {
    registerShaders();
    this.mesh = new Mesh("ice.plume", scene);
    const data = new VertexData();
    const puffs = Array.from({ length: PUFFS }, (_, i) => i);
    data.positions = puffs.flatMap((i) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([x, y]) => [x!, y!, i / PUFFS]));
    data.indices = puffs.flatMap((i) => [0, 1, 2, 0, 2, 3].map((corner) => i * 4 + corner));
    data.applyToMesh(this.mesh);
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.setEnabled(false);
    this.material = new ShaderMaterial("ice.plume", scene, "icePlume", {
      attributes: ["position"],
      uniforms: ["viewProjection", "at", "eye", "sun", "size", "clock", "thick", "under"],
      needAlphaBlending: true,
    });
    this.material.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true;
    this.material.setVector3("sun", sun);
    this.mesh.material = this.material;
  }

  /** It begins at `now`, or did long ago. */
  start(at: Vector3, now: number, { height, width, foot, thick, lifeSec, under = Vector3.ZeroReadOnly }: PlumeOptions): void {
    this.began = now;
    this.stopped = Infinity;
    this.life = lifeSec;
    this.material.setVector3("at", at);
    this.material.setVector3("size", new Vector3(height, width, foot));
    this.material.setFloat("thick", thick);
    this.material.setVector3("under", under);
  }

  stop(now: number): void {
    this.stopped = Math.min(this.stopped, now);
  }

  update(now: number, eye: Vector3): void {
    const shown = now >= this.began && now < this.stopped + this.life;
    this.mesh.setEnabled(shown);
    if (!shown) return;
    this.material.setVector3("eye", eye);
    this.material.setVector4("clock", new Vector4(now, this.began, Math.min(this.stopped, 1e6), 1 / this.life));
  }

  dispose(): void {
    this.mesh.dispose(false, true);
  }
}

/** One place where the ice bursts: a fountain, and what it throws up. */
class Burst {
  private readonly plume: Plume;
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  private at = -Infinity;
  private blowSec = 0;

  constructor(scene: Scene, sun: Vector3) {
    this.plume = new Plume(scene, sun);
    this.mesh = new Mesh("ice.shards", scene);
    shardShape().applyToMesh(this.mesh);
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.setEnabled(false);
    this.material = new ShaderMaterial("ice.shards", scene, "iceShard", { attributes: ["position", "normal", "uv"], uniforms: ["viewProjection", "at", "eye", "size", "sun", "since"] });
    this.material.backFaceCulling = false;
    this.material.setVector3("sun", sun);
    this.mesh.material = this.material;
  }

  /** `power`: 1 is the break itself, less is a sign of it. */
  blow(at: Vector3, now: number, power: number, sec: number): void {
    this.at = now;
    this.blowSec = sec;
    this.plume.start(at, now, { height: 85 * power, width: 24 * power, foot: 5 * power, thick: 0.85, lifeSec: 1.5 + power, under: new Vector3(0.10, 0.34, 0.46) });
    this.material.setVector3("at", at);
    this.material.setVector3("size", new Vector3(20 + 26 * power, 16 * power, 0.9 + 2.6 * power));
  }

  update(now: number, eye: Vector3): void {
    const since = now - this.at;
    if (since > this.blowSec) this.plume.stop(this.at + this.blowSec);
    this.plume.update(now, eye);
    this.mesh.setEnabled(since < 7);
    if (since < 7) this.material.setFloat("since", since).setVector3("eye", eye);
  }

  dispose(): void {
    this.plume.dispose();
    this.mesh.dispose(false, true);
  }
}

/** Everywhere the ice is bursting. The oldest one makes room for the next. */
export class BreakingIce {
  private readonly bursts: Burst[];
  private next = 0;
  private now = 0;

  constructor(scene: Scene, sun: Vector3, count: number) {
    this.bursts = Array.from({ length: count }, () => new Burst(scene, sun));
  }

  blow(at: Vector3, power: number, sec: number): void {
    this.bursts[this.next++ % this.bursts.length]!.blow(at, this.now, power, sec);
  }

  update(dt: number, eye: Vector3): void {
    this.now += dt;
    for (const burst of this.bursts) burst.update(this.now, eye);
  }

  dispose(): void {
    for (const burst of this.bursts) burst.dispose();
  }
}

/** The light that goes by under the ice, drawn over the ground it shines through. */
export class DeepLight {
  private readonly over: Mesh[];
  private readonly material: ShaderMaterial;

  constructor(scene: Scene, grounds: readonly AbstractMesh[], private readonly path: MissionDeepLight) {
    registerShaders();
    this.material = new ShaderMaterial("ice.deep", scene, "iceDeep", {
      attributes: ["position"],
      uniforms: ["world", "viewProjection", "body", "size", "time", "strength"],
      needAlphaBlending: true,
    });
    this.material.alphaMode = Constants.ALPHA_ADD;
    this.material.disableDepthWrite = true;
    // The ground is a mirrored model, so its faces are wound the other way round.
    this.material.backFaceCulling = false;
    this.material.setFloat("size", path.size);
    this.over = grounds.flatMap((ground) => {
      const source = ground instanceof Mesh ? ground : (ground as InstancedMesh).sourceMesh;
      if (!source?.geometry) return [];
      const mesh = new Mesh("ice.deep", scene);
      source.geometry.applyToMesh(mesh);
      ground.computeWorldMatrix(true).decomposeToTransformNode(mesh);
      mesh.isPickable = false;
      mesh.material = this.material;
      mesh.setEnabled(false);
      return [mesh];
    });
  }

  /** `sec` into its shot. */
  update(sec: number): void {
    const { from, to, atSec, sec: length } = this.path;
    const t = (sec - atSec) / length;
    const shown = t > 0 && t < 1;
    for (const mesh of this.over) mesh.setEnabled(shown);
    if (!shown) return;
    const [dx, dz] = [to.x - from.x, to.z - from.z];
    const far = Math.hypot(dx, dz);
    this.material.setVector4("body", new Vector4(from.x + dx * t, from.z + dz * t, dx / far, dz / far));
    this.material.setFloat("time", sec);
    this.material.setFloat("strength", Math.min(1, t * 6, (1 - t) * 6));
  }

  dispose(): void {
    for (const mesh of this.over) mesh.dispose(true);
    this.material.dispose();
  }
}

/** Sharp lumps, no two alike, each round its own middle: a ball of twenty faces, knocked out of shape. */
function shardShape(): VertexData {
  const random = (n: number): number => {
    const s = Math.sin(n * 127.1) * 43758.5453;
    return s - Math.floor(s);
  };
  const ball = CreateIcoSphereVertexData({ radius: 1, subdivisions: 1, flat: false });
  const positions: number[] = [];
  const uvs: number[] = [];
  for (let k = 0; k < SHARDS; k++) {
    // Slabs, wedges and splinters rather than balls.
    const sides = [0.55 + 0.75 * random(k * 5), 0.35 + 0.4 * random(k * 5 + 1), 0.45 + 0.5 * random(k * 5 + 2)];
    const corner = (at: number): number[] => {
      const point = [0, 1, 2].map((axis) => ball.positions![at * 3 + axis]!);
      const own = Math.round(point[0]! * 71 + point[1]! * 37 + point[2]! * 13) + k * 97;
      const out = 0.62 + 0.6 * random(own);
      return point.map((v, axis) => v * out * sides[axis]!);
    };
    for (const [n, at] of [...ball.indices!].entries()) {
      positions.push(...corner(at));
      uvs.push(k + 1, random(k * 31 + Math.floor(n / 3) + 0.5));
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.uvs = uvs;
  data.indices = positions.flatMap((_, i) => (i % 3 === 0 ? [i / 3] : []));
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, data.indices, normals);
  data.normals = normals;
  return data;
}
