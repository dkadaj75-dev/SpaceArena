import {
  Color3,
  Color4,
  Constants,
  Mesh,
  MeshBuilder,
  ParticleSystem,
  StandardMaterial,
  type Texture,
  TransformNode,
  Vector3,
  type Quaternion,
  type Scene,
} from "@babylonjs/core";
import { type EffectConfig, type QualityConfig } from "@space-arena/shared";
import { getParticleTexture } from "../particleTexture.js";
import { getFlashTexture, getShockRingTexture, getSmokeTexture, SMOKE_SPRITE } from "../smokeTexture.js";
import type { ExplosionSettings } from "./juiceSettings.js";
import { ShipWreck, type WreckPart } from "./ShipWreck.js";

/** The quality tier's particle budget — the same block `ShipSocketRig` reads. */
export type ParticleQuality = QualityConfig["particles"];

const POOL_SIZE = 6;
const FULL_VISIBILITY_MS = 5_000;
const FADE_MS = 3_000;
const TOTAL_LIFE_MS = FULL_VISIBILITY_MS + FADE_MS;
const MAX_CHUNKS = 8;
/** Shards become scrap metal between real hull parts, so they shrink. */
const SCRAP_SCALE = 0.35;

/** Smoke waits for the flash: gas is only dark once it has stopped burning. */
const SMOKE_DELAY_MS = 90;
/** How long the hull parts trail fire and smoke. */
const BURN_MS = 2_600;
/** Hull parts, and faster scraps, that stream fire. */
const BURNING_PARTS = 4;
const BURNING_SCRAPS = 3;
/** Share of a burst's particles in each follow-up blast. */
const COOKOFF_SHARE = 0.4;
/** Per second, how fast a wreck sheds the speed its ship died with. */
const WRECK_DRAG = 0.45;

/** The hull a burst tears apart. */
export interface WreckSource {
  parts: readonly WreckPart[];
  attitude: Quaternion;
}

/**
 * When a dying ship's magazines go, in ms after the first blast. Bigger hulls
 * burn longer; the heavy one's 420 ms lands on the second report in its sound.
 */
export function cookoffTimes(capacity: number): readonly number[] {
  if (capacity >= 150) return [170, 420, 550, 900];
  return capacity >= 110 ? [190, 430, 700] : [200, 460];
}

/**
 * Peak alpha of the flash sphere, down from 0.95 (2026-08-23).
 *
 * At 0.95 an emissive sphere blown up to ~3.6 units across is very nearly
 * opaque white-orange for its whole first frame; the playtest called it "a
 * full-screen orange fireball that swamps the HUD" (finding 8). This still
 * reads as a hard flash at any normal engagement distance — it is the CLOSE
 * case the ramp below exists for.
 */
const FLASH_PEAK_ALPHA = 0.72;
/** A hint of a pressure front; any stronger and it reads as a drawn hoop. */
const SHOCK_PEAK_ALPHA = 0.16;
/** Visible share of the flash sprite's half-width: the rest is falloff. */
const FLASH_CORE = 0.45;

/**
 * How many flash radii of clearance the camera needs for the flash to be drawn
 * at full strength. Inside that the flash fades toward nothing, reaching zero
 * when the camera is on the sphere's surface.
 */
const FLASH_CLEARANCE_RADII = 2.5;

/**
 * Fade a burst's screen-filling elements as the camera gets inside them.
 *
 * The flash and the shockwave are world-space meshes, so their SCREEN coverage
 * is a function of how close the camera is: at chase distance the flash is a
 * bright ball, and at contact range the camera is inside a nearly opaque sphere,
 * which is a white-out rather than an explosion. Returns 1 — the authored
 * effect, untouched — from `FLASH_CLEARANCE_RADII` radii outward, and ramps to
 * 0 at the surface. Pure so the ramp is testable without a scene.
 */
export function closeRangeFlashScale(cameraDistance: number, radius: number): number {
  if (!Number.isFinite(cameraDistance) || !Number.isFinite(radius) || radius <= 0) return 1;
  const clearance = radius * FLASH_CLEARANCE_RADII;
  if (clearance <= 0) return 1;
  const t = (cameraDistance - radius) / clearance;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

/**
 * How many of a hull's parts to fly (they come largest first). Every part is a
 * draw call, and past a few ship lengths the small ones are a couple of pixels.
 */
export function wreckPartLimit(available: number, cameraDistance: number, budgetMultiplier: number): number {
  const tier = budgetMultiplier < 0.5 ? 10 : available;
  // Infinity is "no camera", which must not thin anything out.
  if (!Number.isFinite(cameraDistance) || cameraDistance < 45) return Math.min(available, tier);
  return Math.min(available, tier, cameraDistance < 100 ? 10 : 6);
}

interface Chunk {
  mesh: Mesh;
  velocity: Vector3;
  spin: Vector3;
}

interface ExplosionSlot {
  root: TransformNode;
  /**
   * Particle origin. Travels with the root but never takes its scale; the
   * systems are local to it, so fire and smoke fly on with the wreck.
   */
  emitter: Mesh;
  drift: Vector3;
  flash: Mesh;
  flashMaterial: StandardMaterial;
  shockwave: Mesh;
  shockwaveMaterial: StandardMaterial;
  chunks: Chunk[];
  fire: ParticleSystem | null;
  sparks: ParticleSystem | null;
  smoke: ParticleSystem | null;
  /** Fire and smoke streaming off the flying hull parts. */
  burn: ParticleSystem | null;
  wreck: ShipWreck | null;
  /** Live positions of the pieces on fire: a few streamers read, sixteen are a haze. */
  burning: Vector3[];
  smokePending: number;
  burstCount: number;
  cookoffs: readonly number[];
  nextCookoff: number;
  flashAgeMs: number;
  flashPeak: number;
  ageMs: number;
  chunkCount: number;
}

/**
 * A fixed, reusable ship-destruction presentation. The short particle burst is
 * deliberately separate from the long-lived physical-looking hull pieces: in
 * space the latter provide the expanding, drifting read after the fire is gone.
 * No slot owns assets at burst time; saturation recycles the oldest slot.
 */
export class ExplosionFx {
  private readonly slots: ExplosionSlot[] = [];
  private readonly chunkMaterial: StandardMaterial;
  private settings: ExplosionSettings;
  private quality: ParticleQuality;

  constructor(
    private readonly scene: Scene,
    settings: ExplosionSettings,
    quality: ParticleQuality,
    private readonly parent: TransformNode | null = null,
  ) {
    this.settings = settings;
    this.quality = quality;
    this.chunkMaterial = new StandardMaterial("mat.explosion.chunk", scene);
    this.chunkMaterial.diffuseColor = new Color3(0.12, 0.08, 0.055);
    this.chunkMaterial.emissiveColor = new Color3(0.11, 0.025, 0.006);
    this.chunkMaterial.specularColor = Color3.Black();
    for (let i = 0; i < POOL_SIZE; i++) this.slots.push(this.createSlot(i));
    this.rebuildParticles();
  }

  /** Theme hot reload only changes the authored burst budget; the fixed pool stays intact. */
  setSettings(settings: ExplosionSettings): void { this.settings = settings; }

  setQuality(quality: ParticleQuality): void {
    if (sameQuality(quality, this.quality)) return;
    this.quality = quality;
    this.rebuildParticles();
  }

  get particlesEnabled(): boolean {
    return this.quality.enabled && this.quality.budgetMultiplier > 0;
  }

  burstCountFor(effect: EffectConfig): number {
    if (!this.particlesEnabled) return 0;
    return Math.min(this.capacityFor(effect), Math.max(1, Math.round(this.settings.burstCount * this.quality.budgetMultiplier)));
  }

  /**
   * Start (or immediately recycle) an effect. The whole burst inherits
   * `velocity` and slows down as one: there is no air to stop a fireball dead
   * while the ship it came from flies on.
   *
   * With a `wreck` the real hull comes apart into its own components, trailing
   * fire, with follow-up blasts among them; without one, generic shards fly.
   *
   * `scale` shrinks (or grows) the PHYSICAL half of the burst — flash, shockwave
   * and debris, all of which hang off the slot root — so the same pool can serve
   * both a hull coming apart and a missile warhead going off on one. The
   * particle half is not scaled here on purpose: its sizes and speeds are
   * authored per effect config, and the emitter is a world-space point that the
   * root's scaling does not (and must not) touch.
   */
  burst(
    effect: EffectConfig,
    x: number,
    z: number,
    y = 0.3,
    velocity?: { x: number; y: number; z: number },
    scale = 1,
    wreck?: WreckSource,
  ): boolean {
    const slot = this.nextSlot();
    this.stopSlot(slot);
    slot.root.position.set(x, y, z);
    slot.emitter.position.set(x, y, z);
    slot.emitter.computeWorldMatrix(true);
    slot.drift.set(velocity?.x ?? 0, velocity?.y ?? 0, velocity?.z ?? 0);
    // Written every burst, never only when it differs from 1: slots are
    // recycled, and a slot that kept the last caller's scale would draw a
    // missile-sized ship death (or the reverse).
    slot.root.scaling.setAll(scale > 0 ? scale : 1);
    slot.root.setEnabled(true);
    slot.ageMs = 0;
    slot.chunkCount = chunkCountFor(this.quality);
    this.configureFlash(slot, effect);
    if (wreck) {
      const limit = wreckPartLimit(wreck.parts.length, this.cameraDistanceTo(slot), this.quality.budgetMultiplier);
      slot.wreck = new ShipWreck(wreck.parts.slice(0, limit), wreck.attitude, slot.root);
      slot.cookoffs = cookoffTimes(effect.base.capacity);
    }
    this.configureChunks(slot, effect, wreck ? SCRAP_SCALE : 1);
    slot.burning.length = 0;
    if (slot.wreck) {
      slot.burning.push(...slot.wreck.fastestPositions(BURNING_PARTS));
      for (let i = 0; i < Math.min(BURNING_SCRAPS, slot.chunkCount); i++) slot.burning.push(slot.chunks[i]!.mesh.position);
    }
    if (!this.particlesEnabled || !slot.fire || !slot.sparks) return false;
    this.configureParticles(slot, effect);
    return true;
  }

  /** Advance visual motion; called by ViewManager's render loop. */
  update(dtMs: number): void {
    const dt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);
    // Do not let a background-tab frame leave an effect alive past its deadline;
    // only cap physical displacement, where a giant jump would look wrong.
    const seconds = Math.min(100, dt) / 1000;
    for (let s = 0; s < this.slots.length; s++) {
      const slot = this.slots[s]!;
      if (slot.ageMs < 0) continue;
      slot.ageMs += dt;
      if (slot.ageMs >= TOTAL_LIFE_MS) {
        this.stopSlot(slot);
        continue;
      }
      const fade = slot.ageMs <= FULL_VISIBILITY_MS ? 1 : 1 - (slot.ageMs - FULL_VISIBILITY_MS) / FADE_MS;
      // How far the camera is from this burst, so a kill made at knife range
      // cannot white the screen out — see `closeRangeFlashScale`.
      const cameraDistance = this.cameraDistanceTo(slot);
      slot.root.position.addInPlaceFromFloats(slot.drift.x * seconds, slot.drift.y * seconds, slot.drift.z * seconds);
      slot.emitter.position.copyFrom(slot.root.position);
      slot.emitter.computeWorldMatrix(true);
      slot.drift.scaleInPlace(Math.max(0, 1 - seconds * WRECK_DRAG));
      slot.wreck?.pose(slot.ageMs / 1000, fade);
      this.advanceFire(slot);
      slot.flashAgeMs += dt;
      const flashT = Math.min(1, slot.flashAgeMs / 260);
      const flashScale = 2.4 + Math.sqrt(flashT) * 6.5 * slot.flashPeak;
      slot.flashMaterial.alpha =
        Math.max(0, (1 - flashT) * (1 - flashT) * FLASH_PEAK_ALPHA * slot.flashPeak) *
        closeRangeFlashScale(cameraDistance, flashScale * slotScale(slot) * 0.5 * FLASH_CORE);
      slot.flash.scaling.setAll(flashScale);
      const waveT = Math.min(1, slot.ageMs / 700);
      // Fast off the hull, then easing: a pressure front loses speed as it thins.
      const waveScale = 0.8 + (1 - (1 - waveT) * (1 - waveT)) * 13;
      slot.shockwaveMaterial.alpha =
        Math.max(0, (1 - waveT) * (1 - waveT) * SHOCK_PEAK_ALPHA) *
        closeRangeFlashScale(cameraDistance, waveScale * slotScale(slot) * 0.5);
      slot.shockwave.scaling.setAll(waveScale);
      for (let i = 0; i < slot.chunkCount; i++) {
        const chunk = slot.chunks[i]!;
        chunk.mesh.position.x += chunk.velocity.x * seconds;
        chunk.mesh.position.y += chunk.velocity.y * seconds;
        chunk.mesh.position.z += chunk.velocity.z * seconds;
        // A tiny drag keeps a burst compact without a gravity/updraft fiction.
        const drag = Math.max(0, 1 - seconds * 0.17);
        chunk.velocity.scaleInPlace(drag);
        chunk.mesh.rotation.x += chunk.spin.x * seconds;
        chunk.mesh.rotation.y += chunk.spin.y * seconds;
        chunk.mesh.rotation.z += chunk.spin.z * seconds;
        chunk.mesh.visibility = fade;
      }
    }
  }

  /** Everything that happens after the first instant: smoke, follow-up blasts, burning debris. */
  private advanceFire(slot: ExplosionSlot): void {
    if (slot.smoke && slot.smokePending > 0 && slot.ageMs >= SMOKE_DELAY_MS) {
      slot.smoke.manualEmitCount = slot.smokePending;
      slot.smokePending = 0;
    }
    if (!slot.wreck) return;
    if (slot.burn) {
      const heat = Math.max(0, 1 - slot.ageMs / BURN_MS);
      slot.burn.emitRate = slot.burn.getCapacity() * 1.7 * heat;
    }
    const due = slot.cookoffs[slot.nextCookoff];
    if (due === undefined || slot.ageMs < due) return;
    slot.nextCookoff++;
    // Somewhere among the pieces, wherever they have got to by now.
    slot.wreck.samplePosition(Math.random(), slot.flash.position);
    slot.flashAgeMs = 0;
    slot.flashPeak = 0.45 + Math.random() * 0.2;
    if (!slot.fire || !slot.sparks) return;
    slot.fire.minEmitBox.copyFrom(slot.flash.position);
    slot.fire.maxEmitBox.copyFrom(slot.flash.position);
    slot.sparks.minEmitBox.copyFrom(slot.flash.position);
    slot.sparks.maxEmitBox.copyFrom(slot.flash.position);
    slot.fire.manualEmitCount = Math.max(1, Math.round(slot.burstCount * COOKOFF_SHARE));
    slot.sparks.manualEmitCount = Math.max(1, Math.round(slot.burstCount * 0.2));
  }

  /**
   * Distance from the active camera to a burst, or Infinity when the scene has
   * no camera (headless tests, teardown) — which reads as "far away", so a
   * missing camera never gates an effect off.
   */
  private cameraDistanceTo(slot: ExplosionSlot): number {
    const camera = this.scene.activeCamera;
    if (!camera) return Number.POSITIVE_INFINITY;
    return Vector3.Distance(camera.globalPosition, slot.root.absolutePosition ?? slot.root.position);
  }

  get activeCount(): number {
    let active = 0;
    for (const slot of this.slots) if (slot.ageMs >= 0) active++;
    return active;
  }

  /** Fixed allocation count, useful for lifecycle tests and diagnostics. */
  get poolSize(): number { return this.slots.length; }

  dispose(): void {
    for (const slot of this.slots) {
      slot.fire?.dispose(false);
      slot.sparks?.dispose(false);
      slot.smoke?.dispose(false);
      slot.burn?.dispose(false);
      slot.wreck?.dispose();
      // The sprites on these materials are scene-shared.
      slot.flashMaterial.dispose(false, false);
      slot.shockwaveMaterial.dispose(false, false);
      slot.emitter.dispose();
      slot.root.dispose(false, false);
    }
    this.slots.length = 0;
    this.chunkMaterial.dispose();
  }

  private createSlot(index: number): ExplosionSlot {
    const root = new TransformNode(`fx.explosion.slot.${index}`, this.scene);
    root.parent = this.parent;
    root.setEnabled(false);
    const emitter = new Mesh(`fx.explosion.emitter.${index}`, this.scene);
    emitter.isVisible = false;
    emitter.isPickable = false;
    const flashMaterial = spriteMaterial(`mat.explosion.flash.${index}`, this.scene, getFlashTexture(this.scene));
    const flash = MeshBuilder.CreatePlane(`fx.explosion.flash.${index}`, { size: 1 }, this.scene);
    flash.billboardMode = Mesh.BILLBOARDMODE_ALL;
    flash.material = flashMaterial;
    flash.parent = root;
    flash.isPickable = false;
    const shockwaveMaterial = spriteMaterial(`mat.explosion.wave.${index}`, this.scene, getShockRingTexture(this.scene));
    const shockwave = MeshBuilder.CreatePlane(`fx.explosion.wave.${index}`, { size: 1 }, this.scene);
    shockwave.material = shockwaveMaterial;
    shockwave.parent = root;
    shockwave.rotation.x = Math.PI / 2;
    shockwave.isPickable = false;
    const chunks: Chunk[] = [];
    for (let i = 0; i < MAX_CHUNKS; i++) {
      const mesh = MeshBuilder.CreateCylinder(`fx.explosion.chunk.${index}.${i}`, { height: 0.7, diameterTop: 0.12, diameterBottom: 0.55, tessellation: 4 }, this.scene);
      mesh.material = this.chunkMaterial;
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      chunks.push({ mesh, velocity: new Vector3(), spin: new Vector3() });
    }
    return {
      root, emitter, drift: new Vector3(), flash, flashMaterial, shockwave, shockwaveMaterial, chunks,
      fire: null, sparks: null, smoke: null, burn: null, wreck: null,
      burning: [], smokePending: 0, burstCount: 0, cookoffs: NO_COOKOFFS, nextCookoff: 0,
      flashAgeMs: 0, flashPeak: 1, ageMs: -1, chunkCount: 0,
    };
  }

  private rebuildParticles(): void {
    for (const slot of this.slots) {
      // Particle systems borrow the scene-shared radial sprite. The default
      // `dispose(true)` would invalidate ship thrusters whenever a quality
      // change rebuilds this pool (notably the automatic Ultra -> High step).
      slot.fire?.dispose(false); slot.sparks?.dispose(false); slot.fire = null; slot.sparks = null;
      slot.smoke?.dispose(false); slot.burn?.dispose(false); slot.smoke = null; slot.burn = null;
      if (!this.particlesEnabled) continue;
      const capacity = Math.max(1, Math.round(this.quality.maxEmitterCapacity * this.quality.budgetMultiplier));
      // Smoke is created first so the fire is drawn over it.
      slot.smoke = this.cloudSystem(`fx.explosion.smoke`, Math.max(1, Math.round(capacity * 0.45)), slot.emitter);
      slot.smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
      // Grey rather than black: against open space black smoke is invisible.
      slot.smoke.addColorGradient(0, new Color4(0.7, 0.36, 0.16, 0));
      slot.smoke.addColorGradient(0.1, new Color4(0.46, 0.29, 0.2, 0.55), new Color4(0.32, 0.22, 0.17, 0.48));
      slot.smoke.addColorGradient(0.35, new Color4(0.31, 0.28, 0.27, 0.44), new Color4(0.2, 0.19, 0.19, 0.38));
      slot.smoke.addColorGradient(1, new Color4(0.17, 0.17, 0.18, 0));
      slot.smoke.addDragGradient(0, 0);
      slot.smoke.addDragGradient(0.4, 0.85);
      slot.smoke.addDragGradient(1, 0.95);
      slot.fire = this.cloudSystem(`fx.explosion.fire`, capacity, slot.emitter);
      // Hard off the hull, then the ball stalls and rolls instead of streaking away.
      slot.fire.addDragGradient(0, 0);
      slot.fire.addDragGradient(0.35, 0.8);
      slot.fire.addDragGradient(1, 0.96);
      slot.burn = this.cloudSystem(`fx.explosion.burn`, Math.round(capacity * 1.8), slot.emitter);
      slot.burn.blendMode = ParticleSystem.BLENDMODE_STANDARD;
      slot.burn.addColorGradient(0, new Color4(1, 0.9, 0.62, 1), new Color4(1, 0.74, 0.36, 1));
      slot.burn.addColorGradient(0.16, new Color4(1, 0.52, 0.14, 0.85), new Color4(0.95, 0.36, 0.08, 0.75));
      slot.burn.addColorGradient(0.36, new Color4(0.34, 0.24, 0.19, 0.5), new Color4(0.24, 0.18, 0.16, 0.42));
      slot.burn.addColorGradient(1, new Color4(0.2, 0.2, 0.21, 0));
      slot.burn.addSizeGradient(0, 0.22, 0.4);
      slot.burn.addSizeGradient(0.3, 0.4, 0.75);
      slot.burn.addSizeGradient(1, 0.8, 1.5);
      slot.burn.minLifeTime = 0.7;
      slot.burn.maxLifeTime = 1.7;
      slot.burn.minEmitPower = 0;
      slot.burn.maxEmitPower = 0.35;
      slot.burn.startPositionFunction = (_world, position, _particle, isLocal) => {
        const source = slot.burning[Math.floor(Math.random() * slot.burning.length)];
        if (source) position.copyFrom(source);
        else position.setAll(0);
        if (!isLocal) position.addInPlace(slot.emitter.position);
      };
      slot.sparks = this.particleSystem(`fx.explosion.sparks`, Math.max(1, Math.round(capacity * 0.45)), slot.emitter);
      slot.sparks.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
      slot.sparks.minSize = 0.03;
      slot.sparks.maxSize = 0.085;
      slot.sparks.minLifeTime = 0.3;
      slot.sparks.maxLifeTime = 1.3;
      slot.sparks.minEmitPower = 5;
      slot.sparks.maxEmitPower = 26;
      slot.sparks.addDragGradient(0, 0);
      slot.sparks.addDragGradient(1, 0.7);
      slot.sparks.color1 = new Color4(1, 0.75, 0.22, 1);
      slot.sparks.color2 = new Color4(1, 0.18, 0.025, 1);
      slot.sparks.colorDead = new Color4(0.28, 0.1, 0.04, 0);
    }
  }

  /** A {@link particleSystem} drawn with cloudy, slowly turning puffs. */
  private cloudSystem(name: string, capacity: number, emitter: Mesh): ParticleSystem {
    const system = this.particleSystem(name, capacity, emitter);
    system.particleTexture = getSmokeTexture(this.scene);
    system.isAnimationSheetEnabled = true;
    system.spriteCellWidth = system.spriteCellHeight = SMOKE_SPRITE.cell;
    system.startSpriteCellID = 0;
    system.endSpriteCellID = SMOKE_SPRITE.count - 1;
    system.spriteRandomStartCell = true;
    system.spriteCellChangeSpeed = 0;
    system.maxInitialRotation = Math.PI * 2;
    system.minAngularSpeed = -0.7;
    system.maxAngularSpeed = 0.7;
    return system;
  }

  private particleSystem(name: string, capacity: number, emitter: Mesh): ParticleSystem {
    const system = new ParticleSystem(name, capacity, this.scene);
    system.particleTexture = getParticleTexture(this.scene);
    system.emitter = emitter;
    system.isLocal = true;
    system.minEmitBox = Vector3.Zero();
    system.maxEmitBox = Vector3.Zero();
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.disposeOnStop = false;
    system.gravity = Vector3.Zero();
    system.direction1 = new Vector3(-1, -1, -1);
    system.direction2 = new Vector3(1, 1, 1);
    system.blendMode = ParticleSystem.BLENDMODE_ADD;
    return system;
  }

  private configureParticles(slot: ExplosionSlot, effect: EffectConfig): void {
    const fire = slot.fire!;
    fire.reset();
    const base = effect.base;
    // Gas cools as it spreads: near-white, the authored hot colour, the authored
    // cool colour, then a dull red that dies away.
    const hot = color4(base.color1, new Color4(1, 0.9, 0.55, 1));
    const cool = color4(base.color2, new Color4(1, 0.18, 0.04, 1));
    setColorGradients(fire, [
      [0, new Color4((1 + hot.r) / 2, (1 + hot.g) / 2, (1 + hot.b) / 2, 0.9)],
      [0.18, new Color4(hot.r, hot.g * 0.94, hot.b * 0.8, 0.75)],
      [0.45, new Color4(cool.r, (cool.g * 2 + hot.g) / 3, cool.b * 0.6, 0.5)],
      [0.75, new Color4(cool.r * 0.6, cool.g * 0.65, cool.b * 0.35, 0.3)],
      [1, new Color4(cool.r * 0.25, cool.g * 0.2, cool.b * 0.1, 0)],
    ]);
    setSizeGradients(fire, base.sizeMin, base.sizeMax, 0.45, 1.5);
    fire.minLifeTime = base.lifeMin;
    fire.maxLifeTime = base.lifeMax * 1.4;
    fire.minEmitPower = effect.base.speedMin;
    fire.maxEmitPower = effect.base.speedMax;
    slot.burstCount = this.burstCountFor(effect);
    // Follow-up blasts re-feed these systems, so they are stopped with the slot
    // rather than on a timer. An empty running system draws nothing.
    fire.minEmitBox.setAll(0);
    fire.maxEmitBox.setAll(0);
    fire.manualEmitCount = slot.burstCount;
    fire.start();
    const smoke = slot.smoke;
    if (smoke) {
      smoke.reset();
      setSizeGradients(smoke, base.sizeMin, base.sizeMax, 0.8, 2.3);
      smoke.minLifeTime = base.lifeMax * 1.8;
      smoke.maxLifeTime = base.lifeMax * 4.2;
      smoke.minEmitPower = base.speedMin * 0.15;
      smoke.maxEmitPower = base.speedMax * 0.45;
      smoke.manualEmitCount = 0;
      slot.smokePending = Math.max(1, Math.round(slot.burstCount * 0.4));
      smoke.start();
    }
    if (slot.burn && slot.wreck) {
      slot.burn.reset();
      slot.burn.manualEmitCount = -1;
      slot.burn.emitRate = 0;
      slot.burn.start();
    }
    const sparks = slot.sparks!;
    sparks.reset();
    sparks.minEmitBox.setAll(0);
    sparks.maxEmitBox.setAll(0);
    sparks.manualEmitCount = Math.max(2, Math.round(slot.burstCount * 0.45));
    sparks.start();
  }

  private configureFlash(slot: ExplosionSlot, effect: EffectConfig): void {
    slot.flashMaterial.emissiveColor = color3(effect.base.color1, new Color3(1, 0.45, 0.08));
    slot.flashMaterial.alpha = FLASH_PEAK_ALPHA;
    slot.flash.scaling.setAll(2.4);
    slot.flash.position.setAll(0);
    slot.flashAgeMs = 0;
    slot.flashPeak = 1;
    slot.nextCookoff = 0;
    slot.cookoffs = NO_COOKOFFS;
    slot.shockwaveMaterial.emissiveColor = color3(effect.base.color1, new Color3(1, 0.6, 0.3));
    slot.shockwaveMaterial.alpha = SHOCK_PEAK_ALPHA;
    slot.shockwave.scaling.setAll(0.8);
    // No "up" in space: every blast throws its ring on its own plane.
    slot.shockwave.rotation.set(Math.PI / 2 + randomSigned() * 0.6, Math.random() * Math.PI, 0);
  }

  private configureChunks(slot: ExplosionSlot, effect: EffectConfig, size: number): void {
    const hot = color3(effect.base.color2, new Color3(0.8, 0.08, 0.02));
    this.chunkMaterial.emissiveColor.copyFromFloats(hot.r * 0.22, hot.g * 0.1, hot.b * 0.05);
    for (let i = 0; i < MAX_CHUNKS; i++) {
      const chunk = slot.chunks[i]!;
      if (i >= slot.chunkCount) { chunk.mesh.setEnabled(false); continue; }
      const dx = randomSigned(), dy = randomSigned(), dz = randomSigned();
      const length = Math.max(0.2, Math.hypot(dx, dy, dz));
      // Scrap is slow enough for its fire to string out behind it, not break up.
      const speed = (3.5 + Math.random() * 7) * (size < 1 ? 0.55 : 1);
      chunk.mesh.position.set(dx / length * 0.25, dy / length * 0.25, dz / length * 0.25);
      chunk.mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      const scale = (0.45 + Math.random() * 0.65) * size;
      chunk.mesh.scaling.set(scale * (0.55 + Math.random()), scale, scale * (0.55 + Math.random()));
      chunk.mesh.visibility = 1;
      chunk.mesh.setEnabled(true);
      chunk.velocity.set(dx / length * speed, dy / length * speed, dz / length * speed);
      chunk.spin.set(randomSigned() * 7, randomSigned() * 7, randomSigned() * 7);
    }
  }

  private nextSlot(): ExplosionSlot {
    for (const slot of this.slots) if (slot.ageMs < 0) return slot;
    let oldest = this.slots[0]!;
    for (let i = 1; i < this.slots.length; i++) if (this.slots[i]!.ageMs > oldest.ageMs) oldest = this.slots[i]!;
    return oldest;
  }

  private stopSlot(slot: ExplosionSlot): void {
    slot.fire?.stop(); slot.sparks?.stop(); slot.smoke?.stop(); slot.burn?.stop();
    slot.wreck?.dispose();
    slot.wreck = null;
    slot.smokePending = 0;
    slot.root.setEnabled(false);
    slot.ageMs = -1;
    slot.chunkCount = 0;
  }

  private capacityFor(effect: EffectConfig): number {
    return Math.max(1, Math.round(Math.min(effect.base.capacity, this.quality.maxEmitterCapacity) * this.quality.budgetMultiplier));
  }
}

function chunkCountFor(quality: ParticleQuality): number {
  return quality.enabled ? Math.max(4, Math.min(MAX_CHUNKS, Math.round(4 + quality.budgetMultiplier * 4))) : 4;
}
function randomSigned(): number { return Math.random() * 2 - 1; }
function sameQuality(a: ParticleQuality, b: ParticleQuality): boolean { return a.enabled === b.enabled && a.budgetMultiplier === b.budgetMultiplier && a.maxEmitterCapacity === b.maxEmitterCapacity; }
/** The burst's own scale (a missile warhead is a fraction of a hull death). */
function slotScale(slot: ExplosionSlot): number {
  const scale = slot.root.scaling.x;
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

const NO_COOKOFFS: readonly number[] = [];

/** Additive, unlit sprite whose texture supplies only the shape. */
function spriteMaterial(name: string, scene: Scene, shape: Texture): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.Black();
  m.specularColor = Color3.Black();
  m.opacityTexture = shape;
  m.disableLighting = true;
  m.backFaceCulling = false;
  m.disableDepthWrite = true;
  m.alphaMode = Constants.ALPHA_ADD;
  return m;
}

function setColorGradients(system: ParticleSystem, stops: readonly (readonly [number, Color4])[]): void {
  for (const stop of [...(system.getColorGradients() ?? [])]) system.removeColorGradient(stop.gradient);
  for (const [at, color] of stops) system.addColorGradient(at, color);
}

function setSizeGradients(system: ParticleSystem, min: number, max: number, birth: number, end: number): void {
  for (const stop of [...(system.getSizeGradients() ?? [])]) system.removeSizeGradient(stop.gradient);
  system.addSizeGradient(0, min * birth, max * birth);
  system.addSizeGradient(0.3, min * (birth + (end - birth) * 0.65), max * (birth + (end - birth) * 0.65));
  system.addSizeGradient(1, min * end, max * end);
}
function color3(hex: string, fallback: Color3): Color3 { try { return Color3.FromHexString(hex); } catch { return fallback; } }
function color4(hex: string, fallback: Color4): Color4 { const c = color3(hex, new Color3(fallback.r, fallback.g, fallback.b)); return new Color4(c.r, c.g, c.b, 1); }
