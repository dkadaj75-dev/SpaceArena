import {
  Constants,
  Effect,
  Matrix,
  MeshBuilder,
  ShaderMaterial,
  Vector3,
  type AbstractMesh,
  type Mesh,
  type Scene,
  type TransformNode,
} from "@babylonjs/core";
import type { Exhaust, ExhaustPreset, ModuleConfig } from "@space-arena/shared";

/**
 * The engine flame that ships with the artifact hulls ("AuroraPlume"), ported
 * to the game: each nozzle is a box whose fragment shader marches through a
 * parametric jet with a hot core, a cooler sheath, turbulence and shock
 * diamonds. The maths is the model viewer's own, so a hull's flame looks the
 * same here as it does there.
 *
 * Two shared materials serve every plume in the scene (camera outside the box
 * and camera inside it); everything that varies per nozzle is written when that
 * nozzle's mesh binds. No plume compiles or owns a shader of its own.
 */

type Rgb = readonly [number, number, number];

interface PlumeLook {
  core: Rgb;
  flame: Rgb;
  edge: Rgb;
  spread: number;
  turbulence: number;
  shock: number;
  falloff: number;
}

function linear(hex: string): Rgb {
  const channel = (at: number): number => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return [channel(1), channel(3), channel(5)];
}

function look(core: string, flame: string, edge: string, spread: number, turbulence: number, shock: number, falloff: number): PlumeLook {
  return { core: linear(core), flame: linear(flame), edge: linear(edge), spread, turbulence, shock, falloff };
}

const PRESETS: Record<ExhaustPreset, PlumeLook> = {
  ion: look("#e4f4ff", "#2b8cff", "#1a2fd0", 0.55, 0.3, 0.75, 1.35),
  afterburner: look("#fff1cf", "#ff7a1c", "#b3200a", 0.8, 0.55, 1.1, 1.15),
  plasma: look("#fbe6ff", "#b046ff", "#4416c9", 0.6, 0.45, 0.6, 1.3),
  fusion: look("#efffe6", "#35e07a", "#0a6d63", 0.5, 0.25, 0.5, 1.6),
  crimson: look("#ffe3dc", "#ff2f3c", "#6d0830", 0.65, 0.5, 0.9, 1.2),
  vacuum: look("#eaf6ff", "#6db8ff", "#2a48b8", 2.6, 0.12, 0.1, 2.2),
};

const CORE_SIZE = 0.42;
const SOFTNESS = 0.6;
const SHOCK_SPACING = 1.5;
const FLICKER = 0.05;
/** Pattern speed in nozzle radii per second (9 m/s through a 0.3 m nozzle). */
const FLOW_RADII_PER_SECOND = 30;
/** Below this throttle the engine is off. */
const MIN_THROTTLE = 0.003;

const VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
uniform vec3 uBox;
varying vec3 vP;
void main(){ vP = position * uBox; gl_Position = worldViewProjection * vec4(position, 1.); }
`;

const FRAGMENT = `
precision highp float;
varying vec3 vP;
uniform vec3 uCam, uBox, uCore, uFlame, uEdge;
uniform vec4 uA;   // length, radius, spread, coreSize
uniform vec4 uB;   // falloff, softness, shockStrength, shockSpacing
uniform vec4 uC;   // turbulence, steps, flow offset, brightness
float h3(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
vec3 emitAt(vec3 p){
  float z = -p.z, t = z / uA.x;
  if (t <= 0. || t >= 1.) return vec3(0.);
  vec2 q = p.xy;
  float r0 = uA.y, R = r0 * mix(1., uA.z, pow(t, .8));
  float cell = z / (r0 * uB.w), fade = exp(-cell * .30);
  R *= 1. + .13 * min(uB.z, 1.) * cos(cell * 6.2832) * fade;
  vec3 np = vec3(q * 2.6 / r0, (z / r0 - uC.z) * 1.1);
  float n = vn(np) * .65 + vn(np * 2.3 + 7.) * .35 - .5;
  float amp = uC.x * smoothstep(.0, .55, t);
  float x = length(q) / R * (1. + amp * n * 1.7);
  float body = 1. - smoothstep(1. - uB.y * .95, 1.05, x);
  float ax = pow(1. - t, uB.x) * smoothstep(0., .02, t);
  float s = (x - .86) * 5.;
  float sheath = exp(-s * s) * .20 * (1. - t);
  float c0 = x / max(uA.w * mix(1., .45, t), .02);
  float core = exp(-c0 * c0) * pow(1. - t, uB.x * 1.5);
  float k = abs(fract(cell - .10) - .5) * 2.;
  float dia = (1. - smoothstep(.0, .62, k * .62 + x * 1.05)) * fade * uB.z * smoothstep(.25, .7, cell) * (1. - smoothstep(.6, 1., t));
  float d = (body * ax * .55 + sheath) * (1. + amp * n * 2.2);
  vec3 c = mix(uEdge, uFlame, smoothstep(.0, .75, body * (1. - t * .75)));
  return max(c * d, 0.) + (uFlame * .55 + uCore) * core * .80 + uCore * dia * 2.1;
}
void main(){
  vec3 rd = normalize(vP - uCam), inv = 1. / (rd + vec3(1e-6));
  vec3 a = (vec3(-uBox.xy, -uBox.z) - uCam) * inv, b = (vec3(uBox.xy, 0.) - uCam) * inv, mn = min(a, b), mx = max(a, b);
  float t0 = max(max(max(mn.x, mn.y), mn.z), 0.), t1 = min(min(mx.x, mx.y), mx.z);
  if (t1 <= t0) discard;
  float dt = (t1 - t0) / uC.y;
  float s = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  vec3 acc = vec3(0.);
  for (int i = 0; i < 40; i++) { if (float(i) >= uC.y) break; acc += emitAt(uCam + rd * s); s += dt; }
  acc *= dt / uA.y * uC.w;
  gl_FragColor = vec4(pow(1. - exp(-acc * 1.2), vec3(1. / 2.2)), 1.);
}
`;

const UNIFORMS = ["worldViewProjection", "uCam", "uBox", "uCore", "uFlame", "uEdge", "uA", "uB", "uC"];

interface PlumeMaterials {
  outside: ShaderMaterial;
  inside: ShaderMaterial;
}

const materials = new WeakMap<Scene, PlumeMaterials>();
const plumeOf = new WeakMap<AbstractMesh, Nozzle>();
const inverse = new Matrix();
const cameraLocal = new Vector3();

function materialsFor(scene: Scene): PlumeMaterials {
  const cached = materials.get(scene);
  if (cached) return cached;
  Effect.ShadersStore["enginePlumeVertexShader"] = VERTEX;
  Effect.ShadersStore["enginePlumeFragmentShader"] = FRAGMENT;
  const make = (name: string, inside: boolean): ShaderMaterial => {
    const material = new ShaderMaterial(name, scene, "enginePlume", {
      attributes: ["position"],
      uniforms: UNIFORMS,
      needAlphaBlending: true,
    });
    material.alphaMode = Constants.ALPHA_ONEONE;
    material.disableDepthWrite = true;
    material.backFaceCulling = true;
    // From inside the box its front faces are behind the camera.
    material.cullBackFaces = !inside;
    material.onBindObservable.add((mesh) => {
      const effect = material.getEffect();
      const nozzle = plumeOf.get(mesh);
      const camera = scene.activeCamera;
      if (!effect || !nozzle || !camera) return;
      // Resolved at bind time, against the exact matrices being drawn with.
      mesh.getWorldMatrix().invertToRef(inverse);
      Vector3.TransformCoordinatesToRef(camera.globalPosition, inverse, cameraLocal);
      const u = nozzle.uniforms;
      const p = nozzle.look;
      effect.setFloat3("uCam", cameraLocal.x * u.width, cameraLocal.y * u.width, cameraLocal.z * u.length);
      effect.setFloat3("uBox", u.width, u.width, u.length);
      effect.setFloat3("uCore", p.core[0], p.core[1], p.core[2]);
      effect.setFloat3("uFlame", p.flame[0], p.flame[1], p.flame[2]);
      effect.setFloat3("uEdge", p.edge[0], p.edge[1], p.edge[2]);
      effect.setFloat4("uA", u.length, nozzle.radius, p.spread, CORE_SIZE);
      effect.setFloat4("uB", p.falloff, SOFTNESS, u.shock, SHOCK_SPACING);
      effect.setFloat4("uC", p.turbulence, u.steps, u.flow, u.brightness);
    });
    return material;
  };
  const made = { outside: make("mat.plume.outside", false), inside: make("mat.plume.inside", true) };
  materials.set(scene, made);
  scene.onDisposeObservable.addOnce(() => materials.delete(scene));
  return made;
}

/** Length and brightness of a flame at a (smoothed) throttle and boost. Pure. */
export function plumeOutput(throttle: number, boost: number): { length: number; brightness: number; shock: number } {
  const t = Math.min(1, Math.max(0, throttle));
  const b = Math.min(1, Math.max(0, boost));
  return {
    length: (0.1 + 0.9 * Math.pow(t, 0.85)) * (1 + 0.55 * b),
    brightness: (0.02 + 0.98 * Math.pow(t, 1.35)) * (1 + 0.7 * b),
    shock: Math.min(1, Math.max(0, (t - 0.3) / 0.5)) * (1 + 0.4 * b),
  };
}

/** Ray-march samples for a tier's budget, thinned out with distance. */
export function plumeSteps(budgetMultiplier: number, distance: number): number {
  const near = Math.round(8 + 14 * Math.min(1.25, Math.max(0, budgetMultiplier)));
  if (distance > 60) return 8;
  return distance > 25 ? Math.max(8, Math.round(near * 0.6)) : near;
}

interface Nozzle {
  mesh: Mesh;
  radius: number;
  fullLength: number;
  look: PlumeLook;
  phase: number;
  uniforms: { width: number; length: number; shock: number; flow: number; brightness: number; steps: number };
}

/** What the fitted engine makes of the hull's flame, each against 1. */
export type EngineFlame = NonNullable<NonNullable<ModuleConfig["render"]>["flame"]>;
const AS_DRAWN: EngineFlame = { length: 1, brightness: 1, shock: 1 };

/** Every engine flame on one ship. */
export class EnginePlumes {
  /** Set when an engine is fitted. */
  flame: EngineFlame | undefined;
  private readonly nozzles: Nozzle[] = [];
  private throttle = 0;
  private boost = 0;
  private time = Math.random() * 10;

  constructor(
    private readonly scene: Scene,
    parent: TransformNode,
    exhaust: Exhaust,
    private readonly budgetMultiplier: number,
    /** A livery's propulsion colours, replacing the preset's. */
    tint?: { core: string; flame: string },
  ) {
    const shared = materialsFor(scene);
    const preset = PRESETS[exhaust.preset];
    const valid = /^#[0-9a-f]{6}$/i;
    const style =
      tint && valid.test(tint.core) && valid.test(tint.flame)
        ? { ...preset, core: linear(tint.core), flame: linear(tint.flame), edge: linear(tint.flame).map((c) => c * 0.45) as unknown as Rgb }
        : preset;
    exhaust.nozzles.forEach((nozzle, index) => {
      const mesh = MeshBuilder.CreateBox(`plume.${parent.name}.${index}`, { width: 2, height: 2, depth: 1 }, scene);
      mesh.bakeTransformIntoVertices(Matrix.Translation(0, 0, -0.5));
      mesh.position.set(nozzle.pos[0], nozzle.pos[1], nozzle.pos[2]);
      mesh.parent = parent;
      mesh.isPickable = false;
      mesh.material = shared.outside;
      mesh.setEnabled(false);
      const built: Nozzle = {
        mesh,
        radius: nozzle.radius,
        fullLength: nozzle.length,
        look: style,
        phase: index * 1.7,
        uniforms: { width: nozzle.radius * Math.max(1, style.spread) * 1.45, length: nozzle.length, shock: 0, flow: 0, brightness: 0, steps: 8 },
      };
      plumeOf.set(mesh, built);
      this.nozzles.push(built);
    });
  }

  /** Advance the flame. `visible` is the ship's effect-culling verdict. */
  update(throttle: number, boost: number, dtMs: number, visible: boolean): void {
    const dt = Math.min(0.1, Math.max(0, dtMs / 1000));
    const ease = 1 - Math.exp(-dt * 9);
    this.throttle += (Math.min(1, Math.max(0, throttle)) - this.throttle) * ease;
    this.boost += (Math.min(1, Math.max(0, boost)) - this.boost) * ease;
    this.time += dt;
    const lit = visible && this.throttle > MIN_THROTTLE;
    const out = plumeOutput(this.throttle, this.boost);
    const engine = this.flame ?? AS_DRAWN;
    const camera = this.scene.activeCamera;
    for (const nozzle of this.nozzles) {
      nozzle.mesh.setEnabled(lit);
      if (!lit) continue;
      const t = this.time + nozzle.phase;
      const flicker = 1 + FLICKER * (Math.sin(t * 61) * 0.5 + Math.sin(t * 37.3 + 1.7) * 0.3 + Math.sin(t * 97.1) * 0.2);
      const u = nozzle.uniforms;
      u.length = nozzle.fullLength * engine.length * out.length * (1 + (flicker - 1) * 0.6);
      u.brightness = out.brightness * engine.brightness * flicker;
      u.shock = nozzle.look.shock * engine.shock * out.shock;
      u.flow = (u.flow + dt * FLOW_RADII_PER_SECOND * (0.35 + 0.65 * this.throttle + 0.6 * this.boost)) % 4096;
      nozzle.mesh.scaling.set(u.width, u.width, u.length);
      if (!camera) continue;
      const world = nozzle.mesh.computeWorldMatrix(true);
      u.steps = plumeSteps(this.budgetMultiplier, Vector3.Distance(camera.globalPosition, nozzle.mesh.absolutePosition));
      world.invertToRef(inverse);
      Vector3.TransformCoordinatesToRef(camera.globalPosition, inverse, cameraLocal);
      const inside =
        Math.abs(cameraLocal.x) < 1.2 && Math.abs(cameraLocal.y) < 1.2 && cameraLocal.z < 0.1 && cameraLocal.z > -1.1;
      const shared = materialsFor(this.scene);
      nozzle.mesh.material = inside ? shared.inside : shared.outside;
    }
  }

  /** Flames currently drawn (tests, dev probe). */
  get litCount(): number {
    return this.nozzles.filter((n) => n.mesh.isEnabled(false)).length;
  }

  dispose(): void {
    // Shared materials outlive any one ship.
    for (const nozzle of this.nozzles) nozzle.mesh.dispose(false, false);
    this.nozzles.length = 0;
  }
}
