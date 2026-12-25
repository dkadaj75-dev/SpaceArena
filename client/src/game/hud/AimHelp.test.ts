import { beforeEach, describe, expect, it } from "vitest";
import { flightStep, toShipAxes } from "@space-arena/shared";
import { AimHelp } from "./AimHelp.js";
import { clamp } from "./flightInput.js";

const CONE = Math.PI / 4;
const FRAME_MS = 1000 / 60;

/** Level at the origin, heading along +X: a positive turn swings the nose toward +Z. */
const ship = { pos: { x: 0, y: 0, z: 0 }, heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };
/** A target this far off the nose, toward +Z and up. */
const targetAt = (turnOff: number, pitchOff = 0, range = 60): { pos: { x: number; y: number; z: number } } => ({
  pos: { x: range * Math.cos(turnOff) * Math.cos(pitchOff), y: range * Math.sin(pitchOff), z: range * Math.sin(turnOff) * Math.cos(pitchOff) },
});

describe("AimHelp", () => {
  let help: AimHelp;
  beforeEach(() => void (help = new AimHelp()));

  function pushed(turn: number, pitchStick: number, target?: ReturnType<typeof targetAt>, ms = FRAME_MS): { turn: number; pitchStick: number } {
    let push = { turn, pitchStick };
    for (let t = 0; t < ms; t += FRAME_MS) {
      push = { turn, pitchStick };
      help.steer(push, ship, target, CONE, FRAME_MS);
    }
    return push;
  }

  it("leaves the pilot alone with nothing to aim at", () => {
    expect(pushed(0.8, -0.3)).toEqual({ turn: 0.8, pitchStick: -0.3 });
    expect(pushed(0.8, -0.3, targetAt(CONE + 0.05))).toEqual({ turn: 0.8, pitchStick: -0.3 });
  });

  it("flies nobody who is not steering", () => {
    expect(pushed(0, 0, targetAt(0.3))).toEqual({ turn: 0, pitchStick: 0 });
  });

  it("calms a push near the target and leans toward it", () => {
    const aside = pushed(0.5, 0, targetAt(0, 0.15));
    expect(aside.turn).toBeLessThan(0.15);
    expect(aside.pitchStick).toBeGreaterThan(0.1);
    // The same push from the other side of the target is turned round.
    expect(pushed(0.5, 0, targetAt(-0.2)).turn).toBeLessThan(0);
  });

  it("still turns hard toward a target that is far to the side", () => {
    expect(pushed(1, 0, targetAt(CONE * 0.95)).turn).toBeGreaterThan(0.85);
  });

  it("lets go of a pilot who pushes away, or keeps pushing elsewhere", () => {
    expect(pushed(-1, 0, targetAt(0.2))).toEqual({ turn: -1, pitchStick: 0 });
    // Straight up, with the target to the side: held at first, then free…
    expect(pushed(0, 1, targetAt(0.2)).pitchStick).toBeLessThan(0.5);
    expect(pushed(0, 1, targetAt(0.2), 400)).toEqual({ turn: 0, pitchStick: 1 });
    // …for as long as the push lasts, whatever comes across the nose.
    expect(pushed(1, 0, targetAt(0.2))).toEqual({ turn: 1, pitchStick: 0 });
    pushed(0.2, 0, targetAt(0.2));
    expect(pushed(0, 0.6, targetAt(0.2)).pitchStick).toBeLessThan(0.3);
  });

  it("does not pull her into a ship right in front of her", () => {
    expect(pushed(0.5, 0, targetAt(0, 0.15, 9))).toEqual({ turn: 0.5, pitchStick: 0 });
  });

  /**
   * The point of it all: a beginner sees where things were 0.28 s ago and pushes all
   * the way at 17°. Returns the share of 20 s in which the target is within 20°.
   */
  function beginner(helped: boolean, turnRate: number): number {
    const me = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };
    const params = { nominalSpeed: 27, accel: 18, turnRate, pitchRateMult: 0.8, maxPitchRad: null };
    const target = { pos: { x: 0, y: 0, z: 0 } };
    const axes = { across: 0, above: 0, ahead: 0 };
    const seen: { turn: number; pitchStick: number }[] = [];
    let onTarget = 0;
    const ticks = 20 * 60;
    for (let i = 0; i < ticks; i++) {
      // It weaves along beside her, 45 units out.
      const a = i / 90;
      Object.assign(target.pos, { x: me.pos.x + 45 * Math.cos(a), y: me.pos.y + 14 * Math.sin(a * 1.7), z: me.pos.z + 45 * Math.sin(a) });
      const to = { x: target.pos.x - me.pos.x, y: target.pos.y - me.pos.y, z: target.pos.z - me.pos.z };
      toShipAxes(me, to, axes);
      const side = Math.hypot(axes.across, axes.above) || 1;
      const off = Math.atan2(side, axes.ahead);
      if (off < 0.35) onTarget++;
      const hard = clamp(off / 0.3, 0, 1);
      seen.push({ turn: (axes.across / side) * hard, pitchStick: (axes.above / side) * hard });
      const push = { ...seen[Math.max(0, i - 17)]! };
      if (helped) help.steer(push, me, target, CONE, FRAME_MS);
      flightStep(me, { throttle: 1, ...push, level: true, boostMult: 1 }, params, 1 / 60);
    }
    return onTarget / ticks;
  }

  it.each([3, 4])("keeps a beginner on a target they would swing past, turning at %d rad/s", (turnRate) => {
    expect(beginner(false, turnRate)).toBeLessThan(0.35);
    expect(beginner(true, turnRate)).toBeGreaterThan(0.8);
  });
});
