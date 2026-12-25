import { describe, expect, it } from "vitest";
import type { ThemeConfig } from "@space-arena/shared";
import { hudCssVars, orientationOf, resolveHudLayout } from "./hudLayout.js";

/** The shipped theme's shape, inlined so the test pins behaviour, not content. */
function theme(overrides: Partial<ThemeConfig["hud"]> = {}): ThemeConfig {
  return {
    id: "theme.default",
    type: "theme",
    version: 1,
    colors: {},
    hud: {
      scale: 1,
      safeAreaInsetPx: 12,
      minimapSizePx: 128,
      vitalArcs: { radiusPx: 118, gapPx: 48, arcDeg: 100, offsetYPx: 8 },
      landscape: {
        scale: 0.85,
        safeAreaInsetPx: 10,
        minimapSizePx: 104,
      },
      ...overrides,
    },
  } as ThemeConfig;
}

const PORTRAIT = { width: 375, height: 812 };
const LANDSCAPE = { width: 812, height: 375 };

describe("orientationOf", () => {
  it("treats a square viewport as portrait (only wider-than-tall is landscape)", () => {
    expect(orientationOf({ width: 500, height: 500 })).toBe("portrait");
    expect(orientationOf(PORTRAIT)).toBe("portrait");
    expect(orientationOf(LANDSCAPE)).toBe("landscape");
  });
});

describe("resolveHudLayout — portrait/landscape blocks", () => {
  it("uses the base block in portrait and layers the landscape block in landscape", () => {
    const p = resolveHudLayout(theme(), PORTRAIT);
    expect(p.orientation).toBe("portrait");
    expect(p.scale).toBe(1);
    expect(p.minimapSizePx).toBe(128);

    const l = resolveHudLayout(theme(), LANDSCAPE);
    expect(l.orientation).toBe("landscape");
    expect(l.scale).toBe(0.85);
    // Overridden fields, then scaled by the landscape scale factor.
    expect(l.minimapSizePx).toBeCloseTo(104 * 0.85, 6);
    // Not overridden in the landscape block → inherited from the base block.
    expect(l.vitalArcs.radiusPx).toBeCloseTo(118 * 0.85, 6);
    expect(l.vitalArcs.arcDeg).toBe(100);
  });

  it("scales control sizes by hud.scale but never the safe-area inset", () => {
    const layout = resolveHudLayout(theme({ scale: 2 }), PORTRAIT);
    expect(layout.minimapSizePx).toBe(256);
    expect(layout.safeAreaInsetPx).toBe(12);
    expect(hudCssVars(layout)["--hud-scale"]).toBe("2");
  });

  it("tolerates but ignores legacy lower-left gauge knobs", () => {
    // `gaugeWidthPx` / `gauges` were dropped from themeSchema once it was clear
    // nothing read them, so they are cast in here as the stray keys an
    // un-migrated theme file would still carry. The layout must ignore them
    // rather than trip over them.
    const legacy = { gaugeWidthPx: 999, gauges: { anchor: "top-right", offsetXPx: 99, offsetYPx: 88 } };
    const layout = resolveHudLayout(theme(legacy as Partial<ThemeConfig["hud"]>), PORTRAIT);
    expect("gauges" in layout).toBe(false);
    expect(Object.keys(hudCssVars(layout)).some((key) => key.includes("gauge"))).toBe(false);
  });

  it("resolves the 3D radar and centre vital arcs with orientation scaling", () => {
    const configured = theme({
      radar: { sizePx: 140, rangeUnits: 125, elevationDeg: 32, altitudeStemMaxPx: 24 },
      vitalArcs: { enabled: true, radiusPx: 150, strokePx: 5, arcDeg: 120, gapPx: 40, opacity: 0.6 },
      landscape: {
        scale: 0.5,
        radar: { sizePx: 100 },
        vitalArcs: { radiusPx: 130 },
      },
    });
    const portrait = resolveHudLayout(configured, PORTRAIT);
    expect(portrait.radar.sizePx).toBe(140);
    expect(portrait.radar.rangeUnits).toBe(125);
    expect(portrait.vitalArcs.enabled).toBe(true);
    expect(portrait.vitalArcs.radiusPx).toBe(150);
    expect(portrait.vitalArcs.gapPx).toBe(40);

    const landscape = resolveHudLayout(configured, LANDSCAPE);
    expect(landscape.radar.sizePx).toBe(50);
    expect(landscape.radar.rangeUnits).toBe(125);
    expect(landscape.vitalArcs.radiusPx).toBe(65);
    expect(landscape.vitalArcs.opacity).toBe(0.6);
    // The gap is geometry: it scales with the orientation, and a landscape block
    // that only re-authors the radius inherits the base gap rather than losing it.
    expect(landscape.vitalArcs.gapPx).toBe(20);
    // The SWEEP is an angle, so it survives scaling untouched in both.
    expect(portrait.vitalArcs.arcDeg).toBe(120);
    expect(landscape.vitalArcs.arcDeg).toBe(120);
    expect(hudCssVars(landscape)["--hud-radar-size"]).toBe("50px");
  });

  it("says where the hull arc ends, which is where the speed stands", () => {
    const vars = hudCssVars(resolveHudLayout(theme(), PORTRAIT));
    // Half of a 100° sweep below the horizontal, half the gap further out.
    expect(parseFloat(vars["--hud-vital-end-x"]!)).toBeCloseTo(24 + 118 * Math.cos((50 * Math.PI) / 180), 6);
    expect(parseFloat(vars["--hud-vital-end-y"]!)).toBeCloseTo(8 + 118 * Math.sin((50 * Math.PI) / 180), 6);
  });

  it("survives a missing theme entirely", () => {
    const layout = resolveHudLayout(undefined, PORTRAIT);
    expect(layout.scale).toBe(1);
    expect(layout.vitalArcs.enabled).toBe(false);
  });
});
