import type { ShipSnapshot } from "@space-arena/shared";
import { describe, expect, it } from "vitest";
import {
  formatHudDistance,
  roundedHudMeters,
  snapshotSpeedMps,
  SpeedReadout,
} from "./SpeedReadout.js";

/** A ship carrying an authoritative velocity — what the readout actually reads. */
function ship(vx: number, vy = 0, vz = 0): ShipSnapshot {
  return {
    id: 1,
    team: 0,
    pos: { x: 0, y: 0, z: 0 },
    heading: 0,
    pitch: 0,
    up: { x: 0, y: 1, z: 0 },
    hull: 100,
    hullMax: 100,
    targetId: null,
    throttle: 0,
    velocity: { x: vx, y: vy, z: vz },
    lockProgress: 0,
    locked: false,
    modules: [],
  };
}

/** Same ship with the velocity field absent (a pre-velocity server). */
function velocitylessShip(): ShipSnapshot {
  const s = ship(0);
  delete s.velocity;
  return s;
}

describe("HUD measurement formatting", () => {
  it("rounds metres to the nearest non-negative integer", () => {
    expect(roundedHudMeters(141.49)).toBe(141);
    expect(formatHudDistance(141.5)).toBe("142m");
    expect(formatHudDistance(-4)).toBe("0m");
  });
});

describe("SpeedReadout", () => {
  it("reads true 3D metres per second off the snapshot's replicated velocity", () => {
    expect(snapshotSpeedMps(ship(3, 4, 12))).toBe(13);
    // A sample with no velocity at all (pre-velocity server) reads 0, not NaN.
    expect(snapshotSpeedMps(velocitylessShip())).toBe(0);
  });

  it("updates at 10 Hz and reuses its text node", () => {
    const root = document.createElement("div");
    const readout = new SpeedReadout(root);
    const value = root.querySelector<HTMLElement>(".hud-speed")!;
    readout.update(ship(10), 0);
    expect(value.textContent).toBe("10 m/s");
    readout.update(ship(40), 99); // inside the 10 Hz window: ignored
    expect(value.textContent).toBe("10 m/s");
    readout.update(ship(40), 100);
    expect(root.querySelector(".hud-speed")).toBe(value);
    expect(value.textContent).toBe("40 m/s");
    readout.dispose();
  });

  it("is immune to the prediction-correction wobble that the differenced measure had", () => {
    // The bug: online, the own ship is drawn by the PREDICTOR, whose position is
    // pulled toward the authoritative path by a correction term every frame.
    // Differentiating that position added the correction's own motion to the
    // measured speed, so the readout wandered whenever the pilot steered — even
    // at a dead-steady throttle. Velocity comes off the authoritative snapshot,
    // which the correction cannot touch: a steady 42 u/s reads 42 on every
    // single sample, whatever the rendered position is doing.
    const root = document.createElement("div");
    const readout = new SpeedReadout(root);
    const value = root.querySelector<HTMLElement>(".hud-speed")!;
    const written: string[] = [];
    for (let frame = 0; frame <= 60; frame++) {
      const nowMs = frame * 16.667;
      const s = ship(42);
      // A correction of up to ±0.4 units per frame riding on the rendered pose,
      // exactly as reconciliation produces. It must not reach the readout.
      s.pos.x = 42 * (nowMs / 1000) + Math.sin(frame) * 0.4;
      const before = value.textContent;
      readout.update(s, nowMs);
      if (value.textContent !== before && value.textContent) written.push(value.textContent);
    }
    expect(written).toEqual(["42 m/s"]);
    readout.dispose();
  });

  it("holds its reading through a starved buffer replaying the same snapshot", () => {
    const root = document.createElement("div");
    const readout = new SpeedReadout(root);
    const value = root.querySelector<HTMLElement>(".hud-speed")!;
    readout.update(ship(10), 0);
    expect(value.textContent).toBe("10 m/s");
    // Interpolation hold: the same snapshot served again.
    readout.update(ship(10), 100);
    readout.update(ship(10), 200);
    expect(value.textContent).toBe("10 m/s");
    readout.dispose();
  });

  it("scales by the theme's display-only metres-per-unit factor", () => {
    const root = document.createElement("div");
    const readout = new SpeedReadout(root);
    readout.applyLayout({ metersPerUnit: 2 });
    const value = root.querySelector<HTMLElement>(".hud-speed")!;
    readout.update(ship(0, 0, 30), 0);
    expect(value.textContent).toBe("60 m/s");
    readout.dispose();
  });
});
