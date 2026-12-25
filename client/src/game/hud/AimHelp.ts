import { toShipAxes, type ShipSnapshot, type UpVec } from "@space-arena/shared";
import { clamp } from "./flightInput.js";

/** The share of the lock cone, from its middle, in which the help is at its strongest. */
const STRONG_INSIDE = 0.6;
/** How much of the pilot's own push is taken out there. */
const GRIP = 0.85;
/** The pull toward the target: this share of a full turn for each radian she is off, up to the most. */
const PULL = 1.3;
const MOST_PULL = 0.6;
/** Under this push the help fades: a thumb at rest flies straight on. */
const LIGHT_PUSH = 0.3;
/** Pushing this hard anywhere but at the target, for this long, means the pilot wants to go there. */
const HARD_PUSH = 0.75;
const BREAK_FREE_MS = 300;
/** Free again until the push has eased off to this. */
const EASED_PUSH = 0.5;
/** Nearer to the middle than this (radians) the target is under the cross, and no push is "at" it. */
const ON_TARGET = 0.1;
/** Cosine between the push and the way to the target from which it counts as going there. */
const TOWARD = 0.3;
/** At this range she is not pulled at all, or she would ram what she is chasing; at twice this, fully. */
const TOO_CLOSE = 10;

const axes = { across: 0, above: 0, ahead: 0 };
const way: UpVec = { x: 0, y: 0, z: 0 };

/**
 * A hand for whoever steers by pushing: a thumb on the stick, or the arrow keys.
 *
 * She turns up to 180° in the time a pilot needs to see it and let go, so a beginner
 * swings past every target and never holds a lock. Near the target she therefore takes
 * the edge off the push and leans toward it. A mouse needs none of this: it says where
 * to point, not how fast to turn.
 *
 * It is no autopilot. It works only while the pilot is pushing, only toward the ship
 * the sensors are already working on, and it lets go of whoever pushes away.
 * docs/FLIGHT.md has what it was measured to do, for beginners and for good pilots.
 */
export class AimHelp {
  private elsewhereMs = 0;
  private free = false;

  /** Bend `push` toward `target`, which is the ship's current one. `coneRad` is half her lock cone. */
  steer(
    push: { turn: number; pitchStick: number },
    ship: Pick<ShipSnapshot, "pos" | "heading" | "pitch" | "up">,
    target: Pick<ShipSnapshot, "pos"> | undefined,
    coneRad: number,
    dtMs: number,
  ): void {
    const hard = Math.hypot(push.turn, push.pitchStick);
    if (!target || hard === 0) {
      this.elsewhereMs = 0;
      this.free = false;
      return;
    }
    way.x = target.pos.x - ship.pos.x;
    way.y = target.pos.y - ship.pos.y;
    way.z = target.pos.z - ship.pos.z;
    toShipAxes(ship, way, axes);
    const side = Math.hypot(axes.across, axes.above);
    const off = Math.atan2(side, axes.ahead);
    const toTurn = side > 0 ? axes.across / side : 0;
    const toPitch = side > 0 ? axes.above / side : 0;
    const toward = (push.turn * toTurn + push.pitchStick * toPitch) / hard;

    const elsewhere = hard > HARD_PUSH && (toward < TOWARD || off < ON_TARGET);
    this.elsewhereMs = elsewhere ? this.elsewhereMs + dtMs : 0;
    if (this.elsewhereMs > BREAK_FREE_MS) this.free = true;
    else if (hard < EASED_PUSH) this.free = false;
    if (this.free || (hard > HARD_PUSH && toward < -TOWARD)) return;

    const near = clamp((coneRad - off) / (coneRad * (1 - STRONG_INSIDE)), 0, 1);
    const clear = clamp(Math.hypot(side, axes.ahead) / TOO_CLOSE - 1, 0, 1);
    const help = near * clear * Math.min(1, hard / LIGHT_PUSH);
    const pull = Math.min(MOST_PULL, off * PULL) * help;
    const own = 1 - GRIP * help;
    push.turn = clamp(push.turn * own + toTurn * pull, -1, 1);
    push.pitchStick = clamp(push.pitchStick * own + toPitch * pull, -1, 1);
  }
}
