import { Color3, Matrix, PBRMaterial, TransformNode, Vector3, type InstancedMesh, type Material, type Mesh, type Scene } from "@babylonjs/core";
import type { ModuleConfig } from "@space-arena/shared";
import type { AssetRegistry, ModuleModel, ModulePart } from "../core/AssetRegistry.js";
import { materialNamed } from "./landingGear.js";

/**
 * The 3D module on a hardpoint: a fixed base, and a head that turns to face its
 * target. An engine is all base, once around each nozzle. Every hull has its own version of each module (`tools/module-kit`),
 * cut from that hull's own texture sheet, so it wears whatever paint the ship does.
 */

type Group = ModulePart["group"];

const lights = new WeakMap<Scene, Map<string, Material>>();
const wardrobes = new WeakMap<Mesh, Map<string, ModulePart[]>>();

/** Glow-layer colour of each light the kit uses; the lamp itself is painted on its vertices. */
const GLOWS: Record<string, string> = {
  GLOW_BLUE: "#2f9bff", GLOW_ORANGE: "#ff7a1c", GLOW_CYAN: "#1fe0c8", GLOW_GREEN: "#46e052", GLOW_RED: "#ff3a28",
};

function cached<K extends object, V>(store: WeakMap<K, Map<string, V>>, owner: K): Map<string, V> {
  let map = store.get(owner);
  if (!map) store.set(owner, (map = new Map()));
  return map;
}

function lightNamed(scene: Scene, name: string): Material {
  const made = cached(lights, scene);
  let light = made.get(name) as PBRMaterial | undefined;
  if (!light) {
    light = new PBRMaterial(name, scene);
    light.unlit = true;
    light.albedoColor = Color3.White();
    light.metallic = 0;
    light.metadata = { glow: Color3.FromHexString(GLOWS[name] ?? "#ffffff").toLinearSpace() };
    made.set(name, light);
  }
  return light;
}

/** The model wearing one hull's materials, shared by every ship drawn from that hull and freed with it. */
function dressed(scene: Scene, path: string, model: ModuleModel, hull: Mesh): readonly ModulePart[] {
  const fresh = !wardrobes.has(hull);
  const wardrobe = cached(wardrobes, hull);
  if (fresh) {
    hull.onDisposeObservable.addOnce(() => {
      for (const parts of wardrobe.values()) for (const part of parts) part.mesh.dispose(false, false);
      wardrobe.clear();
    });
  }
  let parts = wardrobe.get(path);
  if (!parts) {
    parts = [];
    for (const part of model.parts) {
      const glows = part.materialName.startsWith("GLOW");
      const material = glows ? lightNamed(scene, part.materialName) : materialNamed(hull, part.materialName);
      if (!material) continue;
      const mesh = part.mesh.clone(`module.${hull.name}.${path}.${part.mesh.name}`, null, true);
      mesh.material = material;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      parts.push({ ...part, mesh });
    }
    wardrobe.set(path, parts);
  }
  return parts;
}

/** What a mounted module does with itself. */
export type HeadMotion = "aim" | "spin" | "still";

export function headMotionOf(module: ModuleConfig | null | undefined): HeadMotion {
  if (!module || module.family === "engine") return "still";
  return module.fire || module.slow ? "aim" : "spin";
}

const PITCH_DOWN = -0.14;
const PITCH_UP = 1.3;
/** How fast a head catches up with its target (1/s), and the fastest it can swing (rad/s). */
const AIM_GAIN = 9;
const AIM_RATE = 6;
const RECOIL = 0.03;

const inverse = new Matrix();
const local = new Vector3();

/** Shortest signed way round from one bearing to another. */
export function turnToward(from: number, to: number, gain: number, maxStep: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  else if (delta < -Math.PI) delta += Math.PI * 2;
  return from + Math.max(-maxStep, Math.min(maxStep, delta * Math.min(1, gain)));
}

export class ModuleMount {
  private readonly head: TransformNode;
  private readonly groups: Record<Group, InstancedMesh[]> = { base: [], head: [], far: [] };
  private readonly pivot = new Vector3();
  private muzzles: readonly Vector3[] = [];
  private nextMuzzle = 0;
  private yaw = 0;
  private pitch = 0;
  private recoil = 0;
  private level: "near" | "far" | "hidden" = "near";
  private disposed = false;
  /** Resolves once the model is on the ship; false when it never will be. */
  readonly ready: Promise<boolean>;

  constructor(
    assets: AssetRegistry,
    /** The hardpoint, posed by the ship config. */
    readonly socket: TransformNode,
    hull: Mesh,
    path: string,
    private readonly motion: HeadMotion,
    name: string,
  ) {
    const scene = socket.getScene();
    this.head = new TransformNode(`${name}.head`, scene);
    this.head.parent = socket;
    this.ready = assets.ensureModule(path).then((model) => {
      if (!model || this.disposed || hull.isDisposed()) return false;
      this.pivot.copyFrom(model.pivot);
      this.head.position.copyFrom(model.pivot);
      this.muzzles = model.muzzles;
      for (const { group, mesh } of dressed(scene, path, model, hull)) {
        const part = mesh.createInstance(`${name}.${group}`);
        part.isPickable = false;
        part.parent = group === "head" ? this.head : socket;
        this.groups[group].push(part);
      }
      this.show(this.level);
      return true;
    });
  }

  get meshes(): readonly InstancedMesh[] {
    return [...this.groups.base, ...this.groups.head];
  }

  /** Near: base and turning head. Far: one plain piece. */
  show(level: "near" | "far" | "hidden"): void {
    this.level = level;
    for (const part of this.groups.base) part.setEnabled(level === "near");
    for (const part of this.groups.head) part.setEnabled(level === "near");
    for (const part of this.groups.far) part.setEnabled(level === "far");
  }

  get shown(): "near" | "far" | "hidden" {
    return this.level;
  }

  kick(): void {
    this.recoil = 1;
  }

  /**
   * One frame of the head. `target` is a world position, null for straight ahead;
   * `drop` is how far it is sunk into its base and `spin` a leftover twist, both
   * from the deploy animation; `power` 0..1 drives the turning of shields and fields.
   */
  update(dt: number, target: Vector3 | null, drop: number, spin: number, power: number): void {
    if (this.level !== "near") return;
    if (this.motion === "spin") {
      this.yaw = (this.yaw + dt * (0.35 + 2.4 * power)) % (Math.PI * 2);
    } else if (this.motion === "aim") {
      let yaw = 0;
      let pitch = 0;
      if (target) {
        this.socket.getWorldMatrix().invertToRef(inverse);
        Vector3.TransformCoordinatesToRef(target, inverse, local).subtractInPlace(this.pivot);
        yaw = Math.atan2(local.x, local.z);
        pitch = Math.max(PITCH_DOWN, Math.min(PITCH_UP, Math.atan2(local.y, Math.hypot(local.x, local.z))));
      }
      this.yaw = turnToward(this.yaw, yaw, AIM_GAIN * dt, AIM_RATE * dt);
      this.pitch = turnToward(this.pitch, pitch, AIM_GAIN * dt, AIM_RATE * dt);
    }
    this.recoil *= Math.exp(-dt * 11);
    const back = this.recoil * RECOIL;
    const flat = Math.cos(this.pitch);
    this.head.position.set(
      this.pivot.x - Math.sin(this.yaw) * flat * back,
      this.pivot.y - drop - Math.sin(this.pitch) * back,
      this.pivot.z - Math.cos(this.yaw) * flat * back,
    );
    this.head.rotation.set(-this.pitch, this.yaw + spin, 0);
  }

  /** World position a shot leaves from: barrels take turns when `advance` is set. False before the model is in. */
  muzzleTo(out: Vector3, advance = false): boolean {
    const muzzle = this.muzzles[this.nextMuzzle % Math.max(1, this.muzzles.length)];
    if (!muzzle) return false;
    if (advance) this.nextMuzzle++;
    Vector3.TransformCoordinatesToRef(muzzle, this.head.computeWorldMatrix(true), out);
    return true;
  }

  dispose(): void {
    this.disposed = true;
    for (const group of Object.values(this.groups)) for (const part of group) part.dispose();
    this.head.dispose();
  }
}
