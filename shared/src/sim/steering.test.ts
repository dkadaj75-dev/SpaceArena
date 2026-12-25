import { beforeAll, describe, expect, it } from "vitest";
import type { ConfigService } from "../core/ConfigService.js";
import type { ModuleConfig } from "../schemas/index.js";
import type { TuningConfig } from "../schemas/index.js";
import { spawnShipFromConfig } from "./spawn.js";
import { flightStep, type FlightParams, type SteerState } from "./steering.js";
import { navigationSystem } from "./systems/NavigationSystem.js";
import { INTERCEPTOR_FITTING,
  INTERCEPTOR_FITTING_BOOST, loadTestConfigs, makeWorld } from "./testutil.js";
import { pitchTuningOf } from "./tuningDefaults.js";
import type { World } from "./World.js";

const DT = 1 / 30;

let configs: ConfigService;
beforeAll(async () => {
  configs = await loadTestConfigs();
});

/**
 * Pilot input changes, as (tick, throttle, turn, pitchStick) — replayed into both
 * integrators. The pitch column drives the nose through both clamps and back
 * through level, so the schedule exercises the 3D path rather than a flat one
 * with a spare axis (BUBBLE.md §A).
 */
const INPUT_SCHEDULE: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 1, 0, 0],
  [12, 1, 1, 0.6],
  [37, 0.35, -0.6, 1],
  [80, 0, 0.2, -0.4],
  [140, 0.8, -1, -1],
  [200, 0.5, 0, 0.25],
];

/** FlightParams the client predictor would build for this ship (resolved stats + tuning). */
function paramsFor(world: World, id: number): FlightParams {
  const engine = world.shipCores.get(id)!.engine;
  return {
    nominalSpeed: engine.nominalSpeed,
    accel: engine.accel,
    turnRate: engine.turnRate,
    ...pitchTuningOf(world.tuning),
  };
}

/** Same start state as the sim ship, as the client seeds it from a snapshot. */
function mirrorOf(world: World, id: number): SteerState {
  const tf = world.transforms.get(id)!;
  const vel = world.velocities.get(id)!;
  return { pos: { ...tf.pos }, vel: { ...vel }, heading: tf.heading, pitch: tf.pitch, up: { ...tf.up } };
}

describe("flightStep ⇄ NavigationSystem parity (FLIGHT.md §1, BUBBLE.md §A)", () => {
  it("is bit-identical for inputs that differ only in the fire flag", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 2, y: 3, z: 4 }, 0.5);
    const params = paramsFor(world, id);
    const released = { throttle: 0.8, turn: -0.3, pitchStick: 0.4, boostMult: 1, fire: false };
    const held = { ...released, fire: true };
    const a = mirrorOf(world, id);
    const b = mirrorOf(world, id);

    for (let tick = 0; tick < 120; tick++) {
      flightStep(a, released, params, DT);
      flightStep(b, held, params, DT);
    }

    expect(a).toEqual(b);
  });

  it("produces an identical trajectory for varied stick/throttle/pitch input over many ticks", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: -7, y: 4, z: 3 }, 0.9);
    const tf = world.transforms.get(id)!;
    const vel = world.velocities.get(id)!;

    // Client-side mirror: same start state, resolved stats, no boost module.
    const pred = mirrorOf(world, id);
    const params = paramsFor(world, id);

    let throttle = 0;
    let turn = 0;
    let pitchStick = 0;
    for (let tick = 0; tick < 260; tick++) {
      const change = INPUT_SCHEDULE.find(([at]) => at === tick);
      if (change) {
        throttle = change[1];
        turn = change[2];
        pitchStick = change[3];
        world.queueOrder(id, { kind: "flight", throttle, turn, pitchStick, boost: false, fire: true });
      }

      navigationSystem(world, DT);
      flightStep(pred, { throttle, turn, pitchStick, boostMult: 1 }, params, DT);

      // Bit-for-bit: the two run the same operations in the same order, which is
      // what lets client prediction ride on top of the server's motion.
      expect(pred.pos.x).toBe(tf.pos.x);
      expect(pred.pos.y).toBe(tf.pos.y);
      expect(pred.pos.z).toBe(tf.pos.z);
      expect(pred.vel.x).toBe(vel.x);
      expect(pred.vel.y).toBe(vel.y);
      expect(pred.vel.z).toBe(vel.z);
      expect(pred.heading).toBe(tf.heading);
      expect(pred.pitch).toBe(tf.pitch);
    }

    // Sanity: the trajectory actually went somewhere, turned around AND changed
    // altitude — a mirror that agreed only on a flat path would prove nothing.
    // The planar figure is smaller than it was under the old pitch clamp for a
    // good reason: the schedule's sustained pitch input now carries the nose over
    // the top instead of pinning it at ~80°, so the ship spends part of the run
    // flying back over its own ground track.
    expect(Math.hypot(tf.pos.x + 7, tf.pos.z - 3)).toBeGreaterThan(12);
    expect(Math.abs(tf.pos.y - 4)).toBeGreaterThan(5);
  });

  it("stays bit-identical through TWO full loops, wrap included", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 0, y: 0, z: 0 }, 0.3);
    const tf = world.transforms.get(id)!;
    const vel = world.velocities.get(id)!;
    const pred = mirrorOf(world, id);
    const params = paramsFor(world, id);
    // The shipped pack authors no clamp, so this is the regime players fly in.
    expect(params.maxPitchRad).toBeNull();

    // Stick held hard up with the throttle open: the nose climbs, goes inverted
    // over the top, and comes back — the manoeuvre the owner asked for.
    const input = { throttle: 1, turn: 0, pitchStick: 1, boostMult: 1 };
    world.queueOrder(id, { kind: "flight", ...input, boost: false, fire: false });

    // Two full revolutions of the pitch axis at turnRate * pitchRateMult.
    const pitchRate = world.shipCores.get(id)!.engine.turnRate * pitchTuningOf(world.tuning).pitchRateMult;
    const ticks = Math.ceil((2 * (2 * Math.PI)) / (pitchRate * DT));
    let wraps = 0;
    let maxAbsPitch = 0;
    let prevPitch = tf.pitch;

    for (let tick = 0; tick < ticks; tick++) {
      navigationSystem(world, DT);
      flightStep(pred, input, params, DT);

      expect(pred.pos.x).toBe(tf.pos.x);
      expect(pred.pos.y).toBe(tf.pos.y);
      expect(pred.pos.z).toBe(tf.pos.z);
      expect(pred.vel.x).toBe(vel.x);
      expect(pred.vel.y).toBe(vel.y);
      expect(pred.vel.z).toBe(vel.z);
      expect(pred.heading).toBe(tf.heading);
      expect(pred.pitch).toBe(tf.pitch);

      // Pitch stays a legal wrapped angle for every one of these ticks — the
      // codec's domain, so nothing on the wire can clip mid-loop.
      expect(tf.pitch).toBeGreaterThan(-Math.PI);
      expect(tf.pitch).toBeLessThanOrEqual(Math.PI);
      if (tf.pitch < prevPitch) wraps++; // the only decrease is the +PI -> -PI wrap
      maxAbsPitch = Math.max(maxAbsPitch, Math.abs(tf.pitch));
      prevPitch = tf.pitch;
    }

    // Two loops means the wrap boundary was crossed exactly twice, and the nose
    // genuinely went past vertical rather than stalling near it.
    expect(wraps).toBe(2);
    expect(maxAbsPitch).toBeGreaterThan(Math.PI / 2);
    // Heading is untouched by a loop: turning is yaw about world Y, always.
    expect(tf.heading).toBeCloseTo(0.3, 12);
    // And the ship really did fly a closed-ish figure rather than escaping: two
    // loops at a constant speed return it near its own start.
    expect(Math.hypot(tf.pos.x, tf.pos.y, tf.pos.z)).toBeLessThan(
      world.shipCores.get(id)!.engine.nominalSpeed * ticks * DT * 0.5,
    );
  });

  it("mirrors the sim's input clamping (out-of-range stick/throttle/pitch)", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 0, z: 0 }, 0);
    const tf = world.transforms.get(id)!;
    const pred = mirrorOf(world, id);
    const params = paramsFor(world, id);

    world.queueOrder(id, { kind: "flight", throttle: 4, turn: -3, pitchStick: 5, boost: false, fire: true });
    let maxAbsPitch = 0;
    let zeroCrossings = 0;
    let prevSign = 0;
    for (let tick = 0; tick < 600; tick++) {
      navigationSystem(world, DT);
      flightStep(pred, { throttle: 4, turn: -3, pitchStick: 5, boostMult: 1 }, params, DT);
      expect(pred.pos.x).toBe(tf.pos.x);
      expect(pred.pos.y).toBe(tf.pos.y);
      expect(pred.pos.z).toBe(tf.pos.z);
      expect(pred.heading).toBe(tf.heading);
      expect(pred.pitch).toBe(tf.pitch);
      expect(pred.up.x).toBe(tf.up.x);
      expect(pred.up.y).toBe(tf.up.y);
      expect(pred.up.z).toBe(tf.up.z);
      maxAbsPitch = Math.max(maxAbsPitch, Math.abs(tf.pitch));
      const sign = Math.sign(tf.pitch);
      if (sign !== 0 && prevSign !== 0 && sign !== prevSign) zeroCrossings++;
      if (sign !== 0) prevSign = sign;
    }
    // Long enough that both integrators advanced the attitude identically.
    expect(pred.pitch).toBe(tf.pitch);
    expect(pred.heading).toBe(tf.heading);
    // Full pitch AND full yaw held together is CONING under the authoritative
    // frame (flight-frame handoff): constant body rates trace a fixed tilted
    // circle, the way a real hull flies them. The nose climbs well past level,
    // oscillates back down, and never forms the old near-vertical trap where
    // yaw and pitch fought each other while heading spun ~6.5 rev/s.
    expect(maxAbsPitch).toBeGreaterThan(0.5);
    expect(maxAbsPitch).toBeLessThan(Math.PI / 2);
    expect(zeroCrossings).toBeGreaterThan(2);
  });

  it("mirrors the LEGACY pitch clamp when a pack authors one", () => {
    // The clamp is authored here on purpose: shipped tuning omits `maxPitchRad`
    // and flies free (BUBBLE.md §A), so this is the content-pack regime, and the
    // point of the case is that the two integrators pin identically.
    const world = makeWorld(configs, { tuningOverride: { maxPitchRad: 1.4 } });
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 0, z: 0 }, 0);
    const tf = world.transforms.get(id)!;
    const pred = mirrorOf(world, id);
    const params = paramsFor(world, id);
    expect(params.maxPitchRad).toBe(1.4);

    world.queueOrder(id, { kind: "flight", throttle: 1, turn: 0, pitchStick: 1, boost: false, fire: false });
    for (let tick = 0; tick < 120; tick++) {
      navigationSystem(world, DT);
      flightStep(pred, { throttle: 1, turn: 0, pitchStick: 1, boostMult: 1 }, params, DT);
      expect(pred.pitch).toBe(tf.pitch);
      expect(pred.pos.y).toBe(tf.pos.y);
    }
    expect(tf.pitch).toBe(1.4);
  });

  it("scales desired speed by boostMult exactly like the sim's boost path", () => {
    const world = makeWorld(configs);
    // Boost lives on the ENGINE internal since 2026-07-31: fit the sporting
    // drive (slot 2, the engine bay) rather than a boost hardpoint.
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING_BOOST, 0, { x: 0, z: 0 }, 0);
    const boost = world.modules.get(id)!.modules[2]!;
    boost.state = "active"; // always-on drive with a full energy bottle
    const boostMult = configs.get<ModuleConfig>("module", "module.engine-earth-eng2")!.boost!.speedMult;

    const tf = world.transforms.get(id)!;
    const vel = world.velocities.get(id)!;
    const engine = world.shipCores.get(id)!.engine;
    const pred = mirrorOf(world, id);
    const params = paramsFor(world, id);

    world.queueOrder(id, { kind: "flight", throttle: 1, turn: 0.25, pitchStick: -0.5, boost: true, fire: true });
    for (let tick = 0; tick < 120; tick++) {
      navigationSystem(world, DT);
      flightStep(pred, { throttle: 1, turn: 0.25, pitchStick: -0.5, boostMult }, params, DT);
      expect(pred.pos.x).toBe(tf.pos.x);
      expect(pred.pos.y).toBe(tf.pos.y);
      expect(pred.pos.z).toBe(tf.pos.z);
      expect(pred.heading).toBe(tf.heading);
      expect(pred.pitch).toBe(tf.pitch);
    }
    // Boost scales the 3D speed, not the planar shadow of it — and the velocity
    // is the ATTITUDE's, whatever the nose has wound round to by now (this run is
    // long enough for the free pitch axis to carry it past vertical).
    expect(Math.hypot(vel.x, vel.y, vel.z)).toBeCloseTo(engine.nominalSpeed * boostMult, 6);
    expect(vel.y).toBeCloseTo(Math.sin(tf.pitch) * engine.nominalSpeed * boostMult, 6);
    expect(Math.abs(vel.y)).toBeGreaterThan(0);
  });

  it("uses the tuning pack's pitch knobs, defaulted identically on both sides", () => {
    const world = makeWorld(configs);
    const tuning = configs.getAll<TuningConfig>("tuning")[0]!;
    // The shipped pack authors `pitchRateMult` and deliberately does NOT author
    // `maxPitchRad`: absent IS the free-pitch behaviour, so nothing substitutes a
    // number for it and both mirrors resolve the same `null`.
    expect(tuning.maxPitchRad).toBeUndefined();
    expect(pitchTuningOf(tuning)).toEqual({
      pitchRateMult: tuning.pitchRateMult,
      maxPitchRad: null,
    });
    expect(pitchTuningOf({ ...tuning, pitchRateMult: undefined })).toEqual({
      pitchRateMult: 0.8,
      maxPitchRad: null,
    });
    // Authored, it is the legacy clamp — floored above zero and held short of
    // vertical however the pack spells it.
    expect(pitchTuningOf({ ...tuning, maxPitchRad: 1.4 }).maxPitchRad).toBe(1.4);
    expect(pitchTuningOf({ ...tuning, maxPitchRad: Math.PI }).maxPitchRad!).toBeLessThan(Math.PI / 2);
    expect(pitchTuningOf({ ...tuning, maxPitchRad: 0 }).maxPitchRad!).toBeGreaterThan(0);
    expect(world.tuning.maxPitchRad).toBeUndefined();
  });
});

describe("flying toward an aim", () => {
  const FAST: FlightParams = { nominalSpeed: 27, accel: 18, turnRate: 3, pitchRateMult: 0.8, maxPitchRad: null };
  const SLOW: FlightParams = { ...FAST, turnRate: 2 };
  const TICK = 1 / 60;

  const start = (heading = 0, pitch = 0): SteerState => ({
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    heading,
    pitch,
    up: { x: -Math.cos(heading) * Math.sin(pitch), y: Math.cos(pitch), z: -Math.sin(heading) * Math.sin(pitch) },
  });
  const direction = (heading: number, pitch: number) => ({
    x: Math.cos(pitch) * Math.cos(heading),
    y: Math.sin(pitch),
    z: Math.cos(pitch) * Math.sin(heading),
  });
  /** Radians between the nose and `aim`. */
  const off = (s: SteerState, aim: { x: number; y: number; z: number }): number => {
    const n = direction(s.heading, s.pitch);
    return Math.acos(Math.min(1, n.x * aim.x + n.y * aim.y + n.z * aim.z));
  };
  const fly = (s: SteerState, aim: { x: number; y: number; z: number }, seconds: number, p = FAST, level = false): void => {
    for (let t = 0; t < seconds; t += TICK) flightStep(s, { throttle: 1, turn: 0, pitchStick: 0, aim, level, boostMult: 1 }, p, TICK);
  };

  it.each([
    ["to the side", 1.2, 0],
    ["up", 0, 1],
    ["down and across", -0.9, -0.7],
    ["almost behind", 3, 0.2],
  ])("turns the nose onto an aim %s and holds it there", (_name, heading, pitch) => {
    const aim = direction(heading, pitch);
    const s = start();
    fly(s, aim, 3);
    expect(off(s, aim)).toBeLessThan(0.005);
    fly(s, aim, 1);
    expect(off(s, aim)).toBeLessThan(0.005);
  });

  it("closes in without ever swinging past", () => {
    const aim = direction(1, 0);
    const s = start();
    let left = off(s, aim);
    for (let i = 0; i < 120; i++) {
      fly(s, aim, TICK / 2);
      expect(off(s, aim)).toBeLessThanOrEqual(left + 1e-6);
      expect(s.heading).toBeLessThanOrEqual(1 + 1e-9);
      left = off(s, aim);
    }
  });

  it("turns no faster than the hull can", () => {
    for (const p of [FAST, SLOW]) {
      const s = start();
      fly(s, direction(2.5, 0), 0.5 - TICK / 2, p);
      expect(s.heading).toBeCloseTo(p.turnRate * 0.5, 5);
      const climbing = start();
      fly(climbing, direction(0, 1.4), 0.25 - TICK / 2, p);
      expect(climbing.pitch).toBeCloseTo(p.turnRate * p.pitchRateMult * 0.25, 5);
    }
  });

  it("comes about for an aim exactly behind it", () => {
    const s = start();
    fly(s, { x: -1, y: 0, z: 0 }, 3);
    expect(off(s, { x: -1, y: 0, z: 0 })).toBeLessThan(0.01);
  });

  it("flies by the sticks when the aim points nowhere", () => {
    const a = start();
    const b = start();
    flightStep(a, { throttle: 1, turn: 1, pitchStick: 0.5, aim: { x: 0, y: 0, z: 0 }, boostMult: 1 }, FAST, TICK);
    flightStep(b, { throttle: 1, turn: 1, pitchStick: 0.5, boostMult: 1 }, FAST, TICK);
    expect(a).toEqual(b);
  });

  it("is what the sim does with a flight order that carries one", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 2, y: 3, z: 4 }, 0.5);
    const pred = mirrorOf(world, id);
    const aim = direction(-1.1, 0.6);
    world.queueOrder(id, { kind: "flight", throttle: 1, turn: 0, pitchStick: 0, aim, level: true, boost: false, fire: false });
    for (let i = 0; i < 90; i++) {
      navigationSystem(world, DT);
      flightStep(pred, { throttle: 1, turn: 0, pitchStick: 0, aim, level: true, boostMult: 1 }, paramsFor(world, id), DT);
    }
    const tf = world.transforms.get(id)!;
    expect({ ...pred, vel: { ...pred.vel } }).toEqual({ pos: tf.pos, vel: world.velocities.get(id), heading: tf.heading, pitch: tf.pitch, up: tf.up });
    expect(off(pred, aim)).toBeLessThan(0.01);
  });

  it("drops an order whose aim is not a direction", () => {
    const world = makeWorld(configs);
    const id = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 0, { x: 0, y: 0, z: 0 }, 0);
    world.queueOrder(id, { kind: "flight", throttle: 1, turn: 0, aim: { x: Number.NaN, y: 0, z: 1 }, boost: false, fire: false });
    navigationSystem(world, DT);
    expect(world.flightStates.get(id)).toBeUndefined();
    expect(Number.isFinite(world.transforms.get(id)!.heading)).toBe(true);
  });
});

describe("staying level", () => {
  const P: FlightParams = { nominalSpeed: 27, accel: 18, turnRate: 3, pitchRateMult: 0.8, maxPitchRad: null };
  const TICK = 1 / 60;
  const run = (s: SteerState, turn: number, pitchStick: number, seconds: number, level: boolean): void => {
    for (let t = 0; t < seconds; t += TICK) flightStep(s, { throttle: 1, turn, pitchStick, level, boostMult: 1 }, P, TICK);
  };
  /** How upright the ship is: 1 level, 0 on its side, -1 on its back. */
  const upright = (s: SteerState): number => s.up.y / Math.max(1e-6, Math.abs(Math.cos(s.pitch)));
  const start = (pitch: number): SteerState => ({
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    heading: 0,
    pitch,
    up: { x: -Math.sin(pitch), y: Math.cos(pitch), z: 0 },
  });

  it("keeps the horizon through a climbing circle that would otherwise tip it over", () => {
    const circle = (level: boolean): number => {
      const s = start(0.5);
      let worst = 1;
      // Once round the compass in four seconds, nose held 0.5 rad above the horizon.
      for (let t = 0; t < 4; t += TICK) {
        const heading = (t / 4) * 2 * Math.PI;
        const aim = { x: Math.cos(0.5) * Math.cos(heading), y: Math.sin(0.5), z: Math.cos(0.5) * Math.sin(heading) };
        flightStep(s, { throttle: 1, turn: 0, pitchStick: 0, aim, level, boostMult: 1 }, P, TICK);
        worst = Math.min(worst, upright(s));
      }
      return worst;
    };
    expect(circle(false)).toBeLessThan(-0.9);
    expect(circle(true)).toBeGreaterThan(0.9);
  });

  it("rights a ship that came out of a loop on its back, without moving its nose", () => {
    const s = start(0);
    run(s, 0, 1, Math.PI / (P.turnRate * P.pitchRateMult), true);
    expect(upright(s)).toBeLessThan(-0.95);
    const nose = { x: Math.cos(s.pitch) * Math.cos(s.heading), y: Math.sin(s.pitch), z: Math.cos(s.pitch) * Math.sin(s.heading) };
    run(s, 0, 0, 2.5, true);
    expect(upright(s)).toBeGreaterThan(0.99);
    expect(Math.cos(s.pitch) * Math.cos(s.heading)).toBeCloseTo(nose.x, 6);
    expect(Math.sin(s.pitch)).toBeCloseTo(nose.y, 6);
    expect(Math.cos(s.pitch) * Math.sin(s.heading)).toBeCloseTo(nose.z, 6);
  });

  it("leaves a full loop alone", () => {
    const free = start(0);
    const helped = start(0);
    run(free, 0, 1, 2, false);
    run(helped, 0, 1, 2, true);
    expect(helped).toEqual(free);
  });

  it("does not roll a ship pointing straight up", () => {
    const s = start(Math.PI / 2);
    const { up } = start(Math.PI / 2);
    run(s, 0, 0, 1, true);
    expect(s.up.x).toBeCloseTo(up.x, 6);
    expect(s.up.z).toBeCloseTo(up.z, 6);
  });

  it("keeps the ship's axes square however long it runs", () => {
    const s = start(0.2);
    for (let i = 0; i < 120; i++) run(s, Math.sin(i), Math.cos(i * 1.7), 0.5, true);
    const n = { x: Math.cos(s.pitch) * Math.cos(s.heading), y: Math.sin(s.pitch), z: Math.cos(s.pitch) * Math.sin(s.heading) };
    expect(Math.hypot(s.up.x, s.up.y, s.up.z)).toBeCloseTo(1, 6);
    expect(n.x * s.up.x + n.y * s.up.y + n.z * s.up.z).toBeCloseTo(0, 6);
  });
});
