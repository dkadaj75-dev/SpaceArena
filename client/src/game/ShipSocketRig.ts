import {
  Color3,
  Color4,
  Mesh,
  ParticleSystem,
  TransformNode,
  Vector3,
  type InstancedMesh,
  type Scene,
  type AbstractMesh,
} from "@babylonjs/core";
import {
  createLogger,
  emittersOf,
  evalCurve,
  evalSignal,
  hardpointsOf,
  isEngineBay,
  moduleModelPath,
  shieldShellUp,
  type ConfigService,
  type CosmeticConfig,
  type EffectConfig,
  type FittableSocket,
  type ModuleConfig,
  type ModuleSnapshot,
  type ShipConfig,
  type QualityConfig,
  type ShipSnapshot,
  type SocketTransform,
} from "@space-arena/shared";
import type { AssetRegistry } from "../core/AssetRegistry.js";
import { propulsionEffectFor } from "./shipPaint.js";
import { applyParticleParam } from "./particleParams.js";
import { getParticleTexture } from "./particleTexture.js";
import { getSmokeTexture, getWispTexture, SMOKE_SPRITE } from "./smokeTexture.js";
import { EnginePlumes, type EngineFlame } from "./juice/EnginePlume.js";
import { deployProgressFor, hardpointPose } from "./juice/deployAnim.js";
import { headMotionOf, ModuleMount } from "./moduleMount.js";
import { DEFAULT_JUICE_SETTINGS, type JuiceSettings, type ViewRelation } from "./juice/juiceSettings.js";
import { ShieldBubble } from "./juice/ShieldBubble.js";
import { shieldBrokenBy } from "./juice/shieldAnim.js";

const log = createLogger("ShipSocketRig");

/** Emitter param updates are throttled to this rate per ship — cheap signal-eval,
 * but no reason to run it every render frame (ROADMAP §9 4.6 socket rendering). */
const EMITTER_UPDATE_HZ = 15;
const EMITTER_UPDATE_INTERVAL_MS = 1000 / EMITTER_UPDATE_HZ;

/**
 * Per-emitter particle budget, from the active quality tier (§10 5.6).
 *
 * Content `effect.base.capacity` values (120-200) are authored per-effect in
 * isolation; a live match can have many ships × several emitter sockets each,
 * so each system's *actual* Babylon capacity is capped here regardless of what
 * the config asks for. At the high-tier cap, a worst-case 8-ship match with 4
 * emitters/ship tops out at 8 × 4 × 80 = 2560 resident CPU particles, and
 * `emitRate` is usually 0 or near-0 (idle throttle) so live counts stay far
 * below that in practice. Lower tiers scale both the cap and the emit rate.
 *
 * Measured: particle systems accounted for ~6 of 47 draw calls on the practice
 * arena, plus a per-frame `defines.join()` inside Babylon's
 * `ParticleSystem._getWrapper` for every system every frame — fewer/smaller
 * systems is both a draw-call and an allocation win.
 */
export type ParticleQuality = QualityConfig["particles"];

const DEFAULT_PARTICLE_QUALITY: ParticleQuality = {
  enabled: true,
  budgetMultiplier: 1,
  maxEmitterCapacity: 80,
};

export function applySocketTransform(node: TransformNode, t: SocketTransform): void {
  node.position.set(t.pos[0], t.pos[1], t.pos[2]);
  if (t.rot) node.rotation.set(t.rot[0], t.rot[1], t.rot[2]);
  if (t.scale) node.scaling.setAll(t.scale);
}

/** The module kit builds an engine around a nozzle of this radius. */
const KIT_NOZZLE_RADIUS = 0.2;

/**
 * Pose `node` where a socket's module is, and return what the module stands on:
 * the node itself, or for an engine one seat on every nozzle, with the node in
 * the middle of them.
 */
export function seatModule(ship: ShipConfig, socket: FittableSocket, node: TransformNode): TransformNode[] {
  if (!isEngineBay(ship, socket)) {
    applySocketTransform(node, socket.transform);
    return [node];
  }
  const { nozzles } = ship.render.exhaust!;
  node.position.setAll(0);
  for (const { pos } of nozzles) node.position.addInPlaceFromFloats(pos[0] / nozzles.length, pos[1] / nozzles.length, pos[2] / nozzles.length);
  return nozzles.map(({ pos, radius }, i) => {
    const seat = new TransformNode(`${node.name}.${i}`, node.getScene());
    seat.parent = node;
    seat.position.set(pos[0], pos[1], pos[2]).subtractInPlace(node.position);
    seat.scaling.setAll(radius / KIT_NOZZLE_RADIUS);
    return seat;
  });
}

function hexToColor4(hex: string): Color4 {
  try {
    const c = Color3.FromHexString(hex);
    return new Color4(c.r, c.g, c.b, 1);
  } catch {
    return new Color4(1, 1, 1, 1);
  }
}

interface HardpointAttachment {
  readonly socket: FittableSocket;
  readonly node: TransformNode;
  /** What the module stands on: the node, or every nozzle for an engine. */
  readonly seats: readonly TransformNode[];
  /** One per seat; empty when the module cannot be seen, or its model is not loaded. */
  mounts: ModuleMount[];
}

/** Beyond this many units a remote ship's modules are one plain piece each, then not drawn at all. */
const MODULE_NEAR = 34;
const MODULE_FAR = 130;

interface EmitterAttachment {
  system: ParticleSystem;
  effect: EffectConfig;
  bindings: ReturnType<typeof emittersOf>[number]["bindings"];
  running: boolean;
  /** Highest rate its capacity can sustain; beyond it a trail breaks into gaps. */
  maxRate: number;
}

/**
 * Dress a particle system as smoke: cloudy sprites, alpha-blended so they veil
 * rather than glow, growing and thinning over their life. Sizes come from the
 * gradient, so a binding on `sizeMin`/`sizeMax` has no effect on a smoke effect.
 */
function applySmokeStyle(system: ParticleSystem, effect: EffectConfig, scene: Scene): void {
  const smoke = effect.base.smoke;
  if (!smoke) return;
  system.particleTexture = smoke.trail ? getWispTexture(scene) : getSmokeTexture(scene);
  system.isAnimationSheetEnabled = true;
  system.spriteCellWidth = system.spriteCellHeight = SMOKE_SPRITE.cell;
  system.startSpriteCellID = 0;
  system.endSpriteCellID = SMOKE_SPRITE.count - 1;
  system.spriteRandomStartCell = true;
  system.spriteCellChangeSpeed = 0;
  system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
  system.minInitialRotation = 0;
  system.maxInitialRotation = Math.PI * 2;
  system.minAngularSpeed = -0.25;
  system.maxAngularSpeed = 0.25;
  const { sizeMin, sizeMax } = effect.base;
  const grown = 1 + (smoke.growth - 1) * 0.55;
  system.addSizeGradient(0, sizeMin, sizeMax);
  system.addSizeGradient(0.35, sizeMin * grown, sizeMax * grown);
  system.addSizeGradient(1, sizeMin * smoke.growth, sizeMax * smoke.growth);
  const a = hexToColor4(effect.base.color1);
  const b = hexToColor4(effect.base.color2);
  const at = (c: Color4, share: number): Color4 => new Color4(c.r, c.g, c.b, smoke.opacity * share);
  system.addColorGradient(0, at(a, 0), at(b, 0));
  system.addColorGradient(0.05, at(a, 1), at(b, 0.8));
  system.addColorGradient(0.4, at(a, 0.5), at(b, 0.4));
  system.addColorGradient(1, at(a, 0), at(b, 0));
  if (smoke.scatter) system.minEmitBox = new Vector3(0, 0, -smoke.scatter);
  const spread = smoke.spread ?? 0;
  system.direction1.addInPlaceFromFloats(-spread, -spread, -spread);
  system.direction2.addInPlaceFromFloats(spread, spread, spread);
}

export interface ShipEffectPolicyInput {
  isLocal: boolean;
  emitterIndex: number;
  primaryEmitterIndex: number;
  maxRemoteShipSystems?: number;
  distance: number;
  cullDistance?: number;
  inFrustum: boolean;
}

/** Pure policy shared by runtime and unit tests: local ships retain every socket. */
export function shouldBuildShipEmitter(input: ShipEffectPolicyInput): boolean {
  if (!input.inFrustum) return false;
  if (input.cullDistance && input.distance > input.cullDistance) return false;
  if (input.isLocal || !input.maxRemoteShipSystems) return true;
  return input.maxRemoteShipSystems > 0 && input.emitterIndex === input.primaryEmitterIndex;
}

/**
 * ROADMAP §9 4.6 — attaches a ship's socket graph (hardpoint module meshes +
 * emitter particle systems) to a Babylon node, and keeps both in sync with a
 * running sim (module deploy/retract tween, signal-driven particle params).
 *
 * One instance per ship view. Shared between {@link import("./EntityView.js").ViewManager}
 * (live combat ships) and the Hangar preview (a single staged ship) so the two
 * never duplicate socket-attachment logic. Callers cache the instance per
 * entity/preview on first sight — this class does no caching of its own.
 */
export class ShipSocketRig {
  private readonly root: TransformNode;
  private readonly hardpoints: HardpointAttachment[] = [];
  private readonly emitters: EmitterAttachment[] = [];
  private readonly particleQuality: ParticleQuality;
  private juice: JuiceSettings;
  private readonly shieldBubble: ShieldBubble;
  private readonly plumes: EnginePlumes | null;
  private flame: EngineFlame | undefined;
  private nextEmitterUpdateMs = 0;
  private emittersBuilt = false;
  private effectsVisible = false;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly configs: ConfigService,
    private readonly assets: AssetRegistry,
    private readonly ship: ShipConfig,
    parent: TransformNode | InstancedMesh,
    fittedModuleIds: readonly (string | null | undefined)[],
    particleQuality: ParticleQuality | undefined = DEFAULT_PARTICLE_QUALITY,
    /** Deploy-sweep + shield-ripple knobs (theme `juice` block, §10 5.7). */
    juice: JuiceSettings = DEFAULT_JUICE_SETTINGS,
    private readonly effectOptions: {
      isLocal?: boolean;
      /** The painted hull whose materials the modules wear. Absent = modules are not drawn. */
      hull?: Mesh;
      /** Scales the distance at which modules lose detail; 0 keeps remote ships plain at any distance. */
      moduleDetail?: number;
    } = {},
    /**
     * The equipped skin, for its PROPULSION element. Propulsion is the one part
     * of a livery that is not a surface: it replaces the particle effect on the
     * emitter sockets `ship.skin.propulsion` wires, and leaves every other
     * emitter (damage smoke, boost plume if unwired) as authored.
     */
    private readonly cosmetic: Pick<CosmeticConfig, "elements"> | undefined = undefined,
  ) {
    this.particleQuality = particleQuality ?? DEFAULT_PARTICLE_QUALITY;
    this.juice = juice;
    this.root = new TransformNode(`socketRig.${ship.id}`, scene);
    this.root.parent = parent;
    this.buildHardpoints(fittedModuleIds);
    // Lazy inside: no mesh exists until this ship actually raises a shield.
    this.shieldBubble = new ShieldBubble(
      scene,
      this.root,
      ship.collider.radius,
      juice.shieldRipple,
      ship.id,
      // The shell's panel count rides the tier's particle budget — one dial for
      // how much decoration this machine is willing to draw.
      this.particleQuality.budgetMultiplier,
    );
    this.plumes = this.buildPlumes();
  }

  /** The model's own engine flames, plus the livery's propulsion colours if it has any. */
  private buildPlumes(): EnginePlumes | null {
    const exhaust = this.ship.render.exhaust;
    if (!exhaust || !this.particleQuality.enabled) return null;
    const engine = emittersOf(this.ship).find((s) => propulsionEffectFor(this.ship, this.cosmetic, s.id));
    const id = engine && propulsionEffectFor(this.ship, this.cosmetic, engine.id);
    const livery = id ? this.configs.get<EffectConfig>("effect", id) : undefined;
    const plumes = new EnginePlumes(
      this.scene,
      this.root,
      exhaust,
      this.particleQuality.budgetMultiplier,
      livery ? { core: livery.base.color1, flame: livery.base.color2 } : undefined,
    );
    plumes.flame = this.flame;
    return plumes;
  }

  /** Per-frame engine flame. Call after {@link updateEmitters}, which refreshes the culling verdict. */
  updatePlumes(cur: ShipSnapshot, prev: ShipSnapshot | undefined, dtMs: number): void {
    if (!this.plumes) return;
    this.plumes.update(
      evalSignal("throttle", cur, prev),
      evalSignal("boostActive", cur, prev),
      dtMs,
      this.effectsVisible || this.effectOptions.isLocal === true,
    );
  }

  /** Re-apply juice knobs after a theme hot-reload. */
  setJuice(juice: JuiceSettings): void {
    this.juice = juice;
    this.shieldBubble.setSettings(juice.shieldRipple);
  }

  private buildHardpoints(fittedModuleIds: readonly (string | null | undefined)[]): void {
    hardpointsOf(this.ship).forEach((socket, i) => {
      const node = new TransformNode(`hp.${this.ship.id}.${socket.id}`, this.scene);
      node.parent = this.root;
      this.hardpoints.push({ socket, node, seats: seatModule(this.ship, socket, node), mounts: [] });
      void this.setModule(i, fittedModuleIds[i]);
    });
  }

  /** Put a module in a slot, or a hardpoint's cover when `moduleId` is empty. Resolves once it can be seen, false if it never will. */
  setModule(hardpointIndex: number, moduleId: string | null | undefined): Promise<boolean> {
    const hp = this.hardpoints[hardpointIndex];
    if (!hp) return Promise.resolve(false);
    for (const mount of hp.mounts) mount.dispose();
    hp.mounts = [];
    const hull = this.effectOptions.hull;
    const mod = moduleId ? this.configs.get<ModuleConfig>("module", moduleId) : null;
    if (isEngineBay(this.ship, hp.socket)) {
      this.flame = mod?.render?.flame;
      if (this.plumes) this.plumes.flame = this.flame;
    }
    const path = moduleModelPath(this.ship, hp.socket.kind, mod);
    if (!hull || !path) return Promise.resolve(false);
    const name = `hpmesh.${this.ship.id}.${hp.socket.id}`;
    hp.mounts = hp.seats.map((seat, i) => new ModuleMount(this.assets, seat, hull, path, headMotionOf(mod), i ? `${name}.${i}` : name));
    return Promise.all(hp.mounts.map((mount) => mount.ready)).then((ready) => ready.every(Boolean));
  }

  /** The slot's place on the ship, for markers and cameras: for an engine, the middle of its nozzles. */
  hardpointNode(hardpointIndex: number): TransformNode | null {
    return this.hardpoints[hardpointIndex]?.node ?? null;
  }

  mountAt(hardpointIndex: number): ModuleMount | null {
    return this.hardpoints[hardpointIndex]?.mounts[0] ?? null;
  }

  /**
   * Where this hardpoint's gun fires from, or false when nothing shows it. A
   * `shot` also kicks the gun back and moves on to its next barrel; a beam that
   * keeps burning does neither.
   */
  muzzleTo(hardpointIndex: number, out: Vector3, shot: boolean): boolean {
    const mount = this.mountAt(hardpointIndex);
    if (!mount || mount.shown === "hidden") return false;
    if (shot) mount.kick();
    return mount.muzzleTo(out, shot);
  }

  private buildEmitters(): void {
    const sockets = emittersOf(this.ship);
    let primaryEmitterIndex = sockets.findIndex((socket) => /engine|thruster/i.test(`${socket.id} ${socket.effect}`));
    if (primaryEmitterIndex < 0) primaryEmitterIndex = 0;
    for (let socketIndex = 0; socketIndex < sockets.length; socketIndex++) {
      const socket = sockets[socketIndex]!;
      if (!shouldBuildShipEmitter({
        isLocal: this.effectOptions.isLocal === true,
        emitterIndex: socketIndex,
        primaryEmitterIndex,
        maxRemoteShipSystems: this.particleQuality.maxRemoteShipSystems,
        distance: 0,
        inFrustum: true,
      })) continue;
      // A skin may swap this socket's effect for any effect in the project. An
      // override that names something unknown falls back to the authored one
      // rather than killing the emitter — a bad skin must not delete a thruster.
      const override = propulsionEffectFor(this.ship, this.cosmetic, socket.id);
      const effectId = (override && this.configs.get<EffectConfig>("effect", override)) ? override : socket.effect;
      const effect = this.configs.get<EffectConfig>("effect", effectId);
      if (!effect) {
        log.warn(`emitter socket "${socket.id}" on ${this.ship.id} references unknown effect ${effectId}`);
        continue;
      }

      // A geometry-less Mesh (not TransformNode) — Babylon's ParticleSystem.emitter
      // only accepts an AbstractMesh or a Vector3, not a plain TransformNode.
      const anchor = new Mesh(`em.${this.ship.id}.${socket.id}`, this.scene);
      anchor.isPickable = false;
      anchor.isVisible = false;
      anchor.parent = this.root;
      applySocketTransform(anchor, socket.transform);

      // Tier budget: cap first (absolute ceiling), then scale. At least one
      // particle so a live emitter never becomes a zero-capacity no-op.
      const budget = this.particleQuality;
      const trailCap = effect.base.smoke?.trail ? budget.maxTrailCapacity : undefined;
      const capacity = Math.max(
        1,
        trailCap !== undefined
          ? Math.min(effect.base.capacity, trailCap)
          : Math.round(Math.min(effect.base.capacity, budget.maxEmitterCapacity) * budget.budgetMultiplier),
      );
      const system = new ParticleSystem(`fx.${this.ship.id}.${socket.id}`, capacity, this.scene);
      system.particleTexture = getParticleTexture(this.scene);
      system.emitter = anchor;
      system.minEmitBox = Vector3.Zero();
      system.maxEmitBox = Vector3.Zero();
      system.color1 = hexToColor4(effect.base.color1);
      system.color2 = hexToColor4(effect.base.color2);
      system.colorDead = new Color4(0, 0, 0, 0);
      system.minLifeTime = effect.base.lifeMin;
      system.maxLifeTime = effect.base.lifeMax;
      system.minSize = effect.base.sizeMin;
      system.maxSize = effect.base.sizeMax;
      system.minEmitPower = effect.base.speedMin;
      system.maxEmitPower = effect.base.speedMax;
      system.emitRate = effect.base.emitRate * budget.budgetMultiplier;
      system.gravity = new Vector3(0, effect.base.gravity ?? 0, 0);
      const dir = effect.base.direction ?? [0, 0, -1];
      system.direction1 = new Vector3(dir[0], dir[1], dir[2]);
      system.direction2 = new Vector3(dir[0], dir[1], dir[2]);
      system.blendMode = ParticleSystem.BLENDMODE_ADD;
      system.disposeOnStop = false;
      applySmokeStyle(system, effect, this.scene);
      const maxRate = effect.base.smoke
        ? capacity / Math.max(0.1, (effect.base.lifeMin + effect.base.lifeMax) / 2)
        : Number.POSITIVE_INFINITY;

      // Dormant by construction. A live signal starts it on the first 15 Hz
      // update; zero-rate systems never enter Babylon's per-frame animation.
      this.emitters.push({ system, effect, bindings: socket.bindings, running: false, maxRate });
    }
    this.emittersBuilt = true;
  }

  /**
   * One frame of the fitted modules: how much of each to draw at this distance,
   * the head turning to `target` (world space, null for straight ahead), and the
   * deploy sweep (§10 5.7) — a head sits sunk in its base while `retracted` and
   * rises with a settle-spin as the sim deploys it. Shaping comes from the
   * theme's `juice.deploy` block, timing from the module config.
   */
  updateModules(modules: readonly ModuleSnapshot[], target: Vector3 | null = null, dtMs = 16): void {
    const level = this.moduleLevel();
    for (let i = 0; i < this.hardpoints.length; i++) {
      const { mounts } = this.hardpoints[i]!;
      for (const mount of mounts) if (mount.shown !== level) mount.show(level);
      const mount = mounts[0];
      // An engine has no head to move.
      if (!mount || level !== "near" || mounts.length > 1) continue;
      // Keyed by hardpointIndex, not array position: a fitting like
      // {0: laser, 2: shield} has 2 entries, with a gap between them.
      const m = moduleAt(modules, i);
      const progress = m ? deployProgressFor(m, this.configs.get<ModuleConfig>("module", m.moduleId)) : 0;
      const pose = hardpointPose(progress, this.juice.deploy);
      mount.update(dtMs / 1000, target, pose.drop, pose.spinRad, progress);
    }
  }

  private moduleLevel(): "near" | "far" | "hidden" {
    if (!this.juice.deploy.showMeshes) return "hidden";
    if (this.effectOptions.isLocal) return "near";
    const camera = this.scene.activeCamera;
    const parent = this.root.parent as TransformNode | null;
    if (!camera || !parent) return "near";
    const distance = Vector3.Distance(camera.globalPosition, parent.position);
    const detail = this.effectOptions.moduleDetail ?? 1;
    // The gap keeps a ship hovering at the limit from flickering between the two.
    const near = this.mountAt(0)?.shown === "near" ? 1.15 : 1;
    return distance < MODULE_NEAR * detail * near ? "near" : distance < MODULE_FAR ? "far" : "hidden";
  }

  /**
   * Shield-bubble ripple (§10 5.7). Shown while a DEPLOYED shield module holds
   * an absorb reservoir — {@link shieldShellUp}, the same condition the
   * `shieldActive` signal drives emitter bindings from, read straight off the
   * snapshot so it works identically offline and online. `dtMs` is the
   * render-frame delta driving the ripple phase.
   *
   * The state test is the point (owner 2026-08-16): a shield's reservoir is its
   * energy tank, which charges from the moment the ship spawns, so testing the
   * pool alone put a bubble around every hull that merely *carried* a shield.
   */
  updateShield(ship: ShipSnapshot, dtMs: number): void {
    const shellUp = shieldShellUp(ship);
    // The particle cull (`effectsVisible`, a 15 Hz frustum + distance refresh)
    // must NOT gate the LOCAL ship's bubble: the chase camera can clip its own
    // hull out of the frustum for a refresh or two, and every such dip used to
    // tear down and re-assemble a raised shield with no input from the pilot.
    // Remote ships keep the gate — an off-screen or distant shell is not worth
    // its panels — but see `broken` below for why a cull dip never shatters.
    const up = shellUp && !this.bare && (this.effectsVisible || this.effectOptions.isLocal === true);
    // `broken` is only ever READ on the frame the shell goes down, and it is
    // what tells a collapse from a stand-down (see `shieldBrokenBy`). It is
    // forced false while the SIM still has the shell up, so a remote ship merely
    // culled from view plays the quiet stand-down sweep, never a shatter.
    const broken = !shellUp && shieldBrokenBy(ship.modules, this.isShieldModule);
    this.shieldBubble.update(up, dtMs, broken);
  }

  /** Draw the ship without its shield: from close up the bubble is all there is to see. */
  bare = false;

  /** A module is a shield iff its config carries a `mitigation` block. */
  private readonly isShieldModule = (moduleId: string): boolean =>
    this.configs.get<ModuleConfig>("module", moduleId)?.mitigation !== undefined;

  /**
   * Paint this ship's shield bubble for the side it flies for (enemy = the
   * board's danger red). The rig has no view of the local player, so the
   * relation is resolved by the caller that does — see
   * {@link import("./EntityView.js").ViewManager}.
   */
  setShieldRelation(relation: ViewRelation): void {
    this.shieldBubble.setRelation(relation);
  }

  /**
   * A shield absorb landed on this ship — flash and bounce its bubble (§10 5.7).
   * The world point rides along when the event carried one, so the wobble is
   * strongest where the shot came in.
   */
  shieldImpact(worldX?: number, worldY?: number, worldZ?: number): void {
    this.shieldBubble.impact(worldX, worldY, worldZ);
  }

  /** Whether this ship's shield bubble is currently drawn (dev probe / tests). */
  get shieldVisible(): boolean {
    return this.shieldBubble.isVisible;
  }

  /** Throttled (~15 Hz) signal → curve → particle-param update for every emitter socket. */
  updateEmitters(cur: ShipSnapshot, prev: ShipSnapshot | undefined, nowMs: number): void {
    if (nowMs < this.nextEmitterUpdateMs) return;
    this.nextEmitterUpdateMs = nowMs + EMITTER_UPDATE_INTERVAL_MS;

    const visible = this.effectVisibility();
    this.effectsVisible = visible;
    if (!visible) {
      for (const em of this.emitters) this.setEmitterRunning(em, false);
      return;
    }
    if (!this.emittersBuilt && this.particleQuality.enabled && this.particleQuality.budgetMultiplier > 0) {
      this.buildEmitters();
    }

    for (const em of this.emitters) {
      for (const binding of em.bindings) {
        const signalValue = evalSignal(binding.source, cur, prev);
        const mapped = evalCurve(binding.curve, signalValue);
        // The tier budget also throttles *live* signal-driven emit rates, or a
        // low-tier ship would ramp straight back to full rate under boost.
        const scaled =
          binding.param === "emitRate" && !em.effect.base.smoke?.trail
            ? mapped * this.particleQuality.budgetMultiplier
            : mapped;
        applyParticleParam(em.system, em.effect.base, binding.param, scaled, (msg) =>
          log.warn(`${em.system.name}: ${msg}`),
        );
      }
      em.system.emitRate = Math.min(em.system.emitRate, em.maxRate);
      this.setEmitterRunning(em, em.system.emitRate > 0);
    }
  }

  private effectVisibility(): boolean {
    const camera = this.scene.activeCamera;
    if (!camera) return true;
    const parent = this.root.parent as AbstractMesh | null;
    if (!parent || typeof parent.isInFrustum !== "function") return true;
    parent.computeWorldMatrix(true);
    camera.computeWorldMatrix();
    const distance = Vector3.Distance(camera.globalPosition, parent.getAbsolutePosition());
    return shouldBuildShipEmitter({
      isLocal: this.effectOptions.isLocal === true,
      emitterIndex: 0,
      primaryEmitterIndex: 0,
      maxRemoteShipSystems: undefined,
      distance,
      cullDistance: this.particleQuality.shipEffectCullDistance,
      inFrustum: camera.isInFrustum(parent),
    });
  }

  private setEmitterRunning(em: EmitterAttachment, running: boolean): void {
    if (em.running === running) return;
    em.running = running;
    if (running) em.system.start();
    else em.system.stop();
  }

  /**
   * Hand over the smoke this ship has already laid, so it drifts and fades on
   * its own instead of vanishing with the hull. Each released system frees
   * itself when its last puff is gone; `into` lets the owner free them sooner.
   */
  releaseTrails(into: Set<ParticleSystem>): void {
    for (let i = this.emitters.length - 1; i >= 0; i--) {
      const { system, effect } = this.emitters[i]!;
      if (!effect.base.smoke?.trail || system.particles.length === 0) continue;
      system.emitter = (system.emitter as AbstractMesh).getAbsolutePosition().clone();
      system.stop();
      into.add(system);
      system.onAnimationEnd = () => {
        into.delete(system);
        system.dispose(false);
      };
      this.emitters.splice(i, 1);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.plumes?.dispose();
    for (const hp of this.hardpoints) for (const mount of hp.mounts) mount.dispose();
    this.hardpoints.length = 0;
    // The radial sprite is scene-shared (ships, dust and explosion pools all
    // receive the same DynamicTexture). Babylon disposes a ParticleSystem's
    // texture by default; disposing one rig would therefore poison every live
    // system and the WeakMap cache with a permanently unready texture.
    for (const em of this.emitters) em.system.dispose(false);
    this.emitters.length = 0;
    this.shieldBubble.dispose();
    this.root.dispose();
  }
}

/**
 * Module snapshot for a hardpoint index. An indexed scan, not `Array.find` —
 * this runs once per hardpoint per ship per render frame, and the callback
 * would be a fresh closure every time.
 */
function moduleAt(modules: readonly ModuleSnapshot[], hardpointIndex: number): ModuleSnapshot | undefined {
  for (let i = 0; i < modules.length; i++) {
    if (modules[i]!.hardpointIndex === hardpointIndex) return modules[i];
  }
  return undefined;
}
