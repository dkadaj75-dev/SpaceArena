import { describe, expect, it } from "vitest";
import { WORMHOLE_OPEN_SEC, WORMHOLE_SHUT_SEC, wormholePose, type WormholePose } from "./Wormhole.js";

const pose = (state: Parameters<typeof wormholePose>[0], sec: number): WormholePose =>
  wormholePose(state, sec, { size: 0, chaos: 0, pull: 0, gloom: 0 });

describe("wormhole poses", () => {
  it("begins as nothing and only ever stirs small", () => {
    expect(pose("stir", 0)).toMatchObject({ size: 0, pull: 0, gloom: 0 });
    for (let sec = 0; sec < 30; sec += 0.1) expect(pose("stir", sec).size).toBeLessThan(0.25);
  });

  it("tears open from the size it stirred at, and settles at full size", () => {
    expect(pose("open", 0).size).toBeCloseTo(0.16, 2);
    expect(pose("open", WORMHOLE_OPEN_SEC * 3).size).toBeCloseTo(1, 1);
    expect(pose("open", 60).chaos).toBeLessThan(0.3);
    expect(pose("open", 60).chaos).toBeGreaterThan(0);
  });

  it("is forced wider for something big, and shuts from there", () => {
    expect(pose("swell", 0).size).toBeCloseTo(1, 2);
    const wide = pose("swell", 60);
    expect(wide.size).toBeGreaterThan(1.5);
    expect(wide).toMatchObject({ gloom: 1, pull: 1 });
    expect(wormholePose("shut", 0, pose("shut", 0), wide.size).size).toBeCloseTo(wide.size, 5);
    expect(wormholePose("shut", WORMHOLE_SHUT_SEC, pose("shut", 0), wide.size).size).toBe(0);
  });

  it("shuts from where it was open, and leaves nothing behind", () => {
    const open = pose("open", 60);
    const start = pose("shut", 0);
    expect(start.chaos).toBeCloseTo(open.chaos, 5);
    expect(start.pull).toBeCloseTo(open.pull, 5);
    expect(start.gloom).toBeCloseTo(open.gloom, 5);
    expect(pose("shut", WORMHOLE_SHUT_SEC).size).toBe(0);
    expect(pose("shut", 20)).toMatchObject({ size: 0, pull: 0, gloom: 0 });
  });
});
