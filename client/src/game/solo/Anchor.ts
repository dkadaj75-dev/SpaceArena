import {
  Constants,
  Effect,
  Mesh,
  MeshBuilder,
  ShaderMaterial,
  TransformNode,
  Vector3,
  Vector4,
  VertexData,
  type Scene,
} from "@babylonjs/core";

/**
 * What the attackers have driven into the ground to hold their rift open: black
 * blades of the same wet stuff the rift is made of, grown up round a core that
 * floats between them, and a beam from the core to the rift.
 *
 * Its core is where the sim has the target. The blades are only drawn.
 */

/** Units from the ground to the core. The director puts the target at the same height. */
export const ANCHOR_CORE = 17;
/** The core's radius, and how high the blades reach. */
const CORE = 3.1;
const BLADES = 6;
const BLADE_HEIGHT = 36;
/** How far a blade goes down into the ground: it is never level. */
const ROOT = 5;
const RINGS = 26;
const SIDES = 6;
/** Seconds it takes to come apart, and its beam to break. */
export const ANCHOR_FALL_SEC = 3.4;
const BEAM_BREAK_SEC = 0.55;

export const NOISE = `
float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/** uv: how far along the blade, and which blade it is. */
const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 viewProjection;
uniform float time;
uniform float fall;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying vec2 vUv;
void main() {
  vec3 p = position;
  vec3 n = normal;
  if (uv.y >= 0.0) {
    // They breathe, a little, from the tips down; and lean out and sink as it dies.
    float bend = uv.x * uv.x;
    vec2 out2 = normalize(p.xz + vec2(1e-4));
    float late = clamp(fall * 1.5 - uv.y * 0.08, 0.0, 1.0);
    p.xz += out2 * bend * (0.28 * sin(time * 1.1 + uv.y * 1.9) + 10.0 * late * late);
    p.y -= bend * 14.0 * late * late + 30.0 * smoothstep(0.55, 1.0, fall);
  } else {
    float heave = 0.10 * sin(time * 2.3 + p.y * 1.7) + 0.08 * sin(time * 3.1 + p.x * 2.1);
    p += n * heave * ${CORE.toFixed(1)} * (1.0 + 3.0 * smoothstep(0.0, 0.12, fall));
    vec3 middle = vec3(0.0, ${ANCHOR_CORE.toFixed(1)}, 0.0);
    p = middle + (p - middle) * (1.0 - smoothstep(0.05, 0.16, fall));
    p.y += 0.6 * sin(time * 0.8);
  }
  vec4 at = world * vec4(p, 1.0);
  vPos = at.xyz;
  vNormal = mat3(world) * n;
  vOwn = position;
  vUv = uv;
  gl_Position = viewProjection * at;
}
`;

/**
 * The black stuff itself, veined with the light it carries. uv.y counts blades from 0, and is negative on a core;
 * uv.x runs along a blade. `core` is where the light comes from, in the mesh's own axes.
 */
export const bladeFragment = (core: string): string => `
precision highp float;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vOwn;
varying vec2 vUv;
uniform vec3 eye;
uniform vec3 sun;
uniform vec3 above;
uniform vec3 below;
uniform vec4 haze;
uniform float time;
uniform float health;
uniform float struck;
uniform float wake;
uniform float fall;
${NOISE}
void main() {
  vec3 toEye = eye - vPos;
  float away = length(toEye);
  vec3 v = toEye / away;
  float r0 = noise(vOwn * 1.7);
  vec3 rough = vec3(noise(vOwn * 1.7 + vec3(0.2, 0, 0)), noise(vOwn * 1.7 + vec3(0, 0.2, 0)), noise(vOwn * 1.7 + vec3(0, 0, 0.2))) - r0;
  vec3 n = normalize(normalize(vNormal) - rough * 0.9);
  // One that points away from the eye would be all edge, and flat.
  n -= 2.0 * min(dot(n, v), 0.0) * v;
  float facing = dot(n, v);
  float edge = pow(1.0 - facing, 4.0);
  // Oil-black, like the rift: what shows is the sky and the ground it mirrors, and the sun along its edges.
  vec3 r = reflect(-v, n);
  vec3 seen = mix(below, above, smoothstep(-0.25, 0.35, r.y));
  vec3 col = vec3(0.008, 0.009, 0.012) + seen * (0.035 + 0.45 * edge);
  float glint = max(dot(r, sun), 0.0);
  col += vec3(1.0, 0.90, 0.78) * (pow(glint, 60.0) * 1.3 + pow(glint, 8.0) * 0.10);
  // Cold light climbing it to the core: faster and redder as it weakens.
  vec3 cold = mix(vec3(1.0, 0.30, 0.16), vec3(0.52, 0.74, 1.0), smoothstep(0.15, 0.6, health));
  float alive = (1.0 - smoothstep(0.02, 0.25, fall)) * (0.3 + 0.7 * wake);
  if (vUv.y >= 0.0) {
    float vein = 1.0 - abs(2.0 * noise(vec3(vOwn.x * 0.75, vOwn.y * 0.30, vOwn.z * 0.75) + vUv.y) - 1.0);
    float climb = fract(vUv.x * 2.2 - time * (0.35 + 0.5 * (1.0 - health)) + vUv.y * 0.37);
    float pulse = smoothstep(0.0, 0.75, climb) * smoothstep(1.0, 0.86, climb);
    col += cold * alive * smoothstep(0.955, 1.0, vein) * (0.12 + 2.0 * pulse);
    // Lit by the core from the inside.
    vec3 toCore = ${core} - vOwn;
    float near = exp(-dot(toCore, toCore) / 160.0);
    col += cold * alive * near * max(dot(normalize(vNormal), normalize(toCore)), 0.0) * (0.55 + 0.9 * struck);
  } else {
    float churn = noise(vOwn * 0.9 + vec3(0.0, -time * 1.3, 0.0) + 1.6 * noise(vOwn * 1.4 + time * 0.7));
    col = mix(col, cold * (0.55 + 2.6 * smoothstep(0.48, 0.80, churn)), (0.35 + 0.65 * smoothstep(0.42, 0.62, churn)) * (0.25 + 0.75 * wake));
    col += cold * (pow(1.0 - facing, 2.0) * 0.9 + 2.5 * smoothstep(0.0, 0.05, fall));
  }
  col += vec3(1.0, 0.86, 0.70) * struck * (0.10 + 0.5 * edge);
  col = mix(haze.rgb, col, exp(-pow(away * haze.w, 2.0)));
  gl_FragColor = vec4(col, 1.0);
}
`;

/** position: x across the beam (-1, 1), y along it (0, 1). It turns about itself to face the eye. */
const BEAM_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 viewProjection;
uniform vec3 from;
uniform vec3 to;
uniform vec3 eye;
uniform float width;
varying vec2 vAt;
varying float vLong;
void main() {
  vec3 along = to - from;
  vLong = length(along);
  vec3 axis = along / vLong;
  vec3 p = from + along * position.y;
  vec3 side = normalize(cross(axis, eye - p));
  float wide = width * mix(1.0, 2.1, position.y * position.y) + 0.004 * distance(eye, p);
  vAt = position.xy;
  gl_Position = viewProjection * vec4(p + side * position.x * wide, 1.0);
}
`;

const BEAM_FRAGMENT = `
precision highp float;
varying vec2 vAt;
varying float vLong;
uniform float time;
uniform float health;
uniform float struck;
uniform float broken;
uniform float strength;
${NOISE}
void main() {
  float x = vAt.x;
  float far = vAt.y * vLong;
  float wander = (noise(vec3(far * 0.10 - time * 5.0, 0.0, 3.0)) - 0.5) * 0.5 + (noise(vec3(far * 0.35 - time * 9.0, 7.0, 0.0)) - 0.5) * 0.22;
  float thread = exp(-pow((x - wander) / 0.07, 2.0));
  float second = exp(-pow((x + wander * 1.4) / 0.045, 2.0)) * smoothstep(0.35, 0.8, noise(vec3(far * 0.06, time * 1.4, 1.0)));
  float glow = exp(-x * x * 7.0) * 0.16;
  float dark = exp(-x * x * 5.0) * 0.55 * (0.6 + 0.4 * noise(vec3(x * 2.0, far * 0.12 - time * 3.0, time * 0.4)));
  // Pulled up into the rift in slow gulps. As it weakens, it stutters.
  float gulp = 0.65 + 0.6 * pow(0.5 + 0.5 * sin(far * 0.07 - time * 4.2), 6.0);
  float stutter = mix(step(0.35, noise(vec3(time * 13.0, 0.0, 9.0))), 1.0, smoothstep(0.1, 0.5, health));
  vec3 cold = mix(vec3(1.0, 0.36, 0.2), vec3(0.56, 0.76, 1.0), smoothstep(0.15, 0.6, health));
  // Broken, it runs up out of the anchor's reach.
  float left = smoothstep(broken * 1.25 - 0.2, broken * 1.25, vAt.y + 1e-3) * step(broken, 0.999);
  float ends = smoothstep(1.0, 0.9, abs(x)) * smoothstep(1.0, 0.94, vAt.y) * left * (0.35 + 0.65 * stutter) * strength;
  vec3 light = cold * (thread * 1.1 * gulp + second * 0.7 + glow * gulp + struck * thread * 0.8) * ends;
  gl_FragColor = vec4(light, dark * ends);
}
`;

let registered = false;
function registerShaders(): void {
  if (registered) return;
  registered = true;
  const store = Effect.ShadersStore;
  store["riftAnchorVertexShader"] = VERTEX;
  store["riftAnchorFragmentShader"] = bladeFragment(`vec3(0.0, ${ANCHOR_CORE.toFixed(1)}, 0.0)`);
  store["riftBeamVertexShader"] = BEAM_VERTEX;
  store["riftBeamFragmentShader"] = BEAM_FRAGMENT;
}

/** How a beam is doing, 0 to 1 each. */
export interface BeamPose {
  /** Cold and steady at 1, red and stuttering near 0. */
  health: number;
  /** Lit up by a hit on what sends it. */
  struck: number;
  /** How far it has let go of its lower end. */
  broken: number;
  strength: number;
}

/** A thread of the rift's cold light between two points, in a sheath of dark. */
export class RiftBeam {
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;

  constructor(scene: Scene, from: Vector3, to: Vector3, width: number) {
    registerShaders();
    this.mesh = MeshBuilder.CreateGround("rift.beam", { width: 2, height: 1, subdivisionsX: 1, subdivisionsY: 24 }, scene);
    // The plane lies in x and z; the shader wants x and y, with y from 0 to 1.
    const flat = this.mesh.getVerticesData("position")!;
    for (let i = 0; i < flat.length; i += 3) {
      flat[i + 1] = flat[i + 2]! + 0.5;
      flat[i + 2] = 0;
    }
    this.mesh.setVerticesData("position", flat);
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.material = new ShaderMaterial("rift.beam", scene, "riftBeam", {
      attributes: ["position"],
      uniforms: ["viewProjection", "from", "to", "eye", "width", "time", "health", "struck", "broken", "strength"],
      needAlphaBlending: true,
    });
    this.material.alphaMode = Constants.ALPHA_PREMULTIPLIED;
    this.material.backFaceCulling = false;
    this.material.disableDepthWrite = true;
    this.aim(from, to);
    this.material.setFloat("width", width);
    this.mesh.material = this.material;
  }

  aim(from: Vector3, to: Vector3): void {
    this.material.setVector3("from", from);
    this.material.setVector3("to", to);
  }

  update(time: number, eye: Vector3, pose: BeamPose): void {
    const shown = pose.broken < 1 && pose.strength > 0;
    this.mesh.setEnabled(shown);
    if (!shown) return;
    this.material.setVector3("eye", eye);
    this.material.setFloat("time", time);
    for (const [name, value] of Object.entries(pose)) this.material.setFloat(name, value as number);
  }

  dispose(): void {
    this.mesh.dispose(false, true);
  }
}

export interface AnchorOptions {
  /** On the ground, under its core. */
  position: { x: number; y: number; z: number };
  /** Where its beam goes: the middle of the rift, and how far out from there it goes in. */
  rift: { x: number; y: number; z: number };
  riftRadius: number;
  /** Unit vector toward the sun. */
  sun: { x: number; y: number; z: number };
}

export class Anchor {
  /** Middle of the core. */
  readonly core: Vector3;
  private readonly root: TransformNode;
  private readonly body: Mesh;
  private readonly beam: RiftBeam;
  private readonly material: ShaderMaterial;
  private time: number;
  private struck = 0;
  private wake = 0;
  /** Seconds since it began to come apart. */
  private falling = -1;

  constructor(private readonly scene: Scene, { position, rift, riftRadius, sun }: AnchorOptions) {
    registerShaders();
    // Not in step with the others.
    this.time = Math.abs(position.x * 0.37 + position.z * 0.11) % 20;
    this.root = new TransformNode("rift.anchor", scene);
    this.root.position.set(position.x, position.y, position.z);
    this.core = this.root.position.add(new Vector3(0, ANCHOR_CORE, 0));

    this.body = new Mesh("rift.anchor.body", scene);
    anchorShape(position.x * 0.7 + position.z).applyToMesh(this.body);
    this.body.parent = this.root;
    this.body.isPickable = false;
    this.material = new ShaderMaterial("rift.anchor.body", scene, "riftAnchor", {
      attributes: ["position", "normal", "uv"],
      uniforms: ["world", "viewProjection", "time", "fall", "eye", "sun", "above", "below", "haze", "health", "struck", "wake"],
    });
    this.material.setVector3("sun", new Vector3(sun.x, sun.y, sun.z).normalize());
    this.material.backFaceCulling = false;
    this.body.material = this.material;

    const middle = new Vector3(rift.x, rift.y, rift.z);
    this.beam = new RiftBeam(scene, this.core, middle.add(this.core.subtract(middle).normalize().scaleInPlace(riftRadius * 0.9)), 2.6);
  }

  get fallen(): boolean {
    return this.falling >= 0;
  }

  /** It was shot. */
  hit(): void {
    this.struck = 1;
  }

  /** It is destroyed: the beam lets go, the core goes out, and the blades sink where they stand. */
  fall(): void {
    if (this.falling < 0) this.falling = 0;
  }

  /** `awake`: it can be shot at, and shows it. */
  update(dt: number, eye: Vector3, health: number, awake: boolean): void {
    this.time += dt;
    this.wake += (Number(awake) - this.wake) * Math.min(1, dt * 1.5);
    this.struck = Math.max(0, this.struck - dt * 5);
    if (this.falling >= 0) this.falling += dt;
    const fall = Math.max(0, this.falling) / ANCHOR_FALL_SEC;
    this.body.setEnabled(fall < 1);
    this.beam.update(this.time, eye, { health, struck: this.struck, broken: Math.max(0, this.falling) / BEAM_BREAK_SEC, strength: 1 });
    if (fall >= 1) return;
    const { scene, material } = this;
    const { fogColor, fogDensity } = scene;
    const hazy = scene.fogMode === 0 ? 0 : fogDensity;
    material.setVector4("haze", new Vector4(fogColor.r, fogColor.g, fogColor.b, hazy));
    material.setVector3("above", new Vector3(fogColor.r, fogColor.g, fogColor.b).scaleInPlace(hazy > 0 ? 1.1 : 0.3));
    material.setVector3("below", new Vector3(0.30, 0.15, 0.09));
    material.setFloat("fall", fall);
    material.setVector3("eye", eye);
    material.setFloat("time", this.time);
    material.setFloat("health", health);
    material.setFloat("struck", this.struck);
    material.setFloat("wake", this.wake);
  }

  dispose(): void {
    this.body.dispose(false, true);
    this.beam.dispose();
    this.root.dispose();
  }
}

/** Blades and core in one mesh. Every one is a little different, by `seed`. */
function anchorShape(seed: number): VertexData {
  const random = (n: number): number => {
    const s = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const uvs: number[] = [];
  for (let blade = 0; blade < BLADES; blade++) {
    const turn = ((blade + 0.35 * (random(blade) - 0.5)) / BLADES) * Math.PI * 2;
    const tall = BLADE_HEIGHT * (0.72 + 0.34 * random(blade + 10)) * (blade % 2 ? 0.8 : 1);
    const twist = 0.55 + 0.35 * random(blade + 20);
    const first = positions.length / 3;
    for (let ring = 0; ring <= RINGS; ring++) {
      const t = ring / RINGS;
      // Out of the ground close in, bellied out round the core, and hooked back over it.
      const out = 5.2 + 6.4 * Math.sin(Math.PI * Math.min(1, t * 1.08)) ** 0.8 - 3.4 * t ** 3;
      const y = -ROOT + (tall + ROOT) * (t - 0.06 * Math.sin(Math.PI * t));
      const a = turn + twist * t * t;
      // Broad and thin, with a sharp inner edge, tapering to a point.
      const wide = 2.5 * (1 - t) ** 0.62 * (1 + 0.35 * Math.sin(Math.PI * t)) + 0.02;
      const thick = 0.95 * (1 - t) ** 0.8 + 0.015;
      const face = a + 0.35 + 0.5 * t;
      for (let side = 0; side < SIDES; side++) {
        const s = (side / SIDES) * Math.PI * 2;
        const u = Math.cos(s) * wide * (1 + 0.18 * Math.sin(ring * 1.7 + blade));
        const v = Math.sin(s) * thick;
        // `u` runs outwards, `v` sideways.
        positions.push(Math.cos(a) * out + Math.cos(face) * u - Math.sin(face) * v, y, Math.sin(a) * out + Math.sin(face) * u + Math.cos(face) * v);
        uvs.push(t, blade);
      }
    }
    for (let ring = 0; ring < RINGS; ring++) {
      for (let side = 0; side < SIDES; side++) {
        const a = first + ring * SIDES + side;
        const b = first + ring * SIDES + ((side + 1) % SIDES);
        indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
      }
    }
  }
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const ball = VertexData.CreateIcoSphere({ radius: CORE, subdivisions: 6, flat: false });
  const first = positions.length / 3;
  for (let i = 0; i < ball.positions!.length; i += 3) {
    positions.push(ball.positions![i]!, ball.positions![i + 1]! + ANCHOR_CORE, ball.positions![i + 2]!);
    uvs.push(0, -1);
  }
  normals.push(...(ball.normals as number[]));
  for (const i of ball.indices!) indices.push(first + i);
  const data = new VertexData();
  data.positions = positions;
  data.normals = normals;
  data.uvs = uvs;
  data.indices = indices;
  return data;
}
