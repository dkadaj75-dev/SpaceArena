import { z } from "zod";
import { baseShape } from "./base.js";

/**
 * Render quality tiers, cheapest first. The array order **is** the ranking used
 * by tier selection and by the auto-tier promote/demote step — there is no
 * separate `rank` field to keep in sync.
 */
export const QUALITY_TIERS = ["low", "med", "high", "ultra"] as const;
export type QualityTier = (typeof QUALITY_TIERS)[number];

/** Rank of a tier (0 = cheapest). Used for ordering/comparison. */
export function qualityTierRank(tier: QualityTier): number {
  return QUALITY_TIERS.indexOf(tier);
}

/**
 * ROADMAP §10 5.6 — one render-quality tier, entirely data-driven. Every field
 * here is consumed by a specific renderer site; nothing is decorative:
 *
 * - `probe`     → initial tier pick from the device capabilities probe
 * - `autoTier`  → first-seconds FPS measurement that may demote/promote once
 * - `render`    → `Engine.setHardwareScalingLevel` + DPR cap + static freezing
 * - `glow`      → the arena `GlowLayer` (measured at ~half of all draw calls)
 * - `particles` → `ShipSocketRig` emitter capacity/rate budget
 * - `asteroids` → asteroid master `addLODLevel` distances + instancing mode
 * - `projectiles` → projectile pool instancing mode
 * - `scene`     → optional static decoration (starfield density, spawn markers)
 */
export const qualitySchema = z.object({
  ...baseShape("quality"),
  /** Which tier this config *is*. Exactly one config per tier is expected. */
  tier: z.enum(QUALITY_TIERS),

  /**
   * Minimum device capabilities for this tier to be picked automatically.
   * Selection walks tiers best-first and takes the first whose probe passes,
   * falling back to the cheapest tier when none does.
   */
  probe: z.object({
    /** Minimum `navigator.hardwareConcurrency` (0 = no requirement). */
    minCores: z.number().int().nonnegative(),
    /** Minimum `navigator.deviceMemory` in GB (0 = no requirement). */
    minMemoryGb: z.number().nonnegative(),
    /** May this tier be auto-selected on a device the UA reports as mobile? */
    allowMobile: z.boolean(),
  }),

  /**
   * First-seconds FPS check (once per match, with hysteresis). Measured over
   * `sampleWindowMs` starting `sampleAfterMs` into the match; below
   * `demoteBelowFps` steps down one tier, above `promoteAboveFps` steps up one.
   * The gap between the two thresholds *is* the hysteresis band.
   */
  autoTier: z.object({
    /** Warm-up before sampling starts (shader compilation, first spawns). */
    sampleAfterMs: z.number().nonnegative(),
    /** Length of the FPS averaging window. */
    sampleWindowMs: z.number().positive(),
    /** Average FPS below this demotes one tier. Use 0 to never demote. */
    demoteBelowFps: z.number().nonnegative(),
    /** Average FPS above this promotes one tier. Use 0 to never promote. */
    promoteAboveFps: z.number().nonnegative(),
  }),

  render: z.object({
    /**
     * Babylon hardware scaling **multiplier** applied on top of the capped
     * device pixel ratio. 1 = native (capped) resolution, 1.33 = render at 75%
     * of it. Larger = fewer pixels = faster.
     */
    hardwareScalingMultiplier: z.number().min(0.5).max(4),
    /** Device-pixel-ratio ceiling before the multiplier is applied. */
    maxDevicePixelRatio: z.number().min(0.5).max(4),
    /**
     * Freeze world matrices + materials on the static arena meshes. Correctly
     * unfrozen on rebuild and while the dev editor hides the arena.
     */
    freezeStatics: z.boolean(),
  }),

  glow: z.object({
    /** The arena `GlowLayer`. Off is the single biggest measured draw-call win. */
    enabled: z.boolean(),
    intensity: z.number().nonnegative(),
    /** Optional blur kernel override; Babylon's default is used when omitted. */
    blurKernelSize: z.number().positive().optional(),
    /** Main glow render-target scale; omitted keeps Babylon's default (0.5). */
    textureRatio: z.number().positive().max(1).optional(),
  }),

  particles: z.object({
    /** Build emitter particle systems at all. */
    enabled: z.boolean(),
    /** Scales every emitter's capacity *and* emit rate (0..1.25). */
    budgetMultiplier: z.number().min(0).max(1.25),
    /** Hard ceiling on one emitter's Babylon capacity, before the multiplier. */
    maxEmitterCapacity: z.number().int().nonnegative(),
    /** Capacity of one smoke-trail emitter (already final, not multiplied); omitted = `maxEmitterCapacity`. */
    maxTrailCapacity: z.number().int().nonnegative().optional(),
    /** Maximum systems built for a remote ship; omitted/zero keeps every authored socket. */
    maxRemoteShipSystems: z.number().int().nonnegative().optional(),
    /** Camera distance beyond which ship particles and shield shells are stopped. */
    shipEffectCullDistance: z.number().positive().optional(),
  }),

  asteroids: z.object({
    /**
     * `addLODLevel` distances on the asteroid masters, in world units, measured
     * from the CAMERA. The in-match rig is the chase camera (FLIGHT.md §3): orbit
     * radius ~12-20 at a low tilt, which is a much longer sightline than the old
     * 30-90 top-down orbit — a rock 200 units down the lane is on screen and near
     * the horizon, where a swap to the low-poly LOD is invisible but a cull is
     * not. Retune these together with `camera.chase`. `0` disables that level.
     */
    lodMediumDistance: z.number().nonnegative(),
    lodLowDistance: z.number().nonnegative(),
    /** Distance past which asteroids stop drawing entirely (0 = never cull). */
    lodCullDistance: z.number().nonnegative(),
    /**
     * Ignore `render.model` on asteroid configs and draw the procedural recipe
     * instead. The escape hatch for the cheapest tier: the authored rocks are
     * 3.2k-7.7k tris each and a dense belt puts ~360k of them in frustum, which
     * is comfortable on a mid GPU and not on a budget phone. Optional so an
     * already-published pack stays valid; omitted = use the models.
     */
    proceduralOnly: z.boolean().optional(),
    /**
     * No special batching knob is needed here: asteroids already render as
     * hardware `InstancedMesh` per master. Measured on the practice arena, 10
     * asteroids across 2 masters batch to 2 draw calls, so there is nothing
     * left on the table at current densities for a thin-instance path (or
     * similar) to win back.
     */
  }),

  projectiles: z.object({
    /**
     * Draw pooled projectiles as `InstancedMesh` (one draw call per kind)
     * instead of individual cloned meshes. Measured: each cloned mesh costs 2
     * draw calls (base + glow), so 48 in flight cost +96.
     */
    useInstances: z.boolean(),
  }),

  scene: z.object({
    /** Draw the arena's equirectangular panorama (one inside-out sphere). */
    skyboxEnabled: z.boolean().default(true),
    /**
     * Use the procedural hex shader for spherical boundaries. False keeps the
     * allocation-free proximity/color curve but renders it on a plain shell.
     */
    boundaryShieldShader: z.boolean().default(true),
    /** Starfield point count in the skybox `PointsCloudSystem`. */
    starfieldPoints: z.number().int().nonnegative(),
    /**
     * Draw the colored team spawn-point gizmos. **Off in every shipped tier** —
     * they are an authoring aid, not match furniture. The dev Map editor forces
     * them back on for its own session (see `SceneBuilder.setSpawnMarkerOverride`),
     * so designers keep seeing spawns without the flag lying to players.
     */
    spawnMarkers: z.boolean(),
    /** Low-cost tiers may hide large transparent landmarks past this world distance. */
    transparentShellCullDistance: z.number().positive().optional(),
    /**
     * Ambient dust motes drifting through the arena volume, so a 300-radius
     * bubble does not read as an empty room and so the player's own speed is
     * legible against something. Lives HERE rather than on the arena because
     * every field of it is a render-density/overdraw budget — the same reason
     * `starfieldPoints` is a tier knob — and because a per-arena count would be
     * re-tuned per device anyway. Optional so an already-published pack stays
     * valid; omitted ⇒ the client's documented defaults.
     */
    dust: z
      .object({
        /**
         * Particles alive at once. `0` disables the system entirely (the low
         * tier's setting: alpha-blended sprites are pure overdraw, which is the
         * one budget a phone at the cheapest tier has least of).
         */
        count: z.number().int().nonnegative(),
        /** Sprite world size. Motes, not snowballs — a few tenths of a unit. */
        size: z.number().positive(),
        /** Peak sprite alpha 0..1. Subtle by design. */
        alpha: z.number().min(0).max(1),
        /** Mote drift speed in world units/sec, independent of the ship. */
        driftSpeed: z.number().nonnegative(),
        /**
         * Edge length of the recycling box that follows the player. Particles
         * only ever exist inside it, so the whole bubble never needs filling.
         */
        boxSize: z.number().positive(),
      })
      .optional(),
    /** Static terrain-prop density/LOD budget. Omitted keeps full terrain. */
    terrain: z
      .object({
        enabled: z.boolean().default(true),
        /** Positive multiplier on authored world-space LOD distances. */
        lodBias: z.number().positive().default(1),
      })
      .optional(),
    /**
     * Ship-hull LOD distance budget, same shape and intent as `terrain` above
     * minus the enable toggle — a match cannot hide a ship the way it can hide
     * a terrain prop. Omitted keeps authored distances (40/90/180 for the
     * shipped hulls). The local player's own hull pins LOD0 regardless of this
     * bias (`EntityView.pinInstanceLod0`), so the effect is confined to
     * remote ships: a low-tier bias of 0.55 pulls the first rung to 22u,
     * comfortably inside the ~55u default / ~8-12u chase camera radius band
     * where a budget GPU is spending triangles on hulls it can barely resolve.
     */
    ships: z
      .object({
        /** Positive multiplier on authored world-space LOD distances. */
        lodBias: z.number().positive().default(1),
        /**
         * How many of a hull's heaviest authored levels to never load. A level-0
         * hull is ~100 MB of texture memory and a match seats several, which is
         * more than a phone will give a browser tab; `1` starts every hull on its
         * first LOD instead, at a quarter of the texels.
         */
        skipLevels: z.number().int().min(0).max(3).default(0),
      })
      .optional(),
  }),
});

export type QualityConfig = z.infer<typeof qualitySchema>;
