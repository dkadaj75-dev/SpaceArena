import type { EntityId, SimEvent, Snapshot } from "@space-arena/shared";
import type { FlightHudBinding } from "./FlightControls.js";
import { findShip } from "../snapshotLookup.js";
import type { ProjectedPoint } from "./flightHudLayout.js";

const MAX_LABELS = 32;
const LIFETIME_MS = 1100;
/** A critical strike stays longer: it hangs over the ship for a while before it drifts off. */
const CRIT_LIFETIME_MS = 1900;
const CRIT_HANG_MS = 800;
/** It swells to this many times the size it settles at, then drops back to it (World of Warcraft's timing). */
const CRIT_SWELL = 2;
const CRIT_SWELL_MS = 50;
const CRIT_SHRINK_MS = 200;
/** The last part of a number's life, over which it fades. */
const FADE = 0.4;
/**
 * Hits this close together, counted from the first of them, share one number: a volley
 * reads as one, and a fast cannon stays readable. Longer, and a held trigger would roll
 * everything it lands into a single number that only ever grows.
 */
const MERGE_WINDOW_MS = 130;
/**
 * All lengths below are in heights of an ordinary number, which follows the screen: a phone
 * held close reads small ones, a monitor across a desk does not.
 */
const EM_OF_SCREEN = 0.03;
const EM_MIN_PX = 19;
const EM_MAX_PX = 27;
/** An ordinary number is thrown up and to one side, and drops back as it fades. */
const FAN = 4.2;
const ARC = 3.2;
/** Where on its way it is at the top. */
const ARC_TOP = 0.55;
/** Critical strikes stay close over the ship, and rise once they have been read. */
const CRIT_FAN = 1.5;
const CRIT_RISE = 2.2;
/** Room one needs: a new one pushes those on its side of the ship up by as much. */
const CRIT_ROW = 1.75;
/** Where a number starts above the middle of the ship. */
const START = 1.3;
const CRIT_START = 2.6;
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
 * The board of World of Warcraft: damage I deal is white from a weapon that throws metal and
 * yellow from one that throws energy (its "spells"); damage my own side takes is red.
 * A critical strike keeps the colour and is told by its size.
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
  /** Lasers and warheads, as against cannons. */
  spell: boolean;
  crit: boolean;
  amount: number;
  ageMs: number;
  bornAtMs: number;
  /** To the side and up from the ship, in number heights. */
  lateral: number;
  lift: number;
  /** Where the ship was when last seen: the number of the shot that destroyed it still has a place. */
  seen: boolean;
  x: number;
  y: number;
  z: number;
  lastX: number;
  lastY: number;
  lastOpacity: number;
  lastScale: number;
}

const lifetimeOf = (slot: LabelSlot): number => (slot.crit ? CRIT_LIFETIME_MS : LIFETIME_MS);

/** How far a critical strike has risen since it let go of the ship, 0..1. */
const riseOf = (slot: LabelSlot): number => Math.max(0, slot.ageMs - CRIT_HANG_MS) / (CRIT_LIFETIME_MS - CRIT_HANG_MS);

/** How high an ordinary number has been thrown, `progress` 0..1 of the way through its life. */
export function arcHeight(progress: number): number {
  const off = (progress - ARC_TOP) / ARC_TOP;
  return ARC * (1 - off * off);
}

/** How much bigger than its settled size a critical strike's number is, `ageMs` after it lands. */
export function critPop(ageMs: number): number {
  if (ageMs < CRIT_SWELL_MS) return 1 + (CRIT_SWELL - 1) * (ageMs / CRIT_SWELL_MS);
  return 1 + (CRIT_SWELL - 1) * Math.max(0, 1 - (ageMs - CRIT_SWELL_MS) / CRIT_SHRINK_MS);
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
 * Fixed DOM pool for RPG-style floating combat values: every hit throws its own number
 * up and to one side, and a CRITICAL STRIKE stamps one nearly twice as big over the ship,
 * which hangs there and never mixes with the others. Events may allocate no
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
  /** Height of an ordinary number (px). */
  private em = 0;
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
    // Before the first hit needs it, or that one is drawn in another face.
    void document.fonts?.load('700 17px "Philosopher"');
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
        spell: false,
        crit: false,
        amount: 0,
        ageMs: 0,
        bornAtMs: -Infinity,
        lateral: 0,
        lift: 0,
        seen: false,
        x: 0,
        y: 0,
        z: 0,
        lastX: Number.NaN,
        lastY: Number.NaN,
        lastOpacity: Number.NaN,
        lastScale: 1,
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
        this.add(event.targetId, event.amount, "hull", event.damageType !== "kinetic", event.crit);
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
        this.add(event.targetId, event.hullAvoided, "shield", event.damageType !== "kinetic", event.crit);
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
    const em = Math.min(EM_MAX_PX, Math.max(EM_MIN_PX, Math.min(width, height) * EM_OF_SCREEN));
    if (em !== this.em) {
      this.em = em;
      this.container.style.fontSize = `${em}px`;
    }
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
      const progress = slot.ageMs / lifetimeOf(slot);
      const drift = slot.crit ? 1 : progress;
      const up = slot.lift + (slot.crit ? riseOf(slot) * CRIT_RISE : arcHeight(progress));
      const scale = slot.crit && !this.still ? Math.round(critPop(slot.ageMs) * 100) / 100 : 1;
      const px = Math.round(x + slot.lateral * drift * em);
      const py = Math.round(y - up * em);
      const opacity = Math.round(Math.min(1, (1 - progress) / FADE) * distanceOpacity * 100) / 100;
      if (px !== slot.lastX || py !== slot.lastY || scale !== slot.lastScale) {
        slot.lastX = px;
        slot.lastY = py;
        slot.lastScale = scale;
        slot.el.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%)${scale === 1 ? "" : ` scale(${scale})`}`;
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

  private add(targetId: EntityId, amount: number, layer: DamageLayer, spell = false, crit = false): void {
    if (!(amount > 0)) return;
    // Cheapest possible cull: a hit landing beyond the fade window never claims
    // a slot, so a firefight on the far side of the map costs no DOM at all.
    if (this.isOutOfRange(targetId)) return;
    const relation: DamageRelation = this.isFriendly(targetId) ? "friendly" : "hostile";
    // Each critical strike is its own event; only ordinary hits are added up.
    const merged = crit ? null : this.findMerge(targetId, layer, relation, spell);
    if (merged) {
      merged.amount += amount;
      merged.el.textContent = labelTextFor(layer, merged.amount);
      return;
    }
    const slot = this.claimSlot();
    slot.active = true;
    slot.targetId = targetId;
    slot.layer = layer;
    slot.relation = relation;
    slot.spell = spell;
    slot.crit = crit;
    slot.amount = amount;
    slot.ageMs = 0;
    slot.bornAtMs = this.clockMs;
    slot.lateral = this.nextLateral(crit);
    slot.lift = crit ? CRIT_START : START;
    if (crit) this.pushUp(slot);
    this.place(slot);
    slot.lastX = Number.NaN;
    slot.lastY = Number.NaN;
    slot.lastOpacity = Number.NaN;
    slot.el.className = `hud-damage-number ${layer} ${relation}${spell ? " spell" : ""}${crit ? " crit" : ""}`;
    slot.el.textContent = labelTextFor(layer, amount);
    slot.el.hidden = false;
  }

  /** Make room for a new critical strike: the ones above it move up, newest first. */
  private pushUp(slot: LabelSlot): void {
    let floor = slot.lift + CRIT_ROW;
    const above = this.slots
      .filter((s) => s !== slot && s.active && s.crit && s.targetId === slot.targetId && s.lateral > 0 === slot.lateral > 0)
      .sort((one, other) => other.bornAtMs - one.bornAtMs);
    for (const other of above) {
      const rise = riseOf(other) * CRIT_RISE;
      other.lift = Math.max(other.lift, floor - rise);
      floor = other.lift + rise + CRIT_ROW;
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

  private findMerge(targetId: EntityId, layer: DamageLayer, relation: DamageRelation, spell: boolean): LabelSlot | null {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (
        slot.active && !slot.crit && slot.targetId === targetId && slot.layer === layer && slot.relation === relation &&
        slot.spell === spell && this.clockMs - slot.bornAtMs <= MERGE_WINDOW_MS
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
  private nextLateral(crit: boolean): number {
    this.randomState = (this.randomState * 1664525 + 1013904223) >>> 0;
    const side = crit ? (this.critSide = -this.critSide) : (this.side = -this.side);
    return side * (crit ? CRIT_FAN : FAN) * (0.6 + 0.4 * ((this.randomState >>> 16) / 65535));
  }
}
