import type { Order } from "@space-arena/shared";
import type { Direction, FlightInputState } from "./flightInput.js";

/** Thresholds/timings driving {@link FlightOrderSender} (resolved theme values). */
export interface FlightOrderPolicy {
  throttleEpsilon: number;
  turnEpsilon: number;
  /** |ΔpitchStick| threshold; resolved from `turnEpsilon` when content omits it. */
  pitchEpsilon: number;
  /** How far the aim must move (rad) to be worth an order. */
  aimEpsilon: number;
  heartbeatMs: number;
  /** Hard floor between two sends — the server rate-limit guard. */
  minIntervalMs: number;
  /** Effective server order cap, including the server fallback when tuning omits it. */
  maxOrdersPerSec: number;
  /** Fraction of the server order budget reserved for flight orders. */
  budgetShare: number;
}

/** Fire edges stay below one sim tick of latency while still bounding click spam. */
const MAX_FIRE_MIN_INTERVAL_MS = 30;

export function fireMinIntervalMs(policy: FlightOrderPolicy): number {
  const budgetFloor = 1000 / (policy.maxOrdersPerSec * policy.budgetShare);
  return Math.min(policy.minIntervalMs, budgetFloor, MAX_FIRE_MIN_INTERVAL_MS);
}

/**
 * FLIGHT.md §4 order sender. The sim's `FlightState` is LEVEL-triggered: the last
 * flight order keeps being integrated until another replaces it, so the client's
 * job is to send one order per *meaningful* input change and nothing else.
 *
 * A send happens when, and only when:
 *  - `|Δthrottle| > throttleEpsilon`, or
 *  - `|Δturn| > turnEpsilon`, or
 *  - `|ΔpitchStick| > pitchEpsilon` (BUBBLE.md §C — the third axis is treated
 *    exactly like turn: same −1..1 scale, same trailing-send guarantee), or
 *  - the aim moved more than `aimEpsilon`, appeared or went away, or
 *  - the boost or level flag flipped (no epsilon), or
 *  - a weapon trigger went down or up (no epsilon, and a small sub-tick floor
 *    derived from the server order budget), or
 *  - `heartbeatMs` elapsed while the input keeps drifting inside the epsilons —
 *    which is also the TRAILING send: a slow stick return that never crosses an
 *    epsilon still lands, so the ship can never be left flying a stale state.
 *
 * `minIntervalMs` is a hard floor on top of all of that (see
 * `orderMinIntervalMs` — derived from `tuning.maxOrdersPerSec`); a change
 * suppressed by the floor is remembered as pending and sent as soon as the floor
 * expires, so throttling delays an order but never drops one.
 *
 * The clock is injected (`nowMs` per call) rather than read from
 * `performance.now()` inside: the caller already has the frame time, and it makes
 * the debounce trivially testable.
 */
export class FlightOrderSender {
  /** Last state actually sent — the baseline every epsilon is measured against. */
  private readonly sent: FlightInputState = {
    throttle: 0,
    turn: 0,
    pitchStick: 0,
    aim: null,
    level: false,
    boost: false,
    triggers: 0,
  };
  /**
   * Weapon bits that have gone DOWN since the last transmitted order.
   *
   * A tap shorter than the send interval would otherwise vanish: the sender
   * defers the press, the release arrives, and the order that finally goes out
   * carries a mask of 0 — a shot the player made and the sim never saw. Holding
   * the rising edge here until it has actually been transmitted closes that,
   * whatever the frame rate or the debounce.
   */
  private pendingRise = 0;
  private lastSentMs = 0;
  /**
   * The sim is known NOT to hold {@link sent} any more, so "nothing changed" is
   * not a reason to stay quiet — see {@link resync}.
   */
  private stale = false;
  /** False until the first order lands, which is never delayed. */
  private started = false;
  private ordersSent = 0;
  private rateWindowStartMs = 0;
  private rateWindowCount = 0;

  constructor(
    private readonly send: (order: Order) => void,
    private policy: FlightOrderPolicy,
  ) {}

  /** Adopt re-resolved thresholds (theme hot-reload / rotation). */
  setPolicy(policy: FlightOrderPolicy): void {
    this.policy = policy;
  }

  /** Flight orders emitted so far (debug overlays / tests). */
  get sentCount(): number {
    return this.ordersSent;
  }

  /** The last state handed to the sim. */
  get lastSent(): Readonly<FlightInputState> {
    return this.sent;
  }

  /**
   * Restate the current input on the next {@link update}, changed or not.
   *
   * Everything here rests on `sent` being what the sim is integrating. Three
   * things break that without the pilot touching anything: a respawn (a new hull
   * starts with no FlightState), the end of a launch run (the sim flew the ship
   * itself and dropped our orders), and an order the server refused or never got.
   * A steady lever would otherwise never be re-sent, and the ship would ignore
   * the throttle on screen until the pilot happened to move something.
   *
   * The rate floors still apply: this makes the next order due, not immediate.
   */
  resync(): void {
    this.stale = true;
  }

  /**
   * Feed this frame's input state. Sends at most one order per call.
   * `nowMs` must be a monotonic clock in milliseconds.
   */
  update(input: FlightInputState, nowMs: number): void {
    this.pendingRise |= input.triggers & ~this.sent.triggers;
    const triggers = input.triggers | this.pendingRise;
    const dThrottle = Math.abs(input.throttle - this.sent.throttle);
    const dTurn = Math.abs(input.turn - this.sent.turn);
    const dPitch = Math.abs(input.pitchStick - this.sent.pitchStick);
    const dAim = aimChange(input.aim, this.sent.aim);
    const flipped = input.boost !== this.sent.boost || input.level !== this.sent.level;
    // A trigger edge has to reach the sim on a short floor, or the first shot of a
    // tap is lost.
    const fireEdge = triggers !== this.sent.triggers;
    // "Differs at all" is the pending flag: `sent` IS the baseline, so nothing is
    // dropped by the floor below — an order suppressed this frame still differs
    // next frame and goes out then.
    const differs = this.stale || dThrottle > 0 || dTurn > 0 || dPitch > 0 || dAim > 0 || flipped || fireEdge;
    const significant =
      this.stale ||
      dThrottle > this.policy.throttleEpsilon ||
      dTurn > this.policy.turnEpsilon ||
      dPitch > this.policy.pitchEpsilon ||
      dAim > this.policy.aimEpsilon ||
      flipped ||
      fireEdge;

    // The first order of a match is never delayed: until one arrives the sim has
    // no FlightState at all and the ship sits inert.
    if (this.started) {
      if (!differs) return;
      const sinceSend = nowMs - this.lastSentMs;
      // Trigger edges use a smaller, budget-derived floor. It stays below one
      // 30 Hz sim tick, so a shot is not lost, while a jitter-clicker cannot
      // stream press/release edges above the flight sender's budget share.
      const floor = fireEdge ? fireMinIntervalMs(this.policy) : this.policy.minIntervalMs;
      if (sinceSend < floor) return;
      // Sub-epsilon drift (and the trailing send after the stick settles) waits
      // for the heartbeat instead of streaming one order per frame.
      if (!significant && sinceSend < this.policy.heartbeatMs) return;
    }

    // Fire's latency floor is intentionally below a sim tick, so it cannot by
    // itself enforce the server's whole-order ceiling. This fixed window is the
    // final guard: a still-held change remains pending against `sent` and can
    // land when the next window opens.
    if (!this.started || nowMs - this.rateWindowStartMs >= 1000) {
      this.rateWindowStartMs = nowMs;
      this.rateWindowCount = 0;
    }
    if (this.rateWindowCount >= this.policy.maxOrdersPerSec) return;

    this.sent.throttle = input.throttle;
    this.sent.turn = input.turn;
    this.sent.pitchStick = input.pitchStick;
    // A copy: the caller moves its own aim about every frame.
    this.sent.aim = input.aim && { x: input.aim.x, y: input.aim.y, z: input.aim.z };
    this.sent.level = input.level;
    this.sent.boost = input.boost;
    this.sent.triggers = triggers;
    this.pendingRise = 0;
    this.stale = false;
    this.lastSentMs = nowMs;
    this.started = true;
    this.ordersSent += 1;
    this.rateWindowCount += 1;
    // `pitchStick` is always present, even centred: the axis is optional on the
    // wire (BUBBLE.md §B) so an old client can omit it, but a client that HAS a
    // pitch axis must state it — dropping the field at zero would make "stick
    // returned to centre" indistinguishable from "no pitch axis at all" only
    // because the value happened to be 0.
    this.send({
      kind: "flight",
      throttle: input.throttle,
      turn: input.turn,
      pitchStick: input.pitchStick,
      ...(this.sent.aim && { aim: this.sent.aim }),
      level: input.level,
      boost: input.boost,
      // "Everything at once" is for bots: a pilot's weapons are named in the mask.
      fire: false,
      triggers,
    });
  }
}

/** How far apart two aims are, in radians; an aim that came or went is as far as it gets. */
function aimChange(a: Direction | null, b: Direction | null): number {
  if (!a || !b) return a === b ? 0 : Infinity;
  // The chord: the same as the angle at this size, and exactly 0 for the same aim.
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
