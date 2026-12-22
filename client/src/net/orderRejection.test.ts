import { describe, expect, it } from "vitest";
import { orderRejectionText } from "./orderRejection.js";

describe("orderRejectionText", () => {
  it("stays quiet about ordinary races and about throttled flight input, which is restated", () => {
    expect(orderRejectionText("not-live", "moduleToggle")).toBeNull();
    expect(orderRejectionText("no-entity", "flight")).toBeNull();
    expect(orderRejectionText("rate-limited", "flight")).toBeNull();
  });

  it("speaks plainly about a command that really was lost, never in wire codes", () => {
    for (const reason of ["rate-limited", "bad-hardpoint", "malformed"] as const) {
      const text = orderRejectionText(reason, "moduleToggle");
      expect(text).toBeTruthy();
      expect(text).not.toContain(reason);
    }
  });
});
