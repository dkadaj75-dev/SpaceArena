import { describe, expect, it } from "vitest";
import { versionLabel } from "./version.js";

describe("versionLabel", () => {
  const at = new Date("2026-12-26T17:40:59.999Z");

  it("names the release and the minute it was built", () => {
    expect(versionLabel("0.3.0", "123", at)).toBe("v0.3.123 · 2026-12-26 17:40 UTC");
  });

  it("does without a release number on a developer's machine", () => {
    expect(versionLabel("0.3.0", undefined, at)).toBe("v0.3.0 · 2026-12-26 17:40 UTC");
  });
});
