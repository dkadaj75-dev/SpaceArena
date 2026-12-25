import type { ThrottleLayout } from "./flightHudLayout.js";
import { clamp } from "./flightInput.js";

/** SLOWER, nothing, or FASTER. */
export type SpeedWay = -1 | 0 | 1;

/** Arithmetic on shares is never exact: this close to a step is on it. */
const ON_STEP = 1e-6;

/**
 * The speed the pilot has set: 0 is stopped, 1 is all she has without the afterburner.
 *
 * It stays where they put it, through turns and boosts alike. Only a new life sets it back.
 */
export class Throttle {
  private setting: number;
  /** Counted from the first frame that saw it held. */
  private heldMs: number | null = null;

  constructor(private rules: ThrottleLayout) {
    this.setting = rules.start;
  }

  get value(): number {
    return this.setting;
  }

  /** What the player reads, and what SLOWER and FASTER go grey by. */
  get percent(): number {
    return Math.round(this.setting * 100);
  }

  setRules(rules: ThrottleLayout): void {
    this.rules = rules;
  }

  /** Where every life starts. */
  reset(): void {
    this.set(this.rules.start);
    this.heldMs = null;
  }

  set(value: number): void {
    this.setting = clamp(value, 0, 1);
  }

  /** The mouse wheel, in notches. */
  wheel(notches: number): void {
    this.set(this.setting + notches * this.rules.wheelStep);
  }

  /** SLOWER or FASTER went down. However slow the thumb, that is one step until it counts as held. */
  press(way: SpeedWay): void {
    this.heldMs = null;
    this.step(way);
  }

  /** Every frame, with what is held down: the steps keep coming until it is let go. */
  hold(way: SpeedWay, dtMs: number): void {
    if (way === 0) {
      this.heldMs = null;
      return;
    }
    // The first of those frames went by before the press. A slow one would make a hold of a tap.
    this.heldMs = this.heldMs === null ? 0 : this.heldMs + dtMs;
    if (this.heldMs < this.rules.holdMs) return;
    this.heldMs -= this.rules.repeatMs;
    this.step(way);
  }

  /** On to the next whole step, wherever the wheel or the slider left it. */
  private step(way: SpeedWay): void {
    const { step } = this.rules;
    const at = this.setting / step;
    if (way > 0) this.set((Math.floor(at + ON_STEP) + 1) * step);
    if (way < 0) this.set((Math.ceil(at - ON_STEP) - 1) * step);
  }
}
