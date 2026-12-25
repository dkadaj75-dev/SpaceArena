import { describe, expect, it } from "vitest";
import { Cruise } from "./Cruise.js";

describe("Cruise", () => {
  const FRAME = 1000 / 60;
  /** Throttle at the end of turning this hard for `ms`. */
  const turn = (cruise: Cruise, share: number, ms: number): number => {
    let throttle = Number.NaN;
    for (let t = 0; t < ms; t += FRAME) throttle = cruise.throttle(share, FRAME);
    return throttle;
  };

  it("flies at full speed straight on, through gentle turns and through a flick of the nose", () => {
    const cruise = new Cruise();
    expect(turn(cruise, 0, 2000)).toBe(1);
    expect(turn(cruise, 0.7, 2000)).toBe(1);
    expect(turn(cruise, 1, 200)).toBe(1);
  });

  it("eases off through a long hard turn, and picks up again as it ends", () => {
    const cruise = new Cruise();
    expect(turn(cruise, 1, 400)).toBeLessThan(0.5);
    // Not back and forth while the pilot is still coming round.
    expect(turn(cruise, 0.7, 400)).toBeLessThan(0.5);
    expect(turn(cruise, 0.4, 20)).toBe(1);
    expect(turn(cruise, 1, 200)).toBe(1);
  });

  it("does not add up one flick after another", () => {
    const cruise = new Cruise();
    for (let i = 0; i < 10; i++) {
      expect(turn(cruise, 1, 200)).toBe(1);
      expect(turn(cruise, 0, 50)).toBe(1);
    }
  });
});
