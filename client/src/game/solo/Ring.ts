import { Effect, Mesh, Quaternion, ShaderMaterial, TransformNode, Vector3, Vector4, VertexData, type Scene } from "@babylonjs/core";
import { ANCHOR_FALL_SEC, RiftBeam, bladeFragment } from "./Anchor.js";

/**
 * What the attackers have hung over the ice of Europa: a ring of the black stuff
 * their anchors are made of, under their rift. It takes the rift's light in and
 * burns down into the ice with it. Three eyes on it look out for whoever comes
 * near; its heart, in the middle, is shut in black petals until they are gone.
 *
 * The eyes and the heart are where the sim has targets. The rest is only drawn.
 */

/** How the ring comes down: pieces, how hard they fall, and how long one hangs on after another. */
const PIECES = 14;
const GRAVITY = 15;
export const RING_FALL_SEC = 7;
/** Radius of an eye, and of the heart. */
const EYE = 4.4;
const HEART = 7.5;
/** Seconds the petals take to open, and for a cut-off beam to let go. */
const OPEN_SEC = 3.2;
const BREAK_SEC = 0.7;
/** Light that comes back up off the ice, and down from the sky. */
const BELOW = new Vector3(0.34, 0.44, 0.52);
const ABOVE = new Vector3(0.020, 0.024, 0.034);
const NO_HAZE = new Vector4(0, 0, 0, 0);

/** Turning and falling, a piece at a time. `piece`: which one, and its share of the longest wait. */
const TUMBLE = `
uniform float drop;
vec3 turned(vec3 q, vec3 axis, float a) {
  return q * cos(a) + cross(axis, q) * sin(a) + axis * dot(axis, q) * (1.0 - cos(a));
}
`;

const RING_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
attribute vec2 uv2;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float time;
uniform float radius;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying vec2 vUv;
${TUMBLE}
void main() {
  vec3 p = position;
  vec3 n = normal;
  // The thorns stir.
  p.y += uv.x * uv.x * step(3.0, uv.y) * 0.35 * sin(time * 1.3 + uv.y * 2.1);
  float t = max(0.0, drop - uv2.y);
  float a = (uv2.x + 0.5) / ${PIECES.toFixed(1)} * 6.2831853;
  vec3 middle = radius * vec3(cos(a), 0.0, sin(a));
  vec3 axis = normalize(vec3(sin(uv2.x * 3.7), 0.3 * cos(uv2.x * 5.1), cos(uv2.x * 2.3)));
  float spin = t * t * (0.10 + 0.05 * sin(uv2.x * 9.1));
  p = middle * (1.0 - 0.012 * t * t) + turned(p - middle, axis, spin);
  n = turned(n, axis, spin);
  vec4 at = world * vec4(p, 1.0);
  at.y -= ${(GRAVITY / 2).toFixed(1)} * t * t;
  vPos = at.xyz;
  vNormal = mat3(world) * n;
  vOwn = position;
  vUv = uv;
  gl_Position = viewProjection * at;
}
`;

/** `apart`: where the same point is with the petals open. */
const ORB_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
attribute vec3 apart;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float time;
uniform float fall;
uniform float open;
uniform float drop;
uniform float size;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying vec2 vUv;
void main() {
  vec3 p = position;
  vec3 n = normal;
  if (uv.y >= 0.0) {
    float breath = 0.04 * sin(time * 1.4 + uv.y * 1.3) * uv.x;
    p = mix(position, apart, clamp(open + breath, 0.0, 1.0));
    // Dead, they curl up and shrivel.
    p *= 1.0 - 0.45 * smoothstep(0.1, 0.8, fall) * uv.x;
    p.y -= smoothstep(0.1, 1.0, fall) * uv.x * uv.x * size * 1.2;
  } else {
    float heave = 0.05 * sin(time * 2.3 + p.y * 0.9) + 0.04 * sin(time * 3.1 + p.x * 1.1);
    p += n * heave * size * (1.0 + 5.0 * smoothstep(0.0, 0.10, fall));
    p *= 1.0 - smoothstep(0.05, 0.18, fall);
  }
  vec4 at = world * vec4(p, 1.0);
  at.y -= ${(GRAVITY / 2).toFixed(1)} * drop * drop;
  vPos = at.xyz;
  vNormal = mat3(world) * n;
  vOwn = position;
  vUv = uv;
  gl_Position = viewProjection * at;
}
`;

let registered = false;
function registerShaders(): void {
  if (registered) return;
  registered = true;
  const store = Effect.ShadersStore;
  store["riftRingVertexShader"] = RING_VERTEX;
  store["riftRingFragmentShader"] = bladeFragment("vec3(0.0, 400.0, 0.0)");
  store["riftOrbVertexShader"] = ORB_VERTEX;
  store["riftOrbFragmentShader"] = bladeFragment("vec3(0.0)");
}

function blackStuff(scene: Scene, shader: string, attributes: string[], extra: string[], sun: Vector3): ShaderMaterial {
  const material = new ShaderMaterial(shader, scene, shader, {
    attributes: ["position", "normal", "uv", ...attributes],
    uniforms: ["world", "viewProjection", "time", "fall", "eye", "sun", "above", "below", "haze", "health", "struck", "wake", "drop", ...extra],
  });
  material.setVector3("sun", sun);
  material.setVector3("below", BELOW);
  material.setVector3("above", ABOVE);
  material.setVector4("haze", NO_HAZE);
  material.backFaceCulling = false;
  return material;
}

/** Something on the ring that can be shot at: a burning ball in black petals. */
export class Orb {
  readonly core: Vector3;
  private readonly root: TransformNode;
  private readonly body: Mesh;
  private readonly material: ShaderMaterial;
  private readonly link: RiftBeam | null;
  private time: number;
  private struck = 0;
  private wake = 0;
  private falling = -1;
  private opened: number;
  private opening = false;
  /** Seconds since the ring it is on began to come down. */
  drop = 0;

  constructor(scene: Scene, position: Vector3, private readonly kind: "eye" | "heart", middle: Vector3, sun: Vector3) {
    registerShaders();
    const size = kind === "eye" ? EYE : HEART;
    this.core = position.clone();
    this.time = Math.abs(position.x * 0.37 + position.z * 0.11) % 20;
    this.opened = kind === "eye" ? 0.72 : 0;
    this.root = new TransformNode("rift.orb", scene);
    this.root.position.copyFrom(position);
    this.body = new Mesh("rift.orb.body", scene);
    const { data, apart } = orbShape(size, kind === "eye" ? 5 : 9);
    data.applyToMesh(this.body);
    this.body.setVerticesData("apart", apart, false, 3);
    this.body.parent = this.root;
    this.body.isPickable = false;
    this.material = blackStuff(scene, "riftOrb", ["apart"], ["open", "size"], sun);
    this.material.setFloat("size", size);
    this.body.material = this.material;
    if (kind === "eye") {
      // It looks away from the heart, and feeds it.
      const out = position.subtract(middle).normalize();
      this.root.rotationQuaternion = Quaternion.FromUnitVectorsToRef(Vector3.Up(), out, new Quaternion());
      this.link = new RiftBeam(scene, position, middle.add(out.scale(HEART)), 1.7);
    } else {
      this.link = null;
    }
  }

  get fallen(): boolean {
    return this.falling >= 0;
  }

  hit(): void {
    this.struck = 1;
  }

  fall(): void {
    if (this.falling < 0) this.falling = 0;
  }

  /** Its petals open. */
  open(now: boolean): void {
    this.opening = true;
    if (now) this.opened = 1;
  }

  update(dt: number, eye: Vector3, health: number, awake: boolean): void {
    this.time += dt;
    this.wake += (Number(awake) - this.wake) * Math.min(1, dt * 1.5);
    this.struck = Math.max(0, this.struck - dt * 5);
    if (this.opening) this.opened = Math.min(1, this.opened + dt / OPEN_SEC);
    if (this.falling >= 0) this.falling += dt;
    const { material } = this;
    this.link?.update(this.time, eye, { health, struck: this.struck, broken: Math.max(0, this.falling) / BREAK_SEC, strength: 1 });
    const shown = this.drop < RING_FALL_SEC;
    this.body.setEnabled(shown);
    if (!shown) return;
    const lid = this.opened * this.opened * (3 - 2 * this.opened);
    material.setFloat("open", this.kind === "heart" ? lid : this.opened);
    material.setFloat("fall", Math.min(1, Math.max(0, this.falling) / ANCHOR_FALL_SEC));
    material.setFloat("drop", this.drop);
    material.setVector3("eye", eye);
    material.setFloat("time", this.time);
    material.setFloat("health", health);
    material.setFloat("struck", this.struck);
    material.setFloat("wake", Math.max(this.wake, 0.35));
  }

  dispose(): void {
    this.body.dispose(false, true);
    this.link?.dispose();
    this.root.dispose();
  }
}

export interface RingOptions {
  position: Vector3;
  radius: number;
  /** Where it burns down into the ice. */
  cutsAt: Vector3;
  rift: Vector3;
  riftRadius: number;
  sun: Vector3;
}

export class Ring {
  private readonly hoops: { mesh: Mesh; material: ShaderMaterial; spin: number; tilt: number }[];
  /** The rift's light on its way in, and on its way down. */
  private readonly feed: RiftBeam;
  private readonly cut: RiftBeam;
  private readonly gaze: RiftBeam;
  private readonly down = new Vector3();
  private time = 0;
  private falling = -1;
  private flash = 0;

  constructor(scene: Scene, private readonly options: RingOptions) {
    registerShaders();
    const { position, radius, cutsAt, rift, riftRadius, sun } = options;
    this.hoops = [
      { radius, strands: 3, thick: 2.7, thorns: 44, long: 13, spin: 0, tilt: 0 },
      { radius: radius * 0.56, strands: 2, thick: 1.5, thorns: 20, long: 8, spin: 0.22, tilt: 0.16 },
      { radius: radius * 0.36, strands: 2, thick: 1.1, thorns: 14, long: 5, spin: -0.37, tilt: -0.24 },
    ].map(({ spin, tilt, ...shape }, i) => {
      const mesh = new Mesh("rift.ring", scene);
      hoopShape(shape, i * 31 + 7).applyToMesh(mesh);
      mesh.position.copyFrom(position);
      mesh.isPickable = false;
      const material = blackStuff(scene, "riftRing", ["uv2"], ["radius"], sun);
      material.setFloat("radius", shape.radius);
      mesh.material = material;
      return { mesh, material, spin, tilt };
    });
    const up = rift.subtract(position).normalize();
    this.feed = new RiftBeam(scene, position.add(up.scale(HEART)), rift.subtract(up.scale(riftRadius * 0.9)), 5);
    this.cut = new RiftBeam(scene, cutsAt, position.subtract(up.scale(HEART)), 8);
    this.gaze = new RiftBeam(scene, position, position, 1.6);
  }

  get dropSec(): number {
    return Math.max(0, this.falling);
  }

  /** It comes down. `now`: it already has. */
  fall(now: boolean): void {
    if (this.falling < 0) this.falling = now ? RING_FALL_SEC : 0;
  }

  /** It has struck the pilot. */
  strike(): void {
    this.flash = 1;
  }

  /** `health`: what is left of its heart. `stare`: how sure it is of the pilot, who is `at`. */
  update(dt: number, eye: Vector3, health: number, stare: number, at: Vector3): void {
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt * 1.8);
    if (this.falling >= 0) this.falling += dt;
    const { time, dropSec: drop } = this;
    const there = drop < RING_FALL_SEC;
    const broken = drop / BREAK_SEC;
    for (const { mesh, material, spin, tilt } of this.hoops) {
      mesh.setEnabled(there);
      if (!there) continue;
      // They stop turning as they let go.
      const turn = spin * (this.falling >= 0 ? 0 : 1);
      if (turn !== 0) mesh.rotation.set(tilt * Math.cos(time * 0.13), mesh.rotation.y + turn * dt, tilt * Math.sin(time * 0.13));
      material.setFloat("time", time);
      material.setVector3("eye", eye);
      material.setFloat("health", health);
      material.setFloat("struck", 0);
      material.setFloat("wake", 0.8);
      material.setFloat("fall", Math.min(1, drop / 1.5));
      material.setFloat("drop", drop);
    }
    const pulse = 0.85 + 0.15 * Math.sin(time * 5.3) * Math.sin(time * 3.1);
    this.feed.update(time, eye, { health, struck: 0, broken, strength: pulse });
    this.cut.update(time * 1.6, eye, { health, struck: 0.6, broken, strength: pulse });
    // It searches with a thread of light, and strikes with all of it.
    const seen = this.falling >= 0 ? 0 : Math.max(this.flash, stare * (0.16 + 0.10 * Math.sin(time * 19)));
    if (seen > 0.01) {
      this.down.copyFrom(this.options.position).addInPlace(at.subtract(this.options.position).normalize().scaleInPlace(HEART));
      this.gaze.aim(this.down, at);
    }
    this.gaze.update(time, eye, { health: 0, struck: this.flash, broken: 0, strength: seen });
  }

  dispose(): void {
    for (const { mesh } of this.hoops) mesh.dispose(false, true);
    for (const beam of [this.feed, this.cut, this.gaze]) beam.dispose();
  }
}

// --- shapes -------------------------------------------------------------------

class Shape {
  readonly positions: number[] = [];
  readonly indices: number[] = [];
  readonly uvs: number[] = [];

  /** A tube of `sides` round a run of rings, each a function of how far along it is and the angle. */
  tube(rings: number, sides: number, blade: number, at: (t: number, angle: number) => Vector3): void {
    const first = this.positions.length / 3;
    for (let ring = 0; ring <= rings; ring++) {
      for (let side = 0; side < sides; side++) {
        const { x, y, z } = at(ring / rings, (side / sides) * Math.PI * 2);
        this.positions.push(x, y, z);
        this.uvs.push(ring / rings, blade);
      }
    }
    for (let ring = 0; ring < rings; ring++) {
      for (let side = 0; side < sides; side++) {
        const a = first + ring * sides + side;
        const b = first + ring * sides + ((side + 1) % sides);
        this.indices.push(a, b, a + sides, b, b + sides, a + sides);
      }
    }
  }

  build(): VertexData {
    const data = new VertexData();
    data.positions = this.positions;
    data.indices = this.indices;
    data.uvs = this.uvs;
    const normals: number[] = [];
    VertexData.ComputeNormals(this.positions, this.indices, normals);
    data.normals = normals;
    return data;
  }
}

/** Numbers between 0 and 1 that are always the same. */
const seeded = (seed: number) => (n: number): number => {
  const s = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

/** Strands wound round each other into a hoop, in pieces that overlap like scales, with thorns on it. */
function hoopShape({ radius, strands, thick, thorns, long }: { radius: number; strands: number; thick: number; thorns: number; long: number }, seed: number): VertexData {
  const random = seeded(seed);
  const shape = new Shape();
  const pieces: number[] = [];
  const mark = (piece: number): void => {
    const wait = 0.15 + 2.1 * random(piece + 200);
    while (pieces.length / 2 < shape.positions.length / 3) pieces.push(piece, wait);
  };
  const turns = Math.round(radius / 7);
  const step = (Math.PI * 2) / PIECES;
  const onRing = (a: number, out: number, up: number): Vector3 => new Vector3(Math.cos(a) * (radius + out), up, Math.sin(a) * (radius + out));
  for (let piece = 0; piece < PIECES; piece++) {
    for (let strand = 0; strand < strands; strand++) {
      const lap = 0.10 * step + 1.2 / radius;
      shape.tube(9, 7, strand, (t, angle) => {
        const a = piece * step - lap + t * (step + 2 * lap);
        const wound = turns * a + (strand / strands) * Math.PI * 2;
        const wide = thick * (0.72 + 0.28 * Math.sin(a * 11 + strand * 2)) * Math.min(1, 5 * t + 0.12, 5 * (1 - t) + 0.12);
        // Ridged along its back.
        const r = wide * (1 + 0.28 * Math.cos(angle * 3 + wound));
        return onRing(a, thick * 1.05 * Math.cos(wound) + r * Math.cos(angle), 1.5 * thick * 1.05 * Math.sin(wound) + 1.35 * r * Math.sin(angle));
      });
    }
    mark(piece);
  }
  for (let k = 0; k < thorns; k++) {
    const a0 = ((k + 0.6 * random(k)) / thorns) * Math.PI * 2;
    const piece = Math.floor(a0 / step) % PIECES;
    // Out, up, in or down, and all swept back the same way round.
    const lean = (k % 4) * (Math.PI / 2) + 0.5 * (random(k + 50) - 0.5);
    const reach = long * (0.55 + 0.75 * random(k + 100) ** 2) * (k % 4 === 0 ? 1.35 : k % 4 === 2 ? 0.7 : 1);
    shape.tube(9, 5, 3 + k, (t, angle) => {
      const far = thick * 0.8 + reach * (t - 0.12 * t * t);
      const wide = thick * 0.95 * (1 - t) ** 0.75 + 0.02;
      const a = a0 + (0.55 * reach * t * t + wide * Math.cos(angle)) / radius;
      return onRing(a, Math.cos(lean) * far - Math.sin(lean) * wide * 0.42 * Math.sin(angle), Math.sin(lean) * far + Math.cos(lean) * wide * 0.42 * Math.sin(angle));
    });
    mark(piece);
  }
  const data = shape.build();
  data.uvs2 = pieces;
  return data;
}

/** A ball, and petals that lie round it: shut, and (`apart`) open. */
function orbShape(size: number, petals: number): { data: VertexData; apart: number[] } {
  const shape = new Shape();
  const apart: number[] = [];
  for (let k = 0; k < petals; k++) {
    const turn = (k / petals) * Math.PI * 2;
    // Every other one lies over its neighbours.
    const over = k % 2 ? 1.12 : 1.24;
    const petal = (spread: number) => (t: number, angle: number): Vector3 => {
      // Up round the ball from below it, or out into the open like a hand.
      const bend = (0.10 + 2.92 * t) * (1 - 0.56 * spread * t);
      const far = size * over * (1 + spread * (0.10 + 0.95 * t * t));
      const wide = size * 0.62 * Math.sin(Math.PI * (0.10 + 0.88 * t)) ** 0.8 * (petals > 6 ? 0.78 : 0.62) + 0.03;
      const thin = size * 0.09 * (1 - 0.8 * t) + 0.02;
      const r = far * Math.sin(bend) + thin * Math.sin(angle) * Math.sin(bend);
      const y = -far * Math.cos(bend) * (1 - 0.35 * spread) - thin * Math.sin(angle) * Math.cos(bend);
      const side = wide * Math.cos(angle) * (1 - 0.35 * spread * t);
      const a = turn + 0.5 * t * (1 - 0.6 * spread);
      return new Vector3(Math.cos(a) * r - Math.sin(a) * side, y, Math.sin(a) * r + Math.cos(a) * side);
    };
    shape.tube(16, 6, k, petal(0));
    const open = new Shape();
    open.tube(16, 6, k, petal(1));
    apart.push(...open.positions);
  }
  const data = shape.build();
  const ball = VertexData.CreateIcoSphere({ radius: size * 0.92, subdivisions: 7, flat: false });
  const first = data.positions!.length / 3;
  data.positions = [...data.positions!, ...ball.positions!];
  apart.push(...ball.positions!);
  data.normals = [...data.normals!, ...ball.normals!];
  data.uvs = [...data.uvs!, ...Array.from({ length: ball.positions!.length / 3 }, () => [0, -1]).flat()];
  data.indices = [...data.indices!, ...Array.from(ball.indices!, (i) => first + i)];
  return { data, apart };
}
