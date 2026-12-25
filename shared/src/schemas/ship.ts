import { z } from "zod";
import { baseShape } from "./base.js";
import { collider, renderRecipe, resists, shipCombat } from "./common.js";
import type { ModuleConfig } from "./module.js";
import { shipSkinWiring } from "./skin.js";
import {
  hardpointSocket,
  socketSchema,
  type FittableSocket,
  type HardpointSocket,
  type InternalSocket,
  type SocketConfig,
} from "./socket.js";

const shipCore = z.object({
  hull: z.object({
    base: z.number().positive(),
    resists,
  }),
  /**
   * ROLE PROFILE — what this hull DELIVERS, the counterpart to `hull.resists`.
   * Outgoing damage per leaf type, rate of fire per weapon type, and shield
   * reserve efficiency. Absent (and every absent field inside it) is 1, i.e.
   * the hull exactly as it flew before the block existed.
   */
  combat: shipCombat.optional(),
  engine: z.object({
    nominalSpeed: z.number().positive(),
    accel: z.number().positive(),
    turnRate: z.number().positive(),
  }),
  /**
   * Hull-wide energy RECHARGE multiplier: how fast every module tank on this
   * hull (boost, shields, active utilities) refills while it rests. Fitted
   * generators multiply on top of this.
   */
  recharge: z.object({ multiplier: z.number().positive().default(1) }).default({ multiplier: 1 }),
  /**
   * Hull-wide STORE multiplier: how big the tanks a hull carries are, relative
   * to the module's authored capacity. This changes the RHYTHM (longer bursts,
   * longer refills) without touching the duty cycle.
   */
  energyStore: z.object({ multiplier: z.number().positive().default(1) }).default({ multiplier: 1 }),
  /**
   * POWER RAIL capacity (owner 2026-07-31) — the second energy axis, and the
   * one that decides what can be online AT ONCE.
   *
   * Think voltage vs amperage. A module's own `energy` tank is the reservoir it
   * drains over time; this is the instantaneous current the hull can deliver.
   * Every active hardpoint module occupies its `power.draw` while it is up, and
   * the total may never exceed this. Since the transformer family was retired
   * (owner 2026-08-22) this is a pure HULL property: the rail is as wide as the
   * airframe was built, and no bay widens it. Choosing a hull is therefore
   * choosing how much you can run together.
   *
   * A fitting whose modules sum past this is still legal to build — the Hangar
   * warns — it simply cannot have them all online simultaneously.
   */
  power: z
    .object({ capacity: z.number().nonnegative().default(0) })
    .default({ capacity: 0 }),
  /**
   * Ship-wide efficiency multipliers (owner 2026-07-31): `energyDraw` scales
   * every module's own energy draw. It defaults to 1 (the hull as authored).
   *
   * This was the transformer's lever until that family was retired (owner
   * 2026-08-22); the ENGINE line owns it now, and moves it the other way — an
   * Earth Engine buys speed by making the whole ship thirstier ("Power draw
   * +20%" is `efficiency.energyDraw` × 1.2). The plumbing is unchanged, which
   * is the point: EnergySystem still bills exactly one multiplier per drain.
   */
  efficiency: z
    .object({ energyDraw: z.number().nonnegative().default(1) })
    .default({ energyDraw: 1 }),
  /**
   * Sensor suite (FLIGHT.md §2). Drives the heading-relative lock cone every
   * weapon fires through, so it is a per-ship stat like engine or hull — and it
   * goes through the resolver, which is what lets modules move it.
   * Keep `lockRange` at or above the longest weapon range the hull can fit, or
   * range (not lock) becomes the binding constraint on reach.
   */
  sensors: z.object({
    /** Max distance at which an enemy can be locked (world units). */
    lockRange: z.number().positive(),
    /** Seconds of continuous in-cone tracking needed for a full lock. */
    lockTimeSec: z.number().positive(),
    /** FULL cone width in degrees; the half-angle used by the sim is coneDeg/2. */
    coneDeg: z.number().positive(),
  }),
});

/**
 * Hard ceiling on a hull's fittable sockets (hardpoints + internals share one
 * index space — see {@link hardpointsOf}).
 *
 * Set by the netcode, not by taste: the flight order's `triggers` field is a
 * 16-bit mask over that index, so slot 16 has no bit to be fired with. It is
 * also comfortably above every shipped hull (the widest has 9) and above what a
 * thumb could reach on a phone.
 */
export const MAX_FITTABLE_SOCKETS = 16;

export const shipSchema = z
  .object({
    ...baseShape("ship"),
    class: z.string(),
    /**
     * Purchase price in credits. OPTIONAL, and absent means 0 (free) — read it
     * through {@link shipPrice}, never directly. The shop still runs the real
     * buy step against that 0, which is what makes turning the economy back on a
     * content edit rather than a code change.
     */
    price: z.number().int().nonnegative().optional(),
    /** `false` ⇒ only a script puts it in the air: never offered, sold, or joined with (see `playerShips`). */
    playable: z.boolean().optional(),
    core: shipCore,
    /**
     * Socket graph (replaces the old flat `hardpoints[]`). Hardpoint sockets are
     * module attachment points; emitter sockets bind particle effects to runtime
     * signals. Nothing about socket count/placement is hardcoded — the sim derives
     * the ordered hardpoint list via {@link hardpointsOf}.
     *
     * MIGRATION: the Nth `kind: "hardpoint"` socket (in array order) IS hardpoint
     * index N, so `defaultFitting` stays positional in hardpoint order and existing
     * DB fittings keep their indices.
     */
    sockets: z.array(socketSchema).min(1),
    /** Module ids fitted by default, in hardpoint order. */
    defaultFitting: z.array(z.string()),
    render: renderRecipe,
    /**
     * SKINS LOGIC: which of THIS model's materials each skin element covers,
     * and which emitter sockets count as propulsion. Authored once per hull in
     * the F10 Ship tool; every skin targeting this hull then addresses elements
     * rather than material names.
     *
     * An element wired to nothing is a GATE, not a default: a skin's canopy
     * style cannot reach a hull whose canopy list is empty. That is deliberate
     * — it is how a designer decides which plates of a specific model a livery
     * is allowed to touch at all.
     */
    skin: shipSkinWiring.optional(),
    collider,
  })
  .superRefine((ship, ctx) => {
    const ids = new Set<string>();
    for (const s of ship.sockets) {
      if (ids.has(s.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `duplicate socket id: ${s.id}`, path: ["sockets"] });
      }
      ids.add(s.id);
    }
    if (!ship.sockets.some((s) => s.kind === "hardpoint")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "ship must have at least one hardpoint socket", path: ["sockets"] });
    }
    // The per-weapon trigger mask on the wire is 16 bits (2026-08-21), so a slot
    // past index 15 could never be fired from the HUD. Failing at content load
    // is the whole point: the alternative is a hull that builds, flies, and has
    // a gun nothing can pull the trigger on.
    const fittable = ship.sockets.filter((s) => s.kind === "hardpoint" || s.kind === "internal").length;
    if (fittable > MAX_FITTABLE_SOCKETS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `ship has ${fittable} fittable sockets; the wire's weapon-trigger mask addresses at most ${MAX_FITTABLE_SOCKETS}`,
        path: ["sockets"],
      });
    }
  });

export type ShipConfig = z.infer<typeof shipSchema>;


/** A hull's price in credits; an unauthored `price` is free, not "unknown". */
export function shipPrice(ship: Pick<ShipConfig, "price">): number {
  return ship.price ?? 0;
}

/**
 * The ship's FITTABLE sockets — hardpoints and internals alike — in array
 * order. **This ordered list defines the module slot index**: element `i` is the
 * attachment point addressed by index `i` throughout the sim, fitting
 * validation, seeding and the netcode, and a fitting is one positional array
 * over it.
 *
 * Internals joined this list rather than getting an index space of their own
 * (owner 2026-07-31) precisely so none of that had to change: a ship's systems
 * bay is just more slots, distinguished by `kind` where the distinction matters
 * (the HUD shows buttons only for hardpoints).
 *
 * The runtime field is still called `hardpointIndex` — it is the wire name and
 * the DB's `hardpointMap` key, so renaming it would be a migration for no
 * behavioural gain.
 */
export function hardpointsOf(ship: ShipConfig): FittableSocket[] {
  return ship.sockets.filter((s): s is FittableSocket => s.kind === "hardpoint" || s.kind === "internal");
}

/**
 * The engine bay of a hull that shows its engine: what is fitted there is drawn
 * around the nozzles of `render.exhaust`, not on the socket.
 */
export function isEngineBay(ship: Pick<ShipConfig, "render">, socket: FittableSocket): boolean {
  return socket.kind === "internal" && socket.accepts.includes("engine") && !!ship.render.exhaust && !!ship.render.moduleStyle;
}

/**
 * The 3D model on one of a ship's sockets: the fitted module in this hull's own
 * style, or the style's cover plate when nothing is fitted. Null for what sits
 * inside the hull — everything but the engine — and on a hull whose weapons are
 * part of its own model.
 */
export function moduleModelPath(
  ship: Pick<ShipConfig, "render">,
  socketKind: FittableSocket["kind"],
  module: Pick<ModuleConfig, "render"> | null | undefined,
): string | null {
  const style = ship.render.moduleStyle;
  if (!style) return null;
  if (socketKind === "internal" && (!module || !ship.render.exhaust)) return null;
  if (!module) return `modules/models/${style}/empty.glb`;
  return module.render?.model.replace("{style}", style) ?? null;
}

/** Picture of a module as this hull wears it, for its card in the hangar. Null when it has none. */
export function modulePicturePath(ship: Pick<ShipConfig, "render">, module: Pick<ModuleConfig, "render">): string | null {
  const style = ship.render.moduleStyle;
  return (style && module.render?.picture?.replace("{style}", style)) || null;
}

/** Only the weapon/shield sockets, in fitted-slot order. */
export function weaponHardpointsOf(ship: ShipConfig): HardpointSocket[] {
  return ship.sockets.filter((s): s is HardpointSocket => s.kind === "hardpoint");
}

/** Only the systems-bay sockets, in fitted-slot order. */
export function internalsOf(ship: ShipConfig): InternalSocket[] {
  return ship.sockets.filter((s): s is InternalSocket => s.kind === "internal");
}

/** Every emitter socket on a ship, in array order. */
export function emittersOf(ship: ShipConfig): Extract<SocketConfig, { kind: "emitter" }>[] {
  return ship.sockets.filter((s): s is Extract<SocketConfig, { kind: "emitter" }> => s.kind === "emitter");
}

// Re-export the socket-kind schemas so consumers can `import { hardpointSocket }`
// from the ship module if they prefer; the canonical home is ./socket.ts.
export { hardpointSocket };
