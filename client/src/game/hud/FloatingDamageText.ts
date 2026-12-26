import type { EntityId, SimEvent, Snapshot } from "@space-arena/shared";
import type { FlightHudBinding } from "./FlightControls.js";
import { findShip } from "../snapshotLookup.js";
import type { ProjectedPoint } from "./flightHudLayout.js";

const MAX_LABELS = 32;
const LIFETIME_MS = 1000;
/** A critical strike stays longer: it hangs where it landed for a while before it rises. */
const CRIT_LIFETIME_MS = 1500;
const CRIT_HANG_MS = 450;
/** It bursts out this much bigger than it settles, and takes this long to. */
const CRIT_BURST = 1.2;
const CRIT_BURST_MS = 170;
/**
 * Hits this close together, counted from the first of them, share one number: a volley
 * reads as one, and a fast cannon stays readable. Longer, and a held trigger would roll
 * everything it lands into a single number that only ever grows.
 */
const MERGE_WINDOW_MS = 130;
/** How far to either side of the ship the numbers fan out (px): ordinary ones, and critical strikes. */
const FAN_PX = 72;
const CRIT_FAN_PX = 52;
/** Room a critical strike needs: a new one pushes those on its side of the ship up by as much. */
const CRIT_ROW_PX = 34;
/** Where a number starts above the middle of the ship, and how much higher it ends. */
const START_PX = 20;
const CRIT_START_PX = 38;
const RISE_PX = 46;
const SELF_X_FRACTION = 0.58;
const SELF_Y_FRACTION = 0.68;

/** Distance (world units) inside which a damage value is drawn at full strength. */
export const DAMAGE_FULL_VISIBLE_DISTANCE = 400;
/** Distance (world units) at and beyond which a damage value is never drawn. */
export const DAMAGE_HIDDEN_DISTANCE = 500;

/**
 * Which layer of the target the value describes. `hull` is damage DEALT and is
 * coloured by {@link DamageRelation}; `shield` is damage AVOIDED by an active
 * shield, and reads small and blue for everyone — see the note on
 * {@link DamageRelation} for why that exception is deliberate.
 */
type DamageLayer = "shield" | "hull" | "repair";
/**
 * Board semantics (design system v1.0): red is threat/damage to MY side, white
 * is neutral information. So a value is coloured by WHO took the hit, not by
 * who threw it — my own hull, a teammate's hull and an enemy's hull read the
 * same way every time.
 *
 * Shield values sit OUTSIDE that axis: damage a bubble avoided is not a threat
 * to anyone, so it takes the HUD's own blue (`--hud-primary`) and a smaller
 * type size regardless of relation, and the relation is kept on the slot only so
 * a friendly and a hostile absorb never merge into one label.
 *
 * REPAIR (2026-08-22) sits outside it for the mirror-image reason: hull GIVEN
 * BACK by a repair field is the only good news on the rail, and it is drawn in
 * the one colour nothing else uses (`--sa-green-500`) with a leading `+`. A heal
 * can only ever land on your own side, so it carries the friendly relation and
 * can never merge with a damage label on the same hull.
 */
type DamageRelation = "friendly" | "hostile";

interface LabelSlot {
  readonly el: HTMLDivElement;
  active: boolean;
  targetId: EntityId;
  layer: DamageLayer;
  relation: DamageRelation;
  crit: boolean;
  amount: number;
  ageMs: number;
  bornAtMs: number;
  lateralPx: number;
  liftPx: number;
  /** Where the ship was when last seen: the number of the shot that destroyed it still has a place. */
  seen: boolean;
  x: number;
  y: number;
  z: number;
  lastX: number;
  lastY: number;
  lastOpacity: number;
  lastPop: number;
}

const lifetimeOf = (slot: LabelSlot): number => (slot.crit ? CRIT_LIFETIME_MS : LIFETIME_MS);

/** How far a number is on its way up, 0..1. */
function riseOf(slot: LabelSlot): number {
  const hang = slot.crit ? CRIT_HANG_MS : 0;
  return Math.max(0, slot.ageMs - hang) / (lifetimeOf(slot) - hang);
}

/** How much bigger than its settled size a critical strike's number is, `ageMs` after it lands. */
export function critPop(ageMs: number): number {
  const left = Math.max(0, 1 - ageMs / CRIT_BURST_MS);
  return 1 + CRIT_BURST * left * left;
}

/**
 * Rounded combat value — ALWAYS a whole number. A decimal point in a floating
 * value reads as noise at speed (and a sustained beam produced a per-tick
 * "2.5" that never sat still), so the board quotes integers only. A hit that
 * landed at all is floored to `1`: the caller has already rejected `amount <= 0`,
 * so a real hit must never be reported as nothing.
 */
export function formatDamageAmount(amount: number): string {
  return String(Math.max(1, Math.round(amount)));
}

/**
 * What one label prints: a bare integer for damage, and a SIGNED one for a
 * repair, so a heal and a hit are never read as the same event at a glance.
 */
export function labelTextFor(layer: DamageLayer, amount: number): string {
  const text = formatDamageAmount(amount);
  return layer === "repair" ? `+${text}` : text;
}

/** Size is intentionally capped: a kill is emphatic without covering the ship. */
export function damageTextScale(amount: number): number {
  return Math.min(1.65, 0.9 + Math.sqrt(Math.max(0, amount)) * 0.115);
}

/**
 * Distance falloff for a damage value, mirroring the audio range model: fully
 * opaque out to {@link DAMAGE_FULL_VISIBLE_DISTANCE}, a straight line down to
 * zero at {@link DAMAGE_HIDDEN_DISTANCE}, and nothing past it.
 *
 * A non-finite distance means the viewer or the target could not be placed this
 * frame; that reads as "right here" (opacity 1) so a missing position can never
 * blank a value that was legitimately in view.
 */
export function damageDistanceOpacity(distance: number): number {
  if (!Number.isFinite(distance) || distance <= DAMAGE_FULL_VISIBLE_DISTANCE) return 1;
  if (distance >= DAMAGE_HIDDEN_DISTANCE) return 0;
  return (DAMAGE_HIDDEN_DISTANCE - distance) / (DAMAGE_HIDDEN_DISTANCE - DAMAGE_FULL_VISIBLE_DISTANCE);
}

/**
 * Fixed DOM pool for RPG-style floating combat values: every hit throws its own number,
 * which rises and fades, and a CRITICAL STRIKE throws a big gold one that bursts out,
 * hangs there and never mixes with the others. Events may allocate no
 * labels after construction: a new hit takes a dormant slot, or the oldest live
 * one when saturated. During an ordinary quiet render frame it performs no DOM
 * writes at all.
 */
export class FloatingDamageText {
  private readonly container: HTMLDivElement;
  private readonly slots: LabelSlot[] = [];
  private readonly projected: ProjectedPoint = { x: 0, y: 0, behind: false };
  private clockMs = 0;
  private randomState = 0x9e3779b9;
  private side = 1;
  private critSide = -1;
  /** The player asked their device for less movement: critical strikes are big, but do not burst. */
  private readonly still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Latest snapshot's ships, borrowed (never copied) for team lookups. */
  private ships: Snapshot["ships"] | null = null;
  /**
   * Viewer position for the distance falloff. The local hull IS the camera's
   * subject (the chase rig follows it), so reading it off the snapshot already
   * handed to {@link update} costs nothing and needs no extra binding: no
   * plumbing, no per-frame allocation, and it is exactly the point the audio
   * range model listens from. `viewerKnown` is false while the player is dead
   * or absent from the snapshot, which reads as "no distance information".
   */
  private viewerKnown = false;
  private viewerX = 0;
  private viewerY = 0;
  private viewerZ = 0;

  constructor(
    root: HTMLElement,
    private readonly playerId: EntityId,
    private readonly binding: Pick<FlightHudBinding, "project"> | null,
  ) {
    this.container = document.createElement("div");
    this.container.className = "hud-floating-damage";
    root.appendChild(this.container);
    for (let i = 0; i < MAX_LABELS; i++) {
      const el = document.createElement("div");
      el.className = "hud-damage-number";
      el.hidden = true;
      this.container.appendChild(el);
      this.slots.push({
        el,
        active: false,
        targetId: 0,
        layer: "hull",
        relation: "hostile",
        crit: false,
        amount: 0,
        ageMs: 0,
        bornAtMs: -Infinity,
        lateralPx: 0,
        liftPx: 0,
        seen: false,
        x: 0,
        y: 0,
        z: 0,
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastOpacity: Number.NaN,
        lastPop: 1,
      });
    }
  }

  /**
   * MY fight only (owner request 2026-08-15). A ten-ship match trades hits
   * constantly, and every exchange on the far side of the arena used to throw
   * its own labels — noise the player cannot act on, competing with the two
   * numbers that decide their next move. A hit is drawn only when the player
   * DEALT it or TOOK it; everyone else's duel is silent.
   */
  private isMine(sourceId: EntityId | null, targetId: EntityId): boolean {
    return sourceId === this.playerId || targetId === this.playerId;
  }

  consumeEvents(events: readonly SimEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      if (event.type === "damage" && !event.isAsteroid) {
        if (!this.isMine(event.sourceId, event.targetId)) continue;
        this.add(event.targetId, event.amount, "hull", event.crit);
      } else if (event.type === "hullRepaired") {
        // Same "my fight only" rule as the two above: the pulse I cast, or the
        // one that healed me. A medic on the far side of the arena topping up
        // their own wing is not my business.
        if (!this.isMine(event.sourceId, event.targetId)) continue;
        this.add(event.targetId, event.amount, "repair");
      } else if (event.type === "shieldAbsorb") {
        if (!this.isMine(event.sourceId, event.targetId)) continue;
        // `hullAvoided`, NOT `amount`: the shield layer floats the damage the
        // bubble AVOIDED, which is the number a pilot can weigh against the
        // white/red one beside it. `amount` is the shield's own charge ledger and
        // runs up to 2x higher for the same hit (see the sim's shieldAbsorb doc).
        this.add(event.targetId, event.hullAvoided, "shield", event.crit);
      }
    }
  }

  update(cur: Snapshot, prev: Snapshot, alpha: number, dtMs: number): void {
    this.ships = cur.ships;
    const viewer = findShip(cur, this.playerId);
    this.viewerKnown = viewer !== null;
    if (viewer) {
      this.viewerX = viewer.pos.x;
      this.viewerY = viewer.pos.y;
      this.viewerZ = viewer.pos.z;
    }
    this.clockMs += dtMs;
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.active) continue;
      slot.ageMs += dtMs;
      if (slot.ageMs >= lifetimeOf(slot)) {
        this.hide(slot);
        continue;
      }
      let x: number;
      let y: number;
      // Own-ship damage is drawn at the player edge, not in the world, so it is
      // by definition at zero range and never fades.
      let distanceOpacity = 1;
      if (slot.targetId === this.playerId) {
        x = width * SELF_X_FRACTION;
        y = height * SELF_Y_FRACTION;
      } else {
        const ship = findShip(cur, slot.targetId);
        if (ship) {
          const before = findShip(prev, slot.targetId) ?? ship;
          slot.seen = true;
          slot.x = before.pos.x + (ship.pos.x - before.pos.x) * alpha;
          slot.y = before.pos.y + (ship.pos.y - before.pos.y) * alpha;
          slot.z = before.pos.z + (ship.pos.z - before.pos.z) * alpha;
        }
        if (!slot.seen || !this.binding) {
          this.hide(slot);
          continue;
        }
        // A label whose ship has drifted out of range is retired outright rather
        // than drawn at zero alpha — that returns the slot to the pool.
        distanceOpacity = damageDistanceOpacity(this.distanceToViewer(slot.x, slot.y, slot.z));
        if (distanceOpacity <= 0) {
          this.hide(slot);
          continue;
        }
        if (!this.binding.project(slot.x, slot.y, slot.z, this.projected) || this.projected.behind) {
          this.hide(slot);
          continue;
        }
        x = this.projected.x;
        y = this.projected.y;
      }
      const progress = riseOf(slot);
      const pop = slot.crit && !this.still ? Math.round(critPop(slot.ageMs) * 100) / 100 : 1;
      const px = Math.round(x + slot.lateralPx * (0.55 + 0.45 * progress));
      const py = Math.round(y - slot.liftPx - progress * RISE_PX);
      const opacity = Math.round((1 - progress * progress) * distanceOpacity * 100) / 100;
      if (px !== slot.lastX || py !== slot.lastY || pop !== slot.lastPop) {
        slot.lastX = px;
        slot.lastY = py;
        slot.lastPop = pop;
        slot.el.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%)${pop === 1 ? "" : ` scale(${pop})`}`;
      }
      if (opacity !== slot.lastOpacity) {
        slot.lastOpacity = opacity;
        slot.el.style.opacity = String(opacity);
      }
    }
  }

  dispose(): void {
    this.container.remove();
  }

  private add(targetId: EntityId, amount: number, layer: DamageLayer, crit = false): void {
    if (!(amount > 0)) return;
    // Cheapest possible cull: a hit landing beyond the fade window never claims
    // a slot, so a firefight on the far side of the map costs no DOM at all.
    if (this.isOutOfRange(targetId)) return;
    const relation: DamageRelation = this.isFriendly(targetId) ? "friendly" : "hostile";
    // Each critical strike is its own event; only ordinary hits are added up.
    const merged = crit ? null : this.findMerge(targetId, layer, relation);
    if (merged) {
      const slot = merged;
      slot.amount += amount;
      slot.el.textContent = labelTextFor(layer, slot.amount);
      slot.el.style.setProperty("--hud-damage-scale", String(damageTextScale(slot.amount)));
      return;
    }
    const slot = this.claimSlot();
    slot.active = true;
    slot.targetId = targetId;
    slot.layer = layer;
    slot.relation = relation;
    slot.crit = crit;
    slot.amount = amount;
    slot.ageMs = 0;
    slot.bornAtMs = this.clockMs;
    slot.lateralPx = this.nextLateralOffset(crit);
    slot.liftPx = crit ? CRIT_START_PX : START_PX;
    if (crit) this.pushUp(slot);
    this.place(slot);
    slot.lastX = Number.NaN;
    slot.lastY = Number.NaN;
    slot.lastOpacity = Number.NaN;
    slot.el.className = `hud-damage-number ${layer} ${relation}${crit ? " crit" : ""}`;
    slot.el.textContent = labelTextFor(layer, amount);
    slot.el.style.setProperty("--hud-damage-scale", String(damageTextScale(amount)));
    slot.el.hidden = false;
  }

  /** Make room for a new critical strike: the ones above it move up, newest first. */
  private pushUp(slot: LabelSlot): void {
    let floor = slot.liftPx + CRIT_ROW_PX;
    const above = this.slots
      .filter((s) => s !== slot && s.active && s.crit && s.targetId === slot.targetId && s.lateralPx > 0 === slot.lateralPx > 0)
      .sort((one, other) => other.bornAtMs - one.bornAtMs);
    for (const other of above) {
      const rise = riseOf(other) * RISE_PX;
      other.liftPx = Math.max(other.liftPx, floor - rise);
      floor = other.liftPx + rise + CRIT_ROW_PX;
    }
  }

  /** Start from where the ship was last seen, in case it is gone by the next frame. */
  private place(slot: LabelSlot): void {
    const ship = this.ships?.find((s) => s.id === slot.targetId);
    slot.seen = ship !== undefined;
    if (!ship) return;
    slot.x = ship.pos.x;
    slot.y = ship.pos.y;
    slot.z = ship.pos.z;
  }

  /**
   * Distance from the viewer to a world point, or `NaN` while the viewer has no
   * known position (dead, or before the first {@link update}). `NaN` propagates
   * through {@link damageDistanceOpacity} as "fully visible".
   */
  private distanceToViewer(x: number, y: number, z: number): number {
    if (!this.viewerKnown) return Number.NaN;
    const dx = x - this.viewerX;
    const dy = y - this.viewerY;
    const dz = z - this.viewerZ;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  /**
   * True when the hit landed far enough away that no label could be seen. Uses
   * the latest snapshot the HUD already handed us; an unknown target or an
   * unplaced viewer is never culled — a missing position must not silence a hit
   * that is in fact right in front of the player.
   */
  private isOutOfRange(targetId: EntityId): boolean {
    if (targetId === this.playerId) return false;
    const ships = this.ships;
    if (!ships || !this.viewerKnown) return false;
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i]!;
      if (ship.id !== targetId) continue;
      return this.distanceToViewer(ship.pos.x, ship.pos.y, ship.pos.z) >= DAMAGE_HIDDEN_DISTANCE;
    }
    return false;
  }

  /**
   * True when the ship that took the hit is the player or one of their team.
   * Unknown ids (a corpse already gone from the snapshot) read hostile: a
   * stray white number is a smaller lie than a stray red alarm.
   */
  private isFriendly(targetId: EntityId): boolean {
    if (targetId === this.playerId) return true;
    const ships = this.ships;
    if (!ships) return false;
    let myTeam: number | undefined;
    let theirTeam: number | undefined;
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i]!;
      if (ship.id === this.playerId) myTeam = ship.team;
      if (ship.id === targetId) theirTeam = ship.team;
    }
    return myTeam !== undefined && myTeam === theirTeam;
  }

  private findMerge(targetId: EntityId, layer: DamageLayer, relation: DamageRelation): LabelSlot | null {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (
        slot.active && !slot.crit && slot.targetId === targetId && slot.layer === layer && slot.relation === relation &&
        this.clockMs - slot.bornAtMs <= MERGE_WINDOW_MS
      ) return slot;
    }
    return null;
  }

  private claimSlot(): LabelSlot {
    let oldest = this.slots[0]!;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (!slot.active) return slot;
      if (slot.ageMs > oldest.ageMs) oldest = slot;
    }
    return oldest;
  }

  private hide(slot: LabelSlot): void {
    if (!slot.active) return;
    slot.active = false;
    slot.el.hidden = true;
  }

  /** To one side, then to the other: numbers close in time never land on top of each other. */
  private nextLateralOffset(crit: boolean): number {
    this.randomState = (this.randomState * 1664525 + 1013904223) >>> 0;
    const side = crit ? (this.critSide = -this.critSide) : (this.side = -this.side);
    return side * (crit ? CRIT_FAN_PX : FAN_PX) * (0.65 + 0.35 * ((this.randomState >>> 16) / 65535));
  }
}
