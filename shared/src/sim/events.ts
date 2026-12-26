import type { DamageType } from "../schemas/common.js";
import type { EntityId } from "./components.js";
import type { ModuleState } from "./components.js";

/**
 * Sim-produced events drained by the caller each tick. The sim never knows about
 * rendering/audio; it only announces what happened by id so a render/HUD layer
 * (or the netcode) can react. Action-id hooks (`onFire`, `onActivate`, ...) are
 * surfaced here as `actions` arrays — interpretation lives outside the sim.
 */
/**
 * What LANDED the hit, as opposed to what kind of damage it did (owner
 * 2026-08-23). The two are genuinely different questions: `damageType` is the
 * mitigation channel (`kinetic` / `energy` / `hybrid`), while this is the thing
 * the player watched arrive — and a renderer that wants to blow a warhead up on
 * the hull needs the second one, since a missile's authored type is `hybrid`
 * and nothing else about the event says "missile". Same union as
 * `projectileFired.kind`, deliberately, so the two beats of one shot agree.
 *
 * Optional on the events that carry it: a producer with nothing to say (a hull
 * scraping an asteroid, an old peer that predates the field) simply omits it,
 * and the renderer falls back to its damage-type reading.
 */
export type HitWeapon = "beam" | "kinetic" | "missile";

export type SimEvent =
  /** Auto-targeting picked (or dropped) a lock candidate — `targetId: null` means dropped. */
  | { type: "targetSet"; entityId: EntityId; targetId: EntityId | null }
  /** Lock completed on `targetId` — weapons are now free to fire (FLIGHT.md §2). */
  | { type: "lockAcquired"; entityId: EntityId; targetId: EntityId }
  /** Lock broke (progress drained to 0, or the target died/changed). */
  | { type: "lockLost"; entityId: EntityId }
  | {
      type: "moduleStateChanged";
      entityId: EntityId;
      hardpointIndex: number;
      moduleId: string;
      from: ModuleState;
      to: ModuleState;
      actions?: string[];
    }
  /**
   * A ship blew its countermeasure pod clear (owner 2026-07-31): the decoy is live and
   * `decoyId` is drifting behind it as a lure. Renderers flash the dump, HUDs
   * start the cooldown readout.
   */
  | { type: "countermeasureJettisoned"; entityId: EntityId; decoyId: EntityId; moduleId: string; actions?: string[] }
  /**
   * A support pulse was spent (owner 2026-08-22): the slowing ray reached for
   * the lock, or the repair field went off. Emitted whether or not it LANDED —
   * the cooldown is spent either way, and a renderer wants to draw the emitter
   * firing regardless. `targetId` is the locked ship a `slow` reached for (null
   * when there was no lock); a `repairField` never has one.
   */
  | {
      type: "abilityFired";
      entityId: EntityId;
      hardpointIndex: number;
      moduleId: string;
      kind: "slow" | "repairField";
      targetId: EntityId | null;
      actions?: string[];
    }
  /** A slow LANDED on `entityId` (fresh or refreshed) — see `AbilitySystem.applySlow`. */
  | { type: "slowApplied"; entityId: EntityId; sourceId: EntityId | null; factor: number; durationSec: number }
  /** The slow on `entityId` ran out and the hull flies free again. */
  | { type: "slowExpired"; entityId: EntityId }
  /**
   * Hull given back by a repair field. The mirror of a `damage` event and
   * deliberately shaped like one, so a HUD can float it with the same widget in
   * the other colour. `amount` is what was ACTUALLY restored after the hull cap,
   * so it is never larger than the hole it filled.
   */
  | { type: "hullRepaired"; targetId: EntityId; sourceId: EntityId; amount: number; moduleId: string }
  /** A repair gate took a ship on; `hullRepaired` follows for each step of the work. */
  | { type: "repairStarted"; entityId: EntityId; gateId: string }
  | {
      type: "projectileFired";
      ownerId: EntityId;
      /** Which mount fired: two guns of one kind on a ship share a `moduleId`, and often a tick. */
      hardpointIndex: number;
      moduleId: string;
      kind: "beam" | "kinetic" | "missile";
      projectileId?: EntityId;
      targetId: EntityId | null;
      actions?: string[];
    }
  | {
      type: "damage";
      targetId: EntityId;
      sourceId: EntityId | null;
      amount: number;
      damageType: DamageType;
      isAsteroid: boolean;
      /** A critical strike. Absent for an ordinary hit. */
      crit?: boolean;
      /** What landed the hit ({@link HitWeapon}), when the producer knew. */
      weapon?: HitWeapon;
      /**
       * World-space point the hit landed on, when the producer knew one — a
       * projectile reports where it was standing on the tick it connected.
       * Hitscan weapons omit it: a beam has no travelling body, and the client
       * already draws its strike where the drawn beam meets the target.
       */
      pos?: { x: number; y: number; z: number };
    }
  | {
      type: "shieldAbsorb";
      targetId: EntityId;
      sourceId: EntityId | null;
      hardpointIndex: number;
      /** What landed the hit ({@link HitWeapon}) — a warhead stopped by a shield still detonates. */
      weapon?: HitWeapon;
      /** World-space point the hit landed on, when the producer knew one. */
      pos?: { x: number; y: number; z: number };
      /** Shield CHARGE spent soaking the hit — the module's own accounting. */
      amount: number;
      /**
       * Hull the soak SAVED: `amount` carried through the hull stage
       * (`× hullMult × (1 - resist)`). Distinct from `amount` — an energy hit
       * soaked for 10 charge only ever threatened 5 hull — and it is this one a
       * HUD floats, because a "damage avoided" number is only readable next to
       * the damage numbers if it is measured the same way.
       */
      hullAvoided: number;
      damageType: DamageType;
      /** A critical strike, stopped. Absent for an ordinary hit. */
      crit?: boolean;
    }
  | {
      type: "entityDestroyed";
      entityId: EntityId;
      killerId: EntityId | null;
      isAsteroid: boolean;
      team?: number;
      /** World-space death point captured before cleanup removes the entity. */
      pos?: { x: number; y: number; z: number };
    }
  | { type: "boundaryHit"; entityId: EntityId; rule: "bounce" | "damage" | "damageAndBounce" | "warning" }
  /**
   * Capture-the-flag beats (owner 2026-07-31). `flagTeam` is always the team the
   * flag BELONGS to — the one defending it — so a HUD can phrase every one of
   * these from the viewer's side ("they have your flag" vs "you have theirs")
   * without tracking flag identity itself.
   */
  | { type: "flagTaken"; flagId: EntityId; flagTeam: number; carrierId: EntityId; carrierTeam: number }
  /** A carrier died or left: the flag is loose in space with `returnSec` on its clock. */
  | { type: "flagDropped"; flagId: EntityId; flagTeam: number; carrierId: EntityId | null; returnSec: number }
  /**
   * The flag is back on its stand. `byId` is the defender who touched it home,
   * or null when its drop timer simply ran out.
   */
  | { type: "flagReturned"; flagId: EntityId; flagTeam: number; byId: EntityId | null; timedOut: boolean }
  /** A run scored. `scoringTeam` took `flagTeam`'s flag to its own base. */
  | {
      type: "flagCaptured";
      flagId: EntityId;
      flagTeam: number;
      carrierId: EntityId;
      scoringTeam: number;
      captures: number;
    }
  /**
   * One whole second ticked off the start countdown. `remaining` is the number
   * now on screen (3, then 2, then 1) — the same integer the HUD displays, so
   * the audio cue and the numeral can never disagree. Emitted by the sim, which
   * makes the beat identical for both clients of an online match.
   */
  | { type: "countdownTick"; remaining: number }
  /** The countdown reached zero: the match is live this tick ("GO"). */
  | { type: "matchStarted" }
  | { type: "matchEnded"; winnerTeam: number | null; reason: "winCondition" | "elimination" };

export type SimEventType = SimEvent["type"];
