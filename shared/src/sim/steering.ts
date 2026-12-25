import { clamp, len3 } from "./math.js";
import { advanceFrame, levelFrame, toShipAxes, type FrameAttitude, type ShipAxes } from "./frame.js";

/** Scratch frame — every ship runs this every tick, so no per-call allocation. */
const scratchFrame: FrameAttitude = { heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };

/** Minimal kinematic state advanced by {@link flightStep}. Mutated in place. */
export interface SteerState {
  pos: { x: number; y: number; z: number };
  vel: { x: number; y: number; z: number };
  heading: number;
  /** Nose elevation in radians; held state, positive climbs (BUBBLE.md §A). */
  pitch: number;
  /** Persisted ship-up axis — the roll degree of freedom heading/pitch cannot carry. */
  up: { x: number; y: number; z: number };
}

/** Engine knobs the integrator needs (resolved stats, never a raw ship config). */
export interface FlightParams {
  nominalSpeed: number;
  accel: number;
  turnRate: number;
  /** `tuning.pitchRateMult` — pitch rate as a fraction of `turnRate`. */
  pitchRateMult: number;
  /**
   * `tuning.maxPitchRad` — the OPTIONAL legacy clamp on |pitch|. `null` (the
   * shipped case) means pitch is free and wraps, so the ship can loop; a number
   * pins the nose short of vertical the way the pre-loop sim always did.
   */
  maxPitchRad: number | null;
}

/** One tick of pilot input: where to turn, how fast to go, plus the resolved speed multiplier. */
export interface FlightInput {
  /** 0..1 */
  throttle: number;
  /** -1..1 */
  turn: number;
  /** -1..1. Positive raises the nose. */
  pitchStick: number;
  /** World direction to turn the nose to. Given one, the two sticks are ignored. */
  aim?: { x: number; y: number; z: number } | undefined;
  /** Roll the ship back upright as it flies. */
  level?: boolean | undefined;
  /** 1 normally; `boost.speedMult` of the active boost module, times any slow. */
  boostMult: number;
}

/**
 * Seconds in which the nose closes most of what is left of the way to its aim.
 * Far off it turns as fast as the hull can; near, it eases in without overshooting.
 */
export const AIM_SETTLE_SEC = 0.1;

/** This tick's body rotations toward the aim (see {@link turnToward}). */
const toward = { yaw: 0, pitch: 0 };
const axes: ShipAxes = { across: 0, above: 0, ahead: 0 };

/** Fill {@link toward} with the rotations that bring the nose onto `aim`, within the hull's limits. */
function turnToward(s: SteerState, aim: { x: number; y: number; z: number }, maxYaw: number, maxPitch: number, dt: number): void {
  const { across, above, ahead } = toShipAxes(s, aim, axes);
  const off = Math.sqrt(across * across + above * above);
  if (off < 1e-9) {
    // Dead ahead, or exactly behind: any way round is as short, so turn on the spot.
    toward.yaw = ahead < 0 ? maxYaw : 0;
    toward.pitch = 0;
    return;
  }
  const step = Math.atan2(off, ahead) * Math.min(1, dt / AIM_SETTLE_SEC);
  toward.yaw = clamp((step * across) / off, -maxYaw, maxYaw);
  toward.pitch = clamp((step * above) / off, -maxPitch, maxPitch);
}

/**
 * One fixed step of continuous flight (FLIGHT.md §1, extended to 3D by
 * BUBBLE.md §A): turn-rate-limited attitude, accel-limited approach to
 * `throttle * nominalSpeed * boostMult`, velocity always along the nose
 * `(cos p cos h, sin p, cos p sin h)`. No arrival, no avoidance.
 *
 * Both attitude axes wrap unless a pack authors the legacy `maxPitchRad` clamp, so
 * a held pitch stick flies a full loop. Yaw is BODY-FRAME ({@link advanceFrame}):
 * it rotates the nose about the ship's persisted up, not world Y, which is what
 * makes steering read the same way at every attitude.
 *
 * The sim (`NavigationSystem`) and the client's online prediction both run THIS,
 * so they cannot drift apart.
 */
export function flightStep(s: SteerState, input: FlightInput, p: FlightParams, dt: number): void {
  const { aim } = input;
  let yaw = clamp(input.turn, -1, 1) * p.turnRate * dt;
  let pitch = clamp(input.pitchStick, -1, 1) * p.turnRate * p.pitchRateMult * dt;
  const maxPitch = p.turnRate * p.pitchRateMult * dt;
  if (aim && (aim.x !== 0 || aim.y !== 0 || aim.z !== 0)) {
    turnToward(s, aim, p.turnRate * dt, maxPitch, dt);
    ({ yaw, pitch } = toward);
  }
  advanceFrame(s.heading, s.pitch, s.up, yaw, pitch, p.maxPitchRad, scratchFrame);
  // Pulling hard up or down is a loop, and a loop goes over the top on its back.
  if (input.level && Math.abs(pitch) < maxPitch) levelFrame(scratchFrame, (1 - Math.abs(pitch) / maxPitch) * dt);
  s.heading = scratchFrame.heading;
  s.pitch = scratchFrame.pitch;
  s.up.x = scratchFrame.up.x;
  s.up.y = scratchFrame.up.y;
  s.up.z = scratchFrame.up.z;

  const desiredSpeed = clamp(input.throttle, 0, 1) * p.nominalSpeed * input.boostMult;
  const curSpeed = len3(s.vel.x, s.vel.y, s.vel.z);
  const accelStep = p.accel * dt;
  const newSpeed =
    curSpeed < desiredSpeed ? Math.min(desiredSpeed, curSpeed + accelStep) : Math.max(desiredSpeed, curSpeed - accelStep);

  const cosPitch = Math.cos(s.pitch);
  s.vel.x = cosPitch * Math.cos(s.heading) * newSpeed;
  s.vel.y = Math.sin(s.pitch) * newSpeed;
  s.vel.z = cosPitch * Math.sin(s.heading) * newSpeed;
  s.pos.x += s.vel.x * dt;
  s.pos.y += s.vel.y * dt;
  s.pos.z += s.vel.z * dt;
}
