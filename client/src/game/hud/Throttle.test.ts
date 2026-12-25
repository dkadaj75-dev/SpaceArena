import { describe, expect, it } from "vitest";
import { Throttle } from "./Throttle.js";

const RULES = { start: 0.75, step: 0.25, holdMs: 500, repeatMs: 250, wheelStep: 0.05 };

describe("the speed the pilot sets", () => {
  it("starts at three quarters, and a new life goes back there", () => {
    const throttle = new Throttle(RULES);
    expect(throttle.value).toBe(0.75);
    throttle.press(-1);
    throttle.press(-1);
    expect(throttle.value).toBe(0.25);
    throttle.reset();
    expect(throttle.value).toBe(0.75);
  });

  it("goes a step per press, and stops at both ends", () => {
    const throttle = new Throttle(RULES);
    const press = (way: -1 | 1): number => {
      throttle.press(way);
      return throttle.percent;
    };
    expect([press(1), press(1)]).toEqual([100, 100]);
    expect([press(-1), press(-1), press(-1), press(-1), press(-1)]).toEqual([75, 50, 25, 0, 0]);
    expect(press(1)).toBe(25);
  });

  it("goes to the next whole step from wherever the slider left it", () => {
    const throttle = new Throttle(RULES);
    throttle.set(0.6);
    throttle.press(1);
    expect(throttle.percent).toBe(75);
    throttle.set(0.6);
    throttle.press(-1);
    expect(throttle.percent).toBe(50);
  });

  it("reaches the ends even when they are no whole number of steps away", () => {
    const throttle = new Throttle({ ...RULES, start: 0.9, step: 0.3 });
    throttle.press(1);
    expect(throttle.percent).toBe(100);
    throttle.press(-1);
    expect(throttle.percent).toBe(90);
  });

  it("takes a slow press for one step, and keeps going once it is held", () => {
    const throttle = new Throttle(RULES);
    const hold = (ms: number): number => {
      for (let t = 0; t < ms; t += 10) throttle.hold(-1, 10);
      return throttle.percent;
    };
    throttle.set(1);
    throttle.press(-1);
    throttle.hold(-1, 16);
    expect(hold(490)).toBe(75);
    expect(hold(10)).toBe(50);
    expect(hold(240)).toBe(50);
    expect(hold(10)).toBe(25);
    expect(hold(250)).toBe(0);
  });

  it("does not take a tap for a hold because the frame it fell in was slow", () => {
    const throttle = new Throttle(RULES);
    throttle.press(-1);
    throttle.hold(-1, 2000);
    throttle.hold(0, 2000);
    expect(throttle.percent).toBe(50);
  });

  it("forgets how long it was held once it is let go", () => {
    const throttle = new Throttle(RULES);
    for (let i = 0; i < 2; i++) {
      throttle.hold(-1, 16);
      throttle.hold(-1, 400);
      throttle.hold(0, 16);
    }
    expect(throttle.percent).toBe(75);
  });

  it("follows the wheel in small steps, however finely it turns", () => {
    const throttle = new Throttle(RULES);
    throttle.wheel(1);
    expect(throttle.percent).toBe(80);
    for (let i = 0; i < 20; i++) throttle.wheel(-0.1);
    expect(throttle.percent).toBe(70);
    for (let i = 0; i < 40; i++) throttle.wheel(1);
    expect(throttle.value).toBe(1);
  });
});
