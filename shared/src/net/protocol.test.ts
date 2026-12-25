import { describe, expect, it } from "vitest";
import { orderSchema } from "./protocol.js";

describe("orderSchema", () => {
  const flight = { kind: "flight", throttle: 1, turn: 0, boost: false, fire: false };
  const accepts = (aim: unknown): boolean => orderSchema.safeParse({ ...flight, aim }).success;

  it("takes a flight order with an aim, or without", () => {
    expect(orderSchema.safeParse(flight).success).toBe(true);
    expect(accepts({ x: 0.6, y: 0, z: -0.8 })).toBe(true);
  });

  it("takes an aim that rounding made a hair longer than one", () => {
    expect(accepts({ x: 0, y: 0, z: 1.0000000363242323 })).toBe(true);
  });

  it("refuses an aim that is not a direction", () => {
    for (const aim of [{ x: 2, y: 0, z: 0 }, { x: Number.NaN, y: 0, z: 0 }, { x: 0, y: 1 }, "ahead"]) {
      expect(accepts(aim)).toBe(false);
    }
  });
});
