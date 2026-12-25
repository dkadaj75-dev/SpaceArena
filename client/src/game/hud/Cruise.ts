/** Turning at this share of the hull's top rate is a hard turn, until it has eased off to the other. */
const HARD = 0.85;
const EASED = 0.6;
/** A flick of the nose costs no speed. Only after this long in a hard turn does she slow down… */
const AFTER_MS = 250;
/** …to this share of full speed. */
const SLOW = 0.3;

/**
 * The throttle, now that the pilot has none: full ahead, and less through a long hard turn.
 *
 * At full speed she needs the room of a whole circle to come about. Anything closer than
 * that she would fly round and round without ever pointing at it. The AI pilots have
 * always eased off to turn (`throttleTurn` in their profiles); this does it for people.
 */
export class Cruise {
  private hardMs = 0;
  private slow = false;

  /** This frame's throttle. `share` is how hard she is told to turn: 1 is all the hull can do. */
  throttle(share: number, dtMs: number): number {
    this.hardMs = share >= (this.slow ? EASED : HARD) ? this.hardMs + dtMs : 0;
    this.slow = this.hardMs > 0 && (this.slow || this.hardMs >= AFTER_MS);
    return this.slow ? SLOW : 1;
  }
}
