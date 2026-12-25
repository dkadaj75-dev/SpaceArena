import {
  Color3,
  Color4,
  DirectionalLight,
  MeshBuilder,
  ParticleSystem,
  Quaternion,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
  type Mesh,
  type Scene,
} from "@babylonjs/core";
import type { ShipSnapshot } from "@space-arena/shared";
import type { ViewManager } from "../EntityView.js";
import { EnginePlumes } from "../juice/EnginePlume.js";
import { hangLandingGear } from "../landingGear.js";
import { getParticleTexture } from "../particleTexture.js";
import type { ParticleQuality } from "../ShipSocketRig.js";
import { getSmokeTexture, SMOKE_SPRITE } from "../smokeTexture.js";

/** How far down a deck is looked for, and where it is taken to be if there is none. */
const DECK_REACH = 12;
const DECK_BELOW = 2.8;
/** The ship's weight presses the legs this far in. They come out again before the feet leave the deck. */
const SETTLE = 0.05;
/** A leg folds past level, and goes this share of its length up into the hull. */
const FOLD_RAD = 1.72;
const STOW = 0.24;
/** The legs go one after the other: how much later each starts, as a share of the whole fold. */
const LEG_LAG = 0.16;
/** On lift jets, a ship is never quite still. */
const SWAY = { roll: 0.022, pitch: 0.014, y: 0.035 } as const;
/** The engines, standing and by the time the ship hangs over its pad. */
const IDLE = 0;
const HOVER = 0.34;
/** What the bay's own lamps put on the ship. The bay is painted with their light, but nothing in it shines. */
const LAMP = { towards: [0.35, -0.8, -0.55], intensity: 2.2, colour: new Color3(0.86, 0.94, 1) } as const;
/** Seconds the jets and the haze take to go once the ship has. */
const LEAVE_SEC = 0.6;

const smooth = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

export interface TakeoffPose {
  /** From standing on the deck (0) to hanging over the launch pad (1). */
  rise: number;
  /** From legs down (0) to legs stowed (1). */
  gear: number;
}

interface Leg {
  /** At the top of the leg. */
  knee: TransformNode;
  height: number;
  length: number;
  /** Which way it folds: 1 forward, -1 back. */
  way: number;
  lag: number;
}

/**
 * The one gear model cut into its legs: whatever stands under the front half of
 * its footprint is the nose leg, the rest a main leg on either side.
 */
export function legTriangles(positions: ArrayLike<number>, indices: ArrayLike<number>): number[][] {
  let front = -Infinity;
  let back = Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    front = Math.max(front, positions[i]!);
    back = Math.min(back, positions[i]!);
  }
  const legs: number[][] = [[], [], []];
  for (let i = 0; i < indices.length; i += 3) {
    let x = 0;
    let z = 0;
    for (let k = 0; k < 3; k++) {
      x += positions[indices[i + k]! * 3]! / 3;
      z += positions[indices[i + k]! * 3 + 2]! / 3;
    }
    legs[z > (front + back) / 2 ? 0 : x < 0 ? 1 : 2]!.push(indices[i]!, indices[i + 1]!, indices[i + 2]!);
  }
  return legs.filter((leg) => leg.length > 0);
}

/**
 * The pilot's own ship before the launch: standing on its landing gear, then
 * rising on its lift jets while the legs fold away. All of it is drawn on top of
 * the ship the sim holds on its pad, which is where the last of it ends.
 */
export class Takeoff {
  private gear: Mesh | null = null;
  private dressed: { node: TransformNode; gear: Mesh | null; legs: Leg[]; mount: TransformNode; jets: EnginePlumes | null; foot: number } | null = null;
  private shadow: Mesh | null = null;
  private haze: ParticleSystem | null = null;
  private readonly lamp: DirectionalLight;
  private time = 0;
  private leaving = -1;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly view: Pick<ViewManager, "drawn" | "staged">,
    /** The gear of this ship, legs down (`loadLandingGear`). */
    gear: Promise<Mesh | null>,
    private readonly particles: ParticleQuality,
    /** The top of whatever is under a point. */
    private readonly deckUnder: (at: Vector3, reach: number) => number | null,
  ) {
    void gear.then((legs) => (this.gear = legs));
    this.lamp = new DirectionalLight("takeoff.lamp", new Vector3(LAMP.towards[0], LAMP.towards[1], LAMP.towards[2]), scene);
    this.lamp.diffuse = this.lamp.specular = LAMP.colour;
    this.lamp.includedOnlyMeshes = [];
    this.lamp.intensity = LAMP.intensity;
  }

  /** The ship is on its way: let go of it, and let the jets and the haze die down. */
  leave(): void {
    if (this.leaving >= 0) return;
    this.leaving = 0;
    this.view.staged = null;
  }

  update(dt: number, ship: ShipSnapshot, pose: TakeoffPose): void {
    const drawn = this.view.drawn(ship.id);
    if (!drawn || this.disposed) return;
    this.time += dt;
    if (this.leaving >= 0) {
      this.leaving += dt;
      const left = 1 - this.leaving / LEAVE_SEC;
      this.dressed?.jets?.update(0, 0, dt * 1000, left > 0);
      this.lamp.intensity = LAMP.intensity * Math.max(0, left);
      if (this.shadow) this.shadow.visibility = Math.min(this.shadow.visibility, Math.max(0, left));
      if (this.haze) this.haze.emitRate = 0;
      return;
    }
    if (this.dressed?.node !== drawn.node || this.dressed.gear !== this.gear) this.dress(drawn.node, drawn.hull);
    const { legs, jets, foot } = this.dressed!;
    const { x, y, z } = ship.pos;
    const deck = this.deckUnder(new Vector3(x, y, z), DECK_REACH) ?? y - DECK_BELOW;

    const rise = smooth(pose.rise);
    const standing = deck + foot - SETTLE;
    const lifted = Math.max(0, y - standing) * rise;
    const free = Math.min(1, lifted / 0.6) * (1 - smooth((pose.rise - 0.86) / 0.14));
    const at = standing + lifted + free * SWAY.y * Math.sin(this.time * 1.7);
    const tilt = Quaternion.RotationYawPitchRoll(
      0,
      free * SWAY.pitch * Math.sin(this.time * 1.13 + 1),
      free * SWAY.roll * Math.sin(this.time * 0.83),
    );
    // Kept by the view for the next frames, and put on now: this one has already been posed.
    const node = drawn.node;
    const throttle = IDLE + (HOVER - IDLE) * smooth(pose.rise * 1.6);
    if (!this.view.staged) node.rotationQuaternion?.multiplyInPlace(tilt);
    this.view.staged = { id: ship.id, throttle, lift: at - y, tilt };
    node.position.y = at;

    const pressed = Math.max(0, SETTLE - lifted);
    for (const leg of legs) {
      const fold = smooth(pose.gear * (1 + 2 * LEG_LAG) - leg.lag);
      leg.knee.setEnabled(fold < 1);
      leg.knee.rotation.x = -leg.way * FOLD_RAD * fold;
      leg.knee.position.y = leg.height + pressed + leg.length * STOW * smooth(fold * 1.6 - 0.6);
    }

    // The jets carry it: full as it comes off the deck, less once it hangs.
    const thrust = smooth(pose.rise * 9) * (1 - 0.35 * rise);
    jets?.update(thrust, 0, dt * 1000, thrust > 0);
    this.updateDeck(new Vector3(x, deck, z), ship.heading, (at - standing) / 2.4, thrust);
  }

  private updateDeck(at: Vector3, heading: number, height: number, thrust: number): void {
    const { scene, particles } = this;
    if (!this.shadow) {
      this.shadow = MeshBuilder.CreateGround("takeoff.shadow", { width: 1, height: 1 }, scene);
      this.shadow.isPickable = false;
      const material = new StandardMaterial("takeoff.shadow", scene);
      material.disableLighting = true;
      material.emissiveColor = material.diffuseColor = material.specularColor = Color3.Black();
      material.opacityTexture = getParticleTexture(scene);
      material.zOffset = -2;
      this.shadow.material = material;
    }
    this.shadow.position.copyFrom(at);
    this.shadow.position.y += 0.02;
    this.shadow.rotation.y = Math.PI / 2 - heading;
    this.shadow.scaling.set(3 + height, 1, 4.2 + height);
    this.shadow.visibility = 0.95 - 0.6 * Math.min(1, height);

    if (!particles.enabled) return;
    this.haze ??= newHaze(scene, particles.budgetMultiplier);
    (this.haze.emitter as Vector3).copyFrom(at);
    this.haze.emitRate = 70 * particles.budgetMultiplier * thrust * (1 - 0.75 * Math.min(1, height));
  }

  /** Hang the legs and the jets on the hull. */
  private dress(node: TransformNode, hull: Mesh): void {
    this.undress();
    const legs: Leg[] = [];
    let foot = 0;
    const { gear, scene, particles } = this;
    const positions = gear?.getVerticesData(VertexBuffer.PositionKind);
    const indices = gear?.getIndices();
    if (gear && positions && indices) {
      const parts = legTriangles(positions, indices);
      parts.forEach((triangles, i) => {
        const low = new Vector3(Infinity, Infinity, Infinity);
        const high = low.scale(-1);
        for (const v of triangles) {
          const point = Vector3.FromArray(positions as number[], v * 3);
          low.minimizeInPlace(point);
          high.maximizeInPlace(point);
        }
        const hinge = new Vector3((low.x + high.x) / 2, high.y, (low.z + high.z) / 2);
        const knee = new TransformNode(`takeoff.leg.${i}`, scene);
        knee.parent = node;
        knee.position.copyFrom(hinge);
        const mesh = hangLandingGear(gear, hull, knee);
        mesh.makeGeometryUnique();
        mesh.setIndices(triangles);
        mesh.position.copyFrom(hinge).scaleInPlace(-1);
        foot = Math.max(foot, -low.y);
        // The main legs first and the nose leg last, all of them towards the middle of the hull.
        const front = i === 0 && parts.length > 1;
        legs.push({ knee, height: hinge.y, length: high.y - low.y, way: front ? -1 : 1, lag: (front ? 2 : i - 1) * LEG_LAG });
      });
    }
    let jets: EnginePlumes | null = null;
    const mount = new TransformNode("takeoff.jets", scene);
    mount.parent = node;
    mount.rotation.x = -Math.PI / 2;
    if (particles.enabled) {
      const { minimum, maximum } = hull.getBoundingInfo();
      const nozzles = [-1, 1].flatMap((side) =>
        [0.34, -0.42].map((z) => ({
          // The mount is on its back: its own up is the hull's tail, and its nose the hull's roof.
          pos: [side * maximum.x * 0.2, -maximum.z * z, minimum.y * 0.52] as [number, number, number],
          radius: 0.042,
          length: 0.5,
        })),
      );
      jets = new EnginePlumes(scene, mount, { preset: "ion", nozzles }, particles.budgetMultiplier);
    }
    // A copy is lit by whatever lights the model it was made from.
    const parts = [hull, ...hull.getLODLevels().flatMap(({ mesh }) => (mesh ? [mesh] : [])), ...node.getChildMeshes()];
    this.lamp.includedOnlyMeshes = parts.filter((mesh) => !mesh.name.startsWith("plume."));
    this.dressed = { node, gear, legs, mount, jets, foot: foot || 0.5 };
  }

  private undress(): void {
    if (!this.dressed) return;
    const { legs, mount, jets } = this.dressed;
    jets?.dispose();
    mount.dispose();
    for (const { knee } of legs) knee.dispose();
    this.dressed = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lamp.dispose();
    this.view.staged = null;
    this.undress();
    this.shadow?.dispose(false, false);
    this.shadow?.material?.dispose(true, false);
    this.haze?.dispose(false);
  }
}

/** What the lift jets blow off the deck: low, and outwards. */
function newHaze(scene: Scene, budget: number): ParticleSystem {
  const system = new ParticleSystem("takeoff.haze", Math.max(8, Math.round(130 * budget)), scene);
  system.particleTexture = getSmokeTexture(scene);
  system.isAnimationSheetEnabled = true;
  system.spriteCellWidth = system.spriteCellHeight = SMOKE_SPRITE.cell;
  system.startSpriteCellID = 0;
  system.endSpriteCellID = SMOKE_SPRITE.count - 1;
  system.spriteRandomStartCell = true;
  system.spriteCellChangeSpeed = 0;
  system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  system.emitter = Vector3.Zero();
  system.createCylinderEmitter(0.7, 0.05, 0.6, 0.12);
  system.minLifeTime = 0.8;
  system.maxLifeTime = 1.7;
  system.minEmitPower = 1.6;
  system.maxEmitPower = 3.8;
  system.minInitialRotation = 0;
  system.maxInitialRotation = Math.PI * 2;
  system.minAngularSpeed = -0.4;
  system.maxAngularSpeed = 0.4;
  system.gravity = new Vector3(0, 0.25, 0);
  system.addSizeGradient(0, 0.3, 0.5);
  system.addSizeGradient(1, 1.6, 2.6);
  const tone = (alpha: number): Color4 => new Color4(0.62, 0.68, 0.76, alpha);
  system.addColorGradient(0, tone(0));
  system.addColorGradient(0.12, tone(0.16), tone(0.24));
  system.addColorGradient(1, tone(0));
  system.updateSpeed = 1 / 60;
  system.emitRate = 0;
  system.start();
  return system;
}
