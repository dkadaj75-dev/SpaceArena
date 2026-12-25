import { describe, expect, it } from "vitest";
import { classifySwipe } from "./hangarSwipe.js";

const from = { x: 400, y: 300, t: 1000 };
const drag = (dx: number, dy: number, ms: number): -1 | 0 | 1 =>
  classifySwipe(from, { x: from.x + dx, y: from.y + dy, t: from.t + ms });

describe("classifySwipe", () => {
  it("pulls the next ship in from the right and the previous one from the left", () => {
    expect(drag(-120, 10, 200)).toBe(1);
    expect(drag(120, -10, 200)).toBe(-1);
  });

  it("leaves the camera its own gestures: short, slow and slanted drags", () => {
    expect(drag(-40, 0, 100)).toBe(0);
    expect(drag(-300, 0, 1200)).toBe(0);
    expect(drag(-120, 90, 200)).toBe(0);
    expect(drag(0, 200, 200)).toBe(0);
  });

  it("ignores a clock that ran backwards", () => {
    expect(drag(-200, 0, -50)).toBe(0);
  });
});
