import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { ThemeConfig } from "@space-arena/shared";
import {
  arrowOpacity,
  flightCssVars,
  FLIGHT_HUD_DEFAULTS,
  FLIGHT_ORDER_BUDGET_SHARE,
  offScreenArrowPlacement,
  orderMinIntervalMs,
  resolveFlightHudLayout,
  reticleRadiusPx,
  type ArrowPlacement,
  type ButtonSpot,
  type CameraView,
  type EnemyArrowsLayout,
  type FlightHudLayout,
  type ProjectedPoint,
  type SpeedBox,
} from "./flightHudLayout.js";
import { resolveHudLayout, type Viewport } from "./hudLayout.js";

/** A theme with every control authored, inlined so the test pins behaviour, not content. */
function theme(overrides: Partial<NonNullable<ThemeConfig["hud"]>> = {}): ThemeConfig {
  return {
    id: "theme.default",
    type: "theme",
    version: 1,
    colors: {},
    hud: {
      scale: 1,
      flight: {
        stick: { radiusPx: 62, thumbRadiusPx: 28, xPx: 80, yPx: 90, deadzone: 0.12, expo: 1.35 },
        buttons: {
          fire: { xPx: 60, yPx: 62, sizePx: 90 },
          boost: { xPx: 150, yPx: 46, sizePx: 68 },
          modules: [{ xPx: 52, yPx: 152, sizePx: 64 }],
        },
        reticle: { maxRadiusFraction: 0.82, strokePx: 2, bracketSizePx: 54, ringStrokePx: 4 },
        orders: { throttleEpsilon: 0.02, turnEpsilon: 0.05, heartbeatMs: 250, minIntervalMs: 120 },
      },
      landscape: {
        scale: 0.5,
        flight: { stick: { radiusPx: 56 }, buttons: { boost: { xPx: 162, yPx: 48, sizePx: 68 } } },
      },
      ...overrides,
    },
  } as ThemeConfig;
}

const PORTRAIT = { width: 400, height: 800 };
const LANDSCAPE = { width: 800, height: 400 };

describe("resolveFlightHudLayout", () => {
  it("reads every knob from the theme's flight block", () => {
    const layout = resolveFlightHudLayout(theme(), PORTRAIT);
    expect(layout.orientation).toBe("portrait");
    expect(layout.stick).toEqual({ radiusPx: 62, thumbRadiusPx: 28, xPx: 80, yPx: 90, deadzone: 0.12, expo: 1.35 });
    expect(layout.buttons.fire).toEqual({ xPx: 60, yPx: 62, sizePx: 90 });
    expect(layout.buttons.modules).toEqual([{ xPx: 52, yPx: 152, sizePx: 64 }]);
    expect(layout.orders.heartbeatMs).toBe(250);
    // Nothing authored for the speed: it gets its built-in place and steps.
    expect(layout.buttons.speed).toEqual(FLIGHT_HUD_DEFAULTS.buttons.speed);
    expect(layout.throttle).toEqual(FLIGHT_HUD_DEFAULTS.throttle);
  });

  it("scales the speed box with the rest, but never what a press is worth", () => {
    const layout = resolveFlightHudLayout(
      theme({ flight: { buttons: { speed: { xPx: 100, yPx: 40, widthPx: 160, heightPx: 60 } }, throttle: { step: 0.2 } } }),
      LANDSCAPE,
    );
    expect(layout.buttons.speed).toEqual({ xPx: 50, yPx: 20, widthPx: 80, heightPx: 30 });
    expect(layout.throttle).toEqual({ ...FLIGHT_HUD_DEFAULTS.throttle, step: 0.2 });
  });

  it("reuses turnEpsilon for an omitted pitchEpsilon, so both stick axes match", () => {
    const layout = resolveFlightHudLayout(theme(), PORTRAIT);
    expect(layout.orders.turnEpsilon).toBe(0.05);
    expect(layout.orders.pitchEpsilon).toBe(0.05);

    const decoupled = theme({
      flight: { orders: { turnEpsilon: 0.2, pitchEpsilon: 0.01 } },
    });
    const resolved = resolveFlightHudLayout(decoupled, PORTRAIT);
    expect(resolved.orders.turnEpsilon).toBe(0.2);
    expect(resolved.orders.pitchEpsilon).toBe(0.01);
    // Still derived when only the turn side moves.
    const shifted = resolveFlightHudLayout(theme({ flight: { orders: { turnEpsilon: 0.2 } } }), PORTRAIT);
    expect(shifted.orders.pitchEpsilon).toBe(0.2);
  });

  it("resolves the enemy-arrow block, scaling geometry but not counts or distances", () => {
    const arrows = theme({
      flight: {
        enemyArrows: { insetXPx: 40, insetYPx: 50, sizePx: 20, safeMarginPx: 30, maxCount: 6, fadeFarUnits: 300 },
      },
      scale: 2,
    });
    const layout = resolveFlightHudLayout(arrows, PORTRAIT);
    expect(layout.enemyArrows.insetXPx).toBe(80);
    expect(layout.enemyArrows.sizePx).toBe(40);
    expect(layout.enemyArrows.safeMarginPx).toBe(60);
    // Counts are ships and distances are world units — neither is screen geometry.
    expect(layout.enemyArrows.maxCount).toBe(6);
    expect(layout.enemyArrows.fadeFarUnits).toBe(300);
    // Absent knobs fall back per field, master switch included.
    expect(layout.enemyArrows.enabled).toBe(FLIGHT_HUD_DEFAULTS.enemyArrows.enabled);
    expect(layout.enemyArrows.minOpacity).toBe(FLIGHT_HUD_DEFAULTS.enemyArrows.minOpacity);
  });

  it("resolves the centre-ring track: scaled when authored, null (edge track) when absent", () => {
    const ringed = theme({
      flight: { enemyArrows: { ringRadiusPx: 100, ringOffsetYPx: 8 } },
      scale: 2,
    });
    const layout = resolveFlightHudLayout(ringed, PORTRAIT);
    expect(layout.enemyArrows.ringRadiusPx).toBe(200);
    expect(layout.enemyArrows.ringOffsetYPx).toBe(16);
    // Unauthored stays null — the legacy viewport-edge ellipse — not NaN.
    const plain = resolveFlightHudLayout(theme(), PORTRAIT);
    expect(plain.enemyArrows.ringRadiusPx).toBeNull();
    expect(plain.enemyArrows.ringOffsetYPx).toBe(0);
  });

  it("falls back to the built-in defaults for a theme with no flight block at all", () => {
    const layout = resolveFlightHudLayout(undefined, PORTRAIT);
    expect(layout.stick).toEqual(FLIGHT_HUD_DEFAULTS.stick);
    expect(layout.buttons).toEqual(FLIGHT_HUD_DEFAULTS.buttons);
    expect(layout.reticle.showZone).toBe(true);
    expect(layout.reticle.maxRadiusFraction).toBe(FLIGHT_HUD_DEFAULTS.reticle.maxRadiusFraction);
    expect(layout.orders.minIntervalMs).toBe(FLIGHT_HUD_DEFAULTS.orders.minIntervalMs);
  });

  it("layers the landscape override, keeping what it does not name", () => {
    const layout = resolveFlightHudLayout(theme(), LANDSCAPE);
    expect(layout.orientation).toBe("landscape");
    // Overridden, then scaled by the landscape scale of 0.5.
    expect(layout.stick.radiusPx).toBe(28);
    expect(layout.buttons.boost).toEqual({ xPx: 81, yPx: 24, sizePx: 34 });
    // Not named by the override: the base value, scaled.
    expect(layout.stick.thumbRadiusPx).toBe(14);
    expect(layout.buttons.fire).toEqual({ xPx: 30, yPx: 31, sizePx: 45 });
  });

  it("scales geometry by hud.scale but never feel (deadzone / expo / order thresholds)", () => {
    const layout = resolveFlightHudLayout(theme(), LANDSCAPE);
    expect(layout.scale).toBe(0.5);
    expect(layout.reticle.bracketSizePx).toBe(27);
    expect(layout.stick.deadzone).toBe(0.12);
    expect(layout.stick.expo).toBe(1.35);
    expect(layout.orders.turnEpsilon).toBe(0.05);
    expect(layout.reticle.maxRadiusFraction).toBe(0.82);
  });

  /**
   * Owner 2026-08-22: "lock circle 50% thinner when locked". The rule is
   * expressed against whatever the theme authored for the ACQUIRING ring, not
   * against the built-in default — otherwise a pack with a hairline progress
   * ring would get a *thicker* one on completion.
   */
  it("halves the acquiring ring for the locked state, relative to the theme's own width", () => {
    const shipped = resolveFlightHudLayout(theme(), PORTRAIT);
    expect(shipped.reticle.ringStrokePx).toBe(4);
    expect(shipped.reticle.lockedRingStrokePx).toBe(2);

    const thick = resolveFlightHudLayout(
      theme({ flight: { reticle: { ringStrokePx: 9 } } }),
      PORTRAIT,
    );
    expect(thick.reticle.lockedRingStrokePx).toBe(4.5);

    // An explicit authored value wins outright, including "keep them equal".
    const pinned = resolveFlightHudLayout(
      theme({ flight: { reticle: { ringStrokePx: 4, lockedRingStrokePx: 4 } } }),
      PORTRAIT,
    );
    expect(pinned.reticle.lockedRingStrokePx).toBe(4);

    // It is geometry, so it scales with the orientation block like its sibling.
    const landscape = resolveFlightHudLayout(theme(), LANDSCAPE);
    expect(landscape.reticle.ringStrokePx).toBe(2);
    expect(landscape.reticle.lockedRingStrokePx).toBe(1);
  });

  it("publishes the geometry the stylesheet consumes", () => {
    const vars = flightCssVars(
      resolveFlightHudLayout(theme({ modules: { familyColors: { boost: "#00ff88" } } }), PORTRAIT),
    );
    expect(vars["--hud-stick-radius"]).toBe("62px");
    expect(vars["--hud-stick-x"]).toBe("80px");
    expect(vars["--hud-module-fill-pct"]).toBe("32%"); // restrained active-fill default (2026-07-31)
    // The hangar and the HUD agree on the colour of an afterburner.
    expect(vars["--hud-module-boost-color"]).toBe("#00ff88");
  });
});

/**
 * Where the shipped theme puts the controls on real phones. A thumb is not a pointer:
 * two buttons that touch are two buttons pressed.
 */
describe("the shipped thumb layout", () => {
  const shipped = JSON.parse(readFileSync("content/themes/default.json", "utf8")) as ThemeConfig;
  const GAP = 6;
  type Circle = { name: string; x: number; y: number; radius: number };

  /** SLOWER and FASTER, at the two ends of their box. */
  const ends = ({ xPx, yPx, widthPx, heightPx }: SpeedBox): { slower: ButtonSpot; faster: ButtonSpot } => {
    const reach = (widthPx - heightPx) / 2;
    return {
      slower: { xPx: xPx + reach, yPx, sizePx: heightPx },
      faster: { xPx: xPx - reach, yPx, sizePx: heightPx },
    };
  };

  function controls(viewport: Viewport): { circles: Circle[]; inset: number } {
    const inset = resolveHudLayout(shipped, viewport).safeAreaInsetPx;
    const { stick, buttons } = resolveFlightHudLayout(shipped, viewport);
    const at = (name: string, spot: ButtonSpot): Circle => ({
      name,
      x: viewport.width - inset - spot.xPx,
      y: viewport.height - inset - spot.yPx,
      radius: spot.sizePx / 2,
    });
    return {
      inset,
      circles: [
        { name: "stick", x: inset + stick.xPx, y: viewport.height - inset - stick.yPx, radius: stick.radiusPx },
        at("fire", buttons.fire),
        at("boost", buttons.boost),
        at("slower", ends(buttons.speed).slower),
        at("faster", ends(buttons.speed).faster),
        at("jettison", buttons.jettison),
        ...buttons.modules.map((spot, i) => at(`module ${i}`, spot)),
      ],
    };
  }

  it.each([
    { width: 360, height: 640 },
    { width: 384, height: 832 },
    { width: 820, height: 1180 },
    { width: 640, height: 360 },
    { width: 832, height: 384 },
    { width: 1180, height: 820 },
  ])("keeps every control apart, on screen and clear of the radar at $width x $height", (viewport) => {
    const { circles, inset } = controls(viewport);
    const radar = resolveHudLayout(shipped, viewport).minimapSizePx;
    for (const [i, a] of circles.entries()) {
      expect(a.x - a.radius, `${a.name} left`).toBeGreaterThanOrEqual(inset);
      expect(a.x + a.radius, `${a.name} right`).toBeLessThanOrEqual(viewport.width - inset);
      expect(a.y - a.radius, `${a.name} top`).toBeGreaterThanOrEqual(inset);
      expect(a.y + a.radius, `${a.name} bottom`).toBeLessThanOrEqual(viewport.height - inset);
      expect(a.x - a.radius > inset + radar || a.y - a.radius > inset + radar, `${a.name} on the radar`).toBe(true);
      for (const b of circles.slice(i + 1)) {
        const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
        expect(gap, `${a.name} / ${b.name}`).toBeGreaterThanOrEqual(GAP);
      }
    }
  });

  it.each([
    { width: 384, height: 832 },
    { width: 832, height: 384 },
  ])("leaves the slider its own ground, and the number its own between the buttons, at $width x $height", (viewport) => {
    const { speed, fire, boost, jettison, modules } = resolveFlightHudLayout(shipped, viewport).buttons;
    for (const spot of [fire, boost, jettison, ...modules]) {
      const across = Math.max(0, Math.abs(spot.xPx - speed.xPx) - speed.widthPx / 2);
      const up = Math.max(0, Math.abs(spot.yPx - speed.yPx) - speed.heightPx / 2);
      expect(Math.hypot(across, up) - spot.sizePx / 2).toBeGreaterThanOrEqual(GAP);
    }
    // "100%" in the type it is printed in: four figures of about 0.6 em each.
    const type = speed.heightPx * 0.16 * 1.5;
    expect(speed.widthPx - 2 * speed.heightPx).toBeGreaterThan(4 * 0.6 * type);
  });

  it.each([
    { width: 384, height: 832 },
    { width: 832, height: 384 },
  ])("gives a thumb something to hit, and FIRE the most, at $width x $height", (viewport) => {
    const { buttons } = resolveFlightHudLayout(shipped, viewport);
    const others = [buttons.boost, ends(buttons.speed).slower, buttons.jettison, ...buttons.modules];
    // 44 px is what Apple and Google both ask of a touch target.
    for (const spot of others) {
      expect(spot.sizePx).toBeGreaterThanOrEqual(44);
      expect(spot.sizePx).toBeLessThan(buttons.fire.sizePx);
    }
  });

  it("has room for the longest rows of dials a mouse player can get, clear of the middle", () => {
    for (const viewport of [{ width: 1024, height: 600 }, { width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
      const { speed, row } = resolveFlightHudLayout(shipped, viewport).buttons;
      // The speed and the boost on the left; fire, four modules and the decoy on the right.
      const left = speed.widthPx + row.gapPx + row.sizePx;
      const right = 6 * row.sizePx + 5 * row.gapPx;
      expect(viewport.width - left - right).toBeGreaterThan(viewport.width * 0.4);
    }
  });
});

/**
 * FLIGHT.md §4: the circle must be an honest envelope of the sim's facing-relative
 * lock cone under the live chase camera, not a decorative ring. BUBBLE.md §C adds
 * the pitch axis, which is why the ship's own pitch is part of the geometry.
 */
describe("reticleRadiusPx", () => {
  // A roomy viewport and narrow cones, so the honest projection is exercised
  // clear of the on-screen clamp (which gets its own tests below).
  const VIEWPORT = { width: 1600, height: 900 };
  const RETICLE = { maxRadiusFraction: 0.82, strokePx: 2, bracketSizePx: 54, ringStrokePx: 4 };
  const level: CameraView = { fovRad: 1.05, betaRad: Math.PI / 2 };
  const MAX_RADIUS = (Math.min(VIEWPORT.width, VIEWPORT.height) / 2) * RETICLE.maxRadiusFraction;

  it("collapses to the plain perspective projection of the cone for a level camera", () => {
    const coneDeg = 20;
    const expected =
      ((VIEWPORT.height / 2) * Math.tan((coneDeg * Math.PI) / 360)) / Math.tan(level.fovRad / 2);
    const size = reticleRadiusPx(coneDeg, level, VIEWPORT, RETICLE);
    expect(size.clamped).toBe(false);
    expect(size.radiusPx).toBeCloseTo(expected, 6);
  });

  it("grows with the cone and shrinks with a wider field of view", () => {
    const narrow = reticleRadiusPx(10, level, VIEWPORT, RETICLE).radiusPx;
    const wide = reticleRadiusPx(20, level, VIEWPORT, RETICLE).radiusPx;
    expect(wide).toBeGreaterThan(narrow);
    const zoomedOut = reticleRadiusPx(10, { fovRad: 1.5, betaRad: Math.PI / 2 }, VIEWPORT, RETICLE).radiusPx;
    expect(zoomedOut).toBeLessThan(narrow);
  });

  it("widens as the camera lifts off level, which is more of the cone in frame", () => {
    const tilted = reticleRadiusPx(10, { fovRad: 1.05, betaRad: 1.45 }, VIEWPORT, RETICLE);
    expect(tilted.clamped).toBe(false);
    expect(tilted.radiusPx).toBeGreaterThan(reticleRadiusPx(10, level, VIEWPORT, RETICLE).radiusPx);
  });

  it("includes the camera-axis offset plus the cone half-angle at the far edge", () => {
    const view = { fovRad: 1.05, betaRad: 1.45 };
    const halfCone = (10 * Math.PI) / 360;
    const axisOffset = Math.abs(Math.PI / 2 - view.betaRad);
    const expected = ((VIEWPORT.height / 2) * Math.tan(axisOffset + halfCone)) / Math.tan(view.fovRad / 2);
    const size = reticleRadiusPx(10, view, VIEWPORT, RETICLE);
    expect(size.clamped).toBe(false);
    expect(size.radiusPx).toBeCloseTo(expected, 9);
  });

  it("clamps a cone wider than the camera can show and flags it", () => {
    const huge = reticleRadiusPx(178, level, VIEWPORT, RETICLE);
    expect(huge.clamped).toBe(true);
    expect(huge.radiusPx).toBe(MAX_RADIUS);
    // A 180°+ cone has no finite envelope at all — still clamped, never NaN.
    const degenerate = reticleRadiusPx(200, level, VIEWPORT, RETICLE);
    expect(degenerate.clamped).toBe(true);
    expect(Number.isFinite(degenerate.radiusPx)).toBe(true);
  });

  /**
   * The shipped combination (70° cone, ~60° FOV, low chase tilt) genuinely does
   * NOT fit: a target 35° off the nose is outside the frustum. The clamp is the
   * honest answer, and the flag is what tells the widget to draw the circle as
   * an open boundary rather than the edge of the zone.
   */
  it("clamps the shipped phone case, because a 70° cone does not fit a 60° FOV", () => {
    const phone = reticleRadiusPx(70, { fovRad: 1.05, betaRad: 1.34 }, { width: 400, height: 800 }, RETICLE);
    expect(phone.clamped).toBe(true);
    expect(phone.radiusPx).toBe((400 / 2) * RETICLE.maxRadiusFraction);
  });

  it("draws nothing for a zero cone or a degenerate viewport", () => {
    expect(reticleRadiusPx(0, level, VIEWPORT, RETICLE)).toEqual({ radiusPx: 0, clamped: false });
    expect(reticleRadiusPx(20, level, { width: 0, height: 0 }, RETICLE).radiusPx).toBe(0);
  });

  it("is clamped against the SHORT side, so the circle always fits either way up", () => {
    const portrait = reticleRadiusPx(178, level, { width: 400, height: 800 }, RETICLE);
    const landscape = reticleRadiusPx(178, level, { width: 800, height: 400 }, RETICLE);
    expect(landscape.radiusPx).toBe(portrait.radiusPx);
  });

  /**
   * BUBBLE.md §C — the cone follows the nose and so does the camera, so the tilt
   * this projection cares about is the DIFFERENCE. Getting this wrong would swell
   * the reticle through every climb and shrink it through every dive, while the
   * sim's zone never moved at all.
   */
  describe("with the ship pitched (BUBBLE.md §C)", () => {
    const BASE = 1.34;

    it("holds the circle steady through a climb when the camera follows pitch fully", () => {
      const levelSize = reticleRadiusPx(20, { fovRad: 1.05, betaRad: BASE }, VIEWPORT, RETICLE, 0);
      for (const pitch of [-1.4, -0.5, 0.5, 1.4]) {
        // A ship-relative camera reports beta = base + pitch in world terms,
        // so the effective tilt remains `base`.
        const climbing = reticleRadiusPx(
          20,
          { fovRad: 1.05, betaRad: BASE + pitch },
          VIEWPORT,
          RETICLE,
          pitch,
        );
        expect(climbing.radiusPx).toBeCloseTo(levelSize.radiusPx, 9);
      }
    });

    it("uses beta − pitch, not beta", () => {
      // A nose-up ship under a camera that did NOT follow it is viewed further off
      // its own axis, i.e. more side-on — which puts MORE of the cone in frame,
      // the same way lifting the camera off level does.
      const ignoredPitch = reticleRadiusPx(20, { fovRad: 1.05, betaRad: BASE }, VIEWPORT, RETICLE, 0);
      const pitchedUp = reticleRadiusPx(20, { fovRad: 1.05, betaRad: BASE }, VIEWPORT, RETICLE, 0.6);
      expect(pitchedUp.radiusPx).toBeGreaterThan(ignoredPitch.radiusPx);
      // Equivalence with the un-pitched case at the same effective tilt.
      const equivalent = reticleRadiusPx(
        20,
        { fovRad: 1.05, betaRad: BASE - 0.6 },
        VIEWPORT,
        RETICLE,
        0,
      );
      expect(pitchedUp.radiusPx).toBeCloseTo(equivalent.radiusPx, 9);
    });

    it("clamps rather than inverting when the effective tilt leaves the front hemisphere", () => {
      // A pitch past the camera's tilt would put the cone axis behind the view
      // axis; the live chase rig stays in the front hemisphere, and the clamp
      // is the answer if authored camera geometry ever gets there anyway.
      const degenerate = reticleRadiusPx(20, { fovRad: 1.05, betaRad: 0.4 }, VIEWPORT, RETICLE, 1.4);
      expect(degenerate.clamped).toBe(true);
      expect(Number.isFinite(degenerate.radiusPx)).toBe(true);
    });

    it("defaults to a level ship when no pitch is supplied", () => {
      expect(reticleRadiusPx(20, level, VIEWPORT, RETICLE)).toEqual(
        reticleRadiusPx(20, level, VIEWPORT, RETICLE, 0),
      );
    });
  });
});

/**
 * BUBBLE.md §C — the off-screen enemy arrows. Three things have to be right or
 * the feature actively misleads: WHEN an arrow appears, WHERE on the track it
 * lands, and which way the glyph points once a contact is behind the camera.
 */
describe("offScreenArrowPlacement", () => {
  const VIEWPORT = { width: 800, height: 600 };
  const CENTRE = { x: 400, y: 300 };
  const ARROWS: EnemyArrowsLayout = {
    enabled: true,
    insetXPx: 40, // ⇒ x radius 360
    insetYPx: 50, // ⇒ y radius 250
    ringRadiusPx: null,
    ringOffsetYPx: 0,
    sizePx: 20,
    safeMarginPx: 30,
    maxCount: 8,
    fadeNearUnits: 60,
    fadeFarUnits: 320,
    minOpacity: 0.35,
    outOfRangeScale: 0.6,
    outOfRangeOpacity: 0.4,
    markerMinOpacity: 0.35,
    markerSizePx: 10,
  };
  const RX = VIEWPORT.width / 2 - ARROWS.insetXPx;
  const RY = VIEWPORT.height / 2 - ARROWS.insetYPx;

  function place(x: number, y: number, behind = false): ArrowPlacement | null {
    const out: ArrowPlacement = { x: 0, y: 0, rotationRad: 0 };
    const point: ProjectedPoint = { x, y, behind };
    return offScreenArrowPlacement(point, VIEWPORT, ARROWS, out) ? out : null;
  }

  /** Every track point must satisfy the ellipse equation — that IS the track. */
  function onEllipse(p: ArrowPlacement): number {
    return ((p.x - CENTRE.x) / RX) ** 2 + ((p.y - CENTRE.y) / RY) ** 2;
  }

  it("draws nothing for an enemy comfortably inside the safe rect", () => {
    expect(place(CENTRE.x, CENTRE.y)).toBeNull();
    expect(place(ARROWS.safeMarginPx + 1, ARROWS.safeMarginPx + 1)).toBeNull();
    expect(place(VIEWPORT.width - ARROWS.safeMarginPx - 1, VIEWPORT.height - ARROWS.safeMarginPx - 1)).toBeNull();
  });

  it("hands the arrow over at the safe margin, before the blip touches the edge", () => {
    // The margin is what stops a contact on the rim flickering between the ship
    // and its own arrow.
    expect(place(CENTRE.x, ARROWS.safeMarginPx + 1)).toBeNull();
    expect(place(CENTRE.x, ARROWS.safeMarginPx - 1)).not.toBeNull();
    expect(place(ARROWS.safeMarginPx - 1, CENTRE.y)).not.toBeNull();
  });

  it("parks the arrow on the ellipse, pointing along the bearing to the enemy", () => {
    // Straight up: the track's top, glyph rotated to -90°.
    const up = place(CENTRE.x, -500)!;
    expect(up.x).toBeCloseTo(CENTRE.x, 6);
    expect(up.y).toBeCloseTo(CENTRE.y - RY, 6);
    expect(up.rotationRad).toBeCloseTo(-Math.PI / 2, 6);

    // Straight right: the track's right edge, rotation 0 (the glyph's own axis).
    const right = place(2000, CENTRE.y)!;
    expect(right.x).toBeCloseTo(CENTRE.x + RX, 6);
    expect(right.y).toBeCloseTo(CENTRE.y, 6);
    expect(right.rotationRad).toBeCloseTo(0, 6);

    const down = place(CENTRE.x, 5000)!;
    expect(down.rotationRad).toBeCloseTo(Math.PI / 2, 6);
    const left = place(-900, CENTRE.y)!;
    expect(Math.abs(left.rotationRad)).toBeCloseTo(Math.PI, 6);
  });

  it("stays ON the ellipse at every bearing — no rectangular corner jump", () => {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 16) {
      const p = place(CENTRE.x + Math.cos(a) * 5000, CENTRE.y + Math.sin(a) * 5000)!;
      expect(p).not.toBeNull();
      expect(onEllipse(p)).toBeCloseTo(1, 9);
      // The glyph always points the way the enemy is.
      expect(p.rotationRad).toBeCloseTo(Math.atan2(Math.sin(a), Math.cos(a)), 6);
    }
  });

  it("respects the inset: the track never touches the viewport edge", () => {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
      const p = place(CENTRE.x + Math.cos(a) * 5000, CENTRE.y + Math.sin(a) * 5000)!;
      expect(p.x).toBeGreaterThanOrEqual(ARROWS.insetXPx);
      expect(p.x).toBeLessThanOrEqual(VIEWPORT.width - ARROWS.insetXPx);
      expect(p.y).toBeGreaterThanOrEqual(ARROWS.insetYPx);
      expect(p.y).toBeLessThanOrEqual(VIEWPORT.height - ARROWS.insetYPx);
    }
  });

  it("FLIPS a behind-camera contact, because its projection is mirrored", () => {
    // Babylon's projection divides by a negative w, so an enemy behind and to the
    // player's left comes back on the RIGHT of the screen. Pointing at the raw
    // projection would send the pilot exactly the wrong way.
    const front = place(CENTRE.x - 900, CENTRE.y)!;
    const mirrored = place(CENTRE.x + 900, CENTRE.y, true)!;
    expect(mirrored.x).toBeCloseTo(front.x, 6);
    expect(mirrored.y).toBeCloseTo(front.y, 6);
    // Straight left is the branch cut: `atan2` reports it as +π one way round and
    // −π the other. Same direction, so compare the cosine/sine, not the number.
    expect(Math.cos(mirrored.rotationRad)).toBeCloseTo(Math.cos(front.rotationRad), 6);
    expect(Math.sin(mirrored.rotationRad)).toBeCloseTo(Math.sin(front.rotationRad), 6);

    const diagonal = place(CENTRE.x + 300, CENTRE.y - 200, true)!;
    expect(diagonal.rotationRad).toBeCloseTo(Math.atan2(200, -300), 6);
  });

  it("draws an arrow for a behind-camera enemy even when it projects ON SCREEN", () => {
    // The whole reason `behind` had to reach the HUD: the mirrored projection can
    // land dead centre, where the "is it off screen" test would say "no arrow".
    const p = place(CENTRE.x + 10, CENTRE.y + 10, true);
    expect(p).not.toBeNull();
    expect(onEllipse(p!)).toBeCloseTo(1, 9);
  });

  it("points DOWN for an enemy dead astern, which has no screen bearing at all", () => {
    const p = place(CENTRE.x, CENTRE.y, true)!;
    expect(p.rotationRad).toBeCloseTo(Math.PI / 2, 9);
    expect(p.x).toBeCloseTo(CENTRE.x, 9);
    expect(p.y).toBeCloseTo(CENTRE.y + RY, 9);
  });

  it("survives a viewport smaller than its own insets instead of inverting", () => {
    const out: ArrowPlacement = { x: 0, y: 0, rotationRad: 0 };
    const tiny = { width: 60, height: 40 };
    expect(offScreenArrowPlacement({ x: 500, y: 20, behind: false }, tiny, ARROWS, out)).toBe(true);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);
    // A degenerate viewport (pre-layout) draws nothing rather than NaN.
    expect(offScreenArrowPlacement({ x: 5, y: 5, behind: true }, { width: 0, height: 0 }, ARROWS, out)).toBe(false);
  });

  it("writes into the caller's object and leaves it untouched when there is no arrow", () => {
    const out: ArrowPlacement = { x: -1, y: -1, rotationRad: -1 };
    expect(offScreenArrowPlacement({ x: CENTRE.x, y: CENTRE.y, behind: false }, VIEWPORT, ARROWS, out)).toBe(false);
    expect(out).toEqual({ x: -1, y: -1, rotationRad: -1 });
  });
});

describe("offScreenArrowPlacement — centre-ring track (interior of the vital arcs)", () => {
  const VIEWPORT = { width: 800, height: 600 };
  const CENTRE = { x: 400, y: 300 };
  const RING = 92;
  const OFFSET_Y = 8;
  const ARROWS: EnemyArrowsLayout = {
    enabled: true,
    insetXPx: 40,
    insetYPx: 50,
    ringRadiusPx: RING,
    ringOffsetYPx: OFFSET_Y,
    sizePx: 20,
    safeMarginPx: 30,
    maxCount: 8,
    fadeNearUnits: 60,
    fadeFarUnits: 320,
    minOpacity: 0.35,
    outOfRangeScale: 0.6,
    outOfRangeOpacity: 0.4,
    markerMinOpacity: 0.35,
    markerSizePx: 10,
  };

  function place(x: number, y: number, behind = false, arrows = ARROWS, viewport = VIEWPORT): ArrowPlacement | null {
    const out: ArrowPlacement = { x: 0, y: 0, rotationRad: 0 };
    return offScreenArrowPlacement({ x, y, behind }, viewport, arrows, out) ? out : null;
  }

  it("parks every arrow on the ring, concentric with the vital arcs", () => {
    for (const [x, y] of [
      [CENTRE.x, -500],
      [2000, CENTRE.y],
      [-300, 5000],
      [1400, -900],
    ]) {
      const p = place(x!, y!)!;
      const r = Math.hypot(p.x - CENTRE.x, p.y - (CENTRE.y + OFFSET_Y));
      expect(r).toBeCloseTo(RING, 6);
    }
  });

  it("still points along the true bearing — the ring changes the perch, not the direction", () => {
    const up = place(CENTRE.x, -500)!;
    expect(up.x).toBeCloseTo(CENTRE.x, 6);
    expect(up.y).toBeCloseTo(CENTRE.y + OFFSET_Y - RING, 6);
    expect(up.rotationRad).toBeCloseTo(-Math.PI / 2, 6);
    const right = place(2000, CENTRE.y)!;
    expect(right.x).toBeCloseTo(CENTRE.x + RING, 6);
    expect(right.rotationRad).toBeCloseTo(0, 6);
  });

  it("keeps the on-screen safe-rect handover unchanged: only off-screen enemies ride the ring", () => {
    expect(place(CENTRE.x + 150, CENTRE.y)).toBeNull(); // on screen, outside the ring
    expect(place(CENTRE.x, ARROWS.safeMarginPx - 1)).not.toBeNull();
  });

  it("flips a behind-camera contact exactly like the edge track", () => {
    const p = place(CENTRE.x - 100, CENTRE.y, true)!;
    // Mirrored: the enemy is really to screen RIGHT.
    expect(p.x).toBeGreaterThan(CENTRE.x);
    expect(Math.abs(p.rotationRad)).toBeLessThan(0.01);
  });

  it("clamps the ring inside the edge ellipse on a viewport smaller than the ring", () => {
    const tiny = { width: 160, height: 120 };
    const p = place(500, 60, false, ARROWS, tiny)!;
    expect(p.x).toBeGreaterThan(0);
    expect(p.x).toBeLessThanOrEqual(tiny.width);
    expect(p.y).toBeGreaterThan(0);
    expect(p.y).toBeLessThanOrEqual(tiny.height);
  });
});

describe("arrowOpacity", () => {
  const ARROWS: EnemyArrowsLayout = {
    enabled: true,
    insetXPx: 34,
    insetYPx: 46,
    ringRadiusPx: null,
    ringOffsetYPx: 0,
    sizePx: 20,
    safeMarginPx: 26,
    maxCount: 8,
    fadeNearUnits: 60,
    fadeFarUnits: 320,
    minOpacity: 0.35,
    outOfRangeScale: 0.6,
    outOfRangeOpacity: 0.4,
    markerMinOpacity: 0.35,
    markerSizePx: 10,
  };

  it("is opaque up to the near distance and floors at the far one", () => {
    expect(arrowOpacity(0, ARROWS)).toBe(1);
    expect(arrowOpacity(60, ARROWS)).toBe(1);
    expect(arrowOpacity(320, ARROWS)).toBe(0.35);
    expect(arrowOpacity(9999, ARROWS)).toBe(0.35);
  });

  it("interpolates linearly between them", () => {
    expect(arrowOpacity(190, ARROWS)).toBeCloseTo(0.675, 9);
  });

  it("disables the fade for minOpacity 1 or a non-increasing band", () => {
    expect(arrowOpacity(500, { ...ARROWS, minOpacity: 1 })).toBe(1);
    expect(arrowOpacity(500, { ...ARROWS, fadeFarUnits: ARROWS.fadeNearUnits })).toBe(1);
    expect(arrowOpacity(500, { ...ARROWS, fadeFarUnits: 0 })).toBe(1);
  });
});

describe("orderMinIntervalMs", () => {
  const layout = { orders: { throttleEpsilon: 0.02, turnEpsilon: 0.05, heartbeatMs: 250, minIntervalMs: 120 } } as FlightHudLayout;

  it("keeps the theme's floor when it already fits the server budget", () => {
    // 20 orders/s × 50 % share = 10/s = 100 ms, which 120 ms already clears.
    expect(orderMinIntervalMs(layout, 20)).toBe(120);
  });

  it("raises the floor when the theme would overspend the server's rate limit", () => {
    // 4 orders/s × 50 % share = 2/s ⇒ 500 ms.
    expect(orderMinIntervalMs(layout, 4)).toBeCloseTo(1000 / (4 * FLIGHT_ORDER_BUDGET_SHARE), 9);
  });

  it("leaves the theme value alone when no server cap is known", () => {
    expect(orderMinIntervalMs(layout, undefined)).toBe(120);
    expect(orderMinIntervalMs(layout, 0)).toBe(120);
  });
});
