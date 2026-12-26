import type {
  ButtonSpotConfig,
  EnemyArrowsConfig,
  FlightHudConfig,
  FlightOrdersConfig,
  HudModulesConfig,
  LockReticleConfig,
  SpeedBoxConfig,
  SteerStickConfig,
  ThemeConfig,
  ThrottleConfig,
} from "@space-arena/shared";
import { orientationOf, type Orientation, type Viewport } from "./hudLayout.js";
import { DEFAULT_DESIGN_TOKENS } from "../themeTokens.js";

/**
 * Pure layout/geometry math for the flight HUD (FLIGHT.md §4), the same shape as
 * {@link import("./hudLayout.js")}: a plain function of `theme.json` + the
 * viewport, so the portrait/landscape switch, every control dimension and the
 * lock-reticle sizing are unit-testable without a browser — and so nothing
 * flight-related is hardcoded in CSS or in the widgets.
 */

/** The steering stick: its size, its feel, and where it rests between touches. */
export interface StickLayout {
  radiusPx: number;
  thumbRadiusPx: number;
  /** Middle of the resting place, from the safe area's left and bottom edges. */
  xPx: number;
  yPx: number;
  deadzone: number;
  expo: number;
}

/** A round button: its middle, from the safe area's right and bottom edges, and its width. */
export type ButtonSpot = Required<ButtonSpotConfig>;

/** SLOWER, the set speed and FASTER, or the slider in their place. The buttons are as wide as it is high. */
export type SpeedBox = Readonly<SpeedBoxConfig>;

/** How the pilot's speed setting behaves (see {@link import("./Throttle.js").Throttle}). */
export type ThrottleLayout = Readonly<Required<ThrottleConfig>>;

export interface ButtonsLayout {
  fire: ButtonSpot;
  boost: ButtonSpot;
  speed: SpeedBox;
  jettison: ButtonSpot;
  /** Missile racks, then shields and abilities. */
  modules: readonly ButtonSpot[];
  /** With a mouse the same buttons are two rows of dials, one in each corner. */
  row: { sizePx: number; gapPx: number; yPx: number };
}

export interface ModuleVisualLayout {
  fillOpacity: number;
  innerBorderOpacity: number;
  ringStrokePx: number;
  ringTickGapDeg: number;
  boostColor: string;
}

export interface ReticleLayout {
  showZone: boolean;
  maxRadiusFraction: number;
  strokePx: number;
  bracketSizePx: number;
  ringStrokePx: number;
  /** Same ring, once the lock is ACQUIRED. Half of {@link ringStrokePx} unless authored. */
  lockedRingStrokePx: number;
  targetNameOffsetPx: number;
  targetNameSizePx: number;
  blockedText: string;
  blockedFlashMs: number;
  /** Notification config id shown for a blocked pull, if any. */
  blockedNotification: string | undefined;
}

export interface FlightOrderLayout {
  throttleEpsilon: number;
  turnEpsilon: number;
  pitchEpsilon: number;
  aimEpsilon: number;
  heartbeatMs: number;
  minIntervalMs: number;
}

/** Off-screen enemy arrows (BUBBLE.md §C), fully resolved and scaled. */
/** How close to the edges a marker still is on screen, and where its arrow goes once it is not. */
export type ArrowTrack = Pick<EnemyArrowsLayout, "insetXPx" | "insetYPx" | "ringRadiusPx" | "ringOffsetYPx" | "safeMarginPx">;

export interface EnemyArrowsLayout {
  enabled: boolean;
  insetXPx: number;
  insetYPx: number;
  /**
   * Radius of the CENTRE-RING track, or null for the legacy viewport-edge
   * ellipse. The shipped theme authors it just inside the hull/shield vital
   * arcs so off-screen contacts read in the pilot's central field of view.
   */
  ringRadiusPx: number | null;
  /** Vertical offset of the ring centre (concentric with the vital arcs). */
  ringOffsetYPx: number;
  sizePx: number;
  safeMarginPx: number;
  maxCount: number;
  fadeNearUnits: number;
  fadeFarUnits: number;
  minOpacity: number;
  outOfRangeScale: number;
  outOfRangeOpacity: number;
  markerMinOpacity: number;
  markerSizePx: number;
}

export interface FlightHudLayout {
  orientation: Orientation;
  viewport: Viewport;
  scale: number;
  /**
   * Display-only world-unit → printed-metre factor (`theme.hud.metersPerUnit`,
   * default 1). NOT multiplied by `hud.scale`: it scales numbers, not pixels.
   */
  metersPerUnit: number;
  stick: StickLayout;
  buttons: ButtonsLayout;
  throttle: ThrottleLayout;
  modules: ModuleVisualLayout;
  reticle: ReticleLayout;
  enemyArrows: EnemyArrowsLayout;
  orders: FlightOrderLayout;
}

/**
 * How much of the acquiring ring's stroke survives once the lock is ACQUIRED
 * (owner 2026-08-22: "lock circle 50% thinner when locked"). Applied only when
 * the theme does not author `reticle.lockedRingStrokePx` outright, so this is
 * the *rule*, not a hard cap — a pack is still free to say otherwise.
 */
export const LOCKED_RING_STROKE_FACTOR = 0.5;

/** Fallbacks for a theme with no (or a partial) `hud.flight` block. */
export const FLIGHT_HUD_DEFAULTS = {
  stick: { radiusPx: 60, thumbRadiusPx: 26, xPx: 84, yPx: 92, deadzone: 0.1, expo: 1.4 },
  // Portrait: two columns, narrow enough to leave the other half to the stick.
  buttons: {
    fire: { xPx: 60, yPx: 62, sizePx: 92 },
    boost: { xPx: 150, yPx: 46, sizePx: 68 },
    speed: { xPx: 98, yPx: 150, widthPx: 164, heightPx: 60 },
    jettison: { xPx: 52, yPx: 372, sizePx: 52 },
    modules: [
      { xPx: 52, yPx: 222, sizePx: 64 },
      { xPx: 130, yPx: 222, sizePx: 64 },
      { xPx: 52, yPx: 300, sizePx: 64 },
      { xPx: 130, yPx: 300, sizePx: 64 },
    ],
    row: { sizePx: 60, gapPx: 12, yPx: 46 },
  },
  throttle: { start: 0.75, step: 0.25, holdMs: 500, repeatMs: 250, wheelStep: 0.05 },
  modules: {
    // Restrained circular buttons (2026-07-31): the family colour fills only
    // the ACTIVE state at this opacity, and the rim carries it otherwise.
    fillOpacity: 0.32,
    innerBorderOpacity: 0.55,
    ringStrokePx: 1.5,
    ringTickGapDeg: 3,
    boostColor: DEFAULT_DESIGN_TOKENS.blue500,
  },
  reticle: {
    showZone: true,
    maxRadiusFraction: 0.82,
    strokePx: 2,
    bracketSizePx: 54,
    ringStrokePx: 4,
    lockedRingStrokePx: 2,
    targetNameOffsetPx: 12,
    targetNameSizePx: 10,
    blockedText: "NO LOCK",
    blockedFlashMs: 650,
    blockedNotification: undefined,
  },
  enemyArrows: {
    enabled: true,
    insetXPx: 34,
    insetYPx: 46,
    // Built-in default stays the legacy edge track: the centre ring is an
    // opt-in whose radius only makes sense against a theme's own vital arcs.
    ringRadiusPx: null as number | null,
    ringOffsetYPx: 0,
    sizePx: 20,
    safeMarginPx: 26,
    maxCount: 8,
    fadeNearUnits: 60,
    fadeFarUnits: 320,
    minOpacity: 0.35,
    outOfRangeScale: 0.6,
    // A 10px diamond at 0.4 alpha was invisible in a live deathmatch (probe
    // 2026-08-18): every unlocked enemy DID get its contact cue, but nobody
    // could see it. Faint must still mean findable.
    outOfRangeOpacity: 0.55,
    markerMinOpacity: 0.6,
    markerSizePx: 16,
  },
  orders: {
    throttleEpsilon: 0.02,
    turnEpsilon: 0.05,
    aimEpsilon: 0.003,
    heartbeatMs: 250,
    minIntervalMs: 33,
  },
} as const;

/**
 * Share of `tuning.maxOrdersPerSec` the flight sender may spend. The rest is
 * headroom for the orders a player issues WHILE flying (module toggles, and the
 * interim target pin), so a full-rate stick can never starve them or trip the
 * server's rate limiter.
 */
export const FLIGHT_ORDER_BUDGET_SHARE = 0.5;

function merge<T extends object>(base: T | undefined, over: T | undefined): T {
  const out: Record<string, unknown> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(over ?? {})) if (value !== undefined) out[key] = value;
  return out as T;
}

/** A spot or a box with every pixel of it scaled. */
function scaled<T extends object>(place: T, scale: number): T {
  return Object.fromEntries(Object.entries(place).map(([key, px]) => [key, (px as number) * scale])) as T;
}

/**
 * The flight HUD for this theme and viewport. The theme's portrait/landscape block
 * overrides its base block field by field. Pixels are multiplied by the HUD scale;
 * angles, shares, times and response curves are not.
 */
export function resolveFlightHudLayout(theme: ThemeConfig | undefined, viewport: Viewport): FlightHudLayout {
  const orientation = orientationOf(viewport);
  const hud = theme?.hud;
  const override = (orientation === "landscape" ? hud?.landscape : hud?.portrait) ?? {};
  const scale = override.scale ?? hud?.scale ?? 1;

  const base: FlightHudConfig = hud?.flight ?? {};
  const over: FlightHudConfig = override.flight ?? {};
  const stick: SteerStickConfig = merge(base.stick, over.stick);
  const buttons = merge(base.buttons, over.buttons);
  const throttle: ThrottleConfig = merge(base.throttle, over.throttle);
  const modules: HudModulesConfig = hud?.modules ?? {};
  const reticle: LockReticleConfig = merge(base.reticle, over.reticle);
  const arrows: EnemyArrowsConfig = merge(base.enemyArrows, over.enemyArrows);
  const orders: FlightOrdersConfig = merge(base.orders, over.orders);
  const d = FLIGHT_HUD_DEFAULTS;
  const turnEpsilon = orders.turnEpsilon ?? d.orders.turnEpsilon;

  return {
    orientation,
    viewport,
    scale,
    metersPerUnit: hud?.metersPerUnit ?? 1,
    stick: {
      radiusPx: (stick.radiusPx ?? d.stick.radiusPx) * scale,
      thumbRadiusPx: (stick.thumbRadiusPx ?? d.stick.thumbRadiusPx) * scale,
      xPx: (stick.xPx ?? d.stick.xPx) * scale,
      yPx: (stick.yPx ?? d.stick.yPx) * scale,
      deadzone: stick.deadzone ?? d.stick.deadzone,
      expo: stick.expo ?? d.stick.expo,
    },
    buttons: {
      fire: scaled(buttons.fire ?? d.buttons.fire, scale),
      boost: scaled(buttons.boost ?? d.buttons.boost, scale),
      speed: scaled<SpeedBox>(buttons.speed ?? d.buttons.speed, scale),
      jettison: scaled(buttons.jettison ?? d.buttons.jettison, scale),
      modules: (buttons.modules ?? d.buttons.modules).map((spot) => scaled(spot, scale)),
      row: scaled({ ...d.buttons.row, ...buttons.row }, scale),
    },
    throttle: { ...d.throttle, ...throttle },
    modules: {
      fillOpacity: modules.fillOpacity ?? d.modules.fillOpacity,
      innerBorderOpacity: modules.innerBorderOpacity ?? d.modules.innerBorderOpacity,
      ringStrokePx: (modules.ringStrokePx ?? d.modules.ringStrokePx) * scale,
      ringTickGapDeg: modules.ringTickGapDeg ?? d.modules.ringTickGapDeg,
      boostColor: modules.familyColors?.boost ?? d.modules.boostColor,
    },
    reticle: {
      showZone: reticle.showZone ?? d.reticle.showZone,
      maxRadiusFraction: reticle.maxRadiusFraction ?? d.reticle.maxRadiusFraction,
      strokePx: (reticle.strokePx ?? d.reticle.strokePx) * scale,
      bracketSizePx: (reticle.bracketSizePx ?? d.reticle.bracketSizePx) * scale,
      ringStrokePx: (reticle.ringStrokePx ?? d.reticle.ringStrokePx) * scale,
      // Derived from the ACQUIRING width when unauthored, not from the default
      // constant: a theme that thickened its progress ring should get a locked
      // ring that is thinner *than its own*, otherwise "50% thinner" would
      // silently mean "thicker" for anything authored below the default.
      lockedRingStrokePx:
        (reticle.lockedRingStrokePx ??
          (reticle.ringStrokePx ?? d.reticle.ringStrokePx) * LOCKED_RING_STROKE_FACTOR) * scale,
      targetNameOffsetPx: (reticle.targetNameOffsetPx ?? d.reticle.targetNameOffsetPx) * scale,
      targetNameSizePx: (reticle.targetNameSizePx ?? d.reticle.targetNameSizePx) * scale,
      blockedText: reticle.blockedText ?? d.reticle.blockedText,
      blockedFlashMs: reticle.blockedFlashMs ?? d.reticle.blockedFlashMs,
      blockedNotification: reticle.blockedNotification,
    },
    enemyArrows: {
      enabled: arrows.enabled ?? d.enemyArrows.enabled,
      insetXPx: (arrows.insetXPx ?? d.enemyArrows.insetXPx) * scale,
      insetYPx: (arrows.insetYPx ?? d.enemyArrows.insetYPx) * scale,
      // The ring is geometry, so an authored radius scales; "unauthored" must
      // survive scaling as null rather than becoming NaN.
      ringRadiusPx: arrows.ringRadiusPx !== undefined ? arrows.ringRadiusPx * scale : d.enemyArrows.ringRadiusPx,
      ringOffsetYPx: (arrows.ringOffsetYPx ?? d.enemyArrows.ringOffsetYPx) * scale,
      sizePx: (arrows.sizePx ?? d.enemyArrows.sizePx) * scale,
      safeMarginPx: (arrows.safeMarginPx ?? d.enemyArrows.safeMarginPx) * scale,
      // Not scaled: a pool ceiling and two world-space distances are neither
      // geometry nor feel — they are counts of ships and units of arena.
      maxCount: arrows.maxCount ?? d.enemyArrows.maxCount,
      fadeNearUnits: arrows.fadeNearUnits ?? d.enemyArrows.fadeNearUnits,
      fadeFarUnits: arrows.fadeFarUnits ?? d.enemyArrows.fadeFarUnits,
      minOpacity: arrows.minOpacity ?? d.enemyArrows.minOpacity,
      outOfRangeScale: arrows.outOfRangeScale ?? d.enemyArrows.outOfRangeScale,
      outOfRangeOpacity: arrows.outOfRangeOpacity ?? d.enemyArrows.outOfRangeOpacity,
      markerMinOpacity: arrows.markerMinOpacity ?? d.enemyArrows.markerMinOpacity,
      markerSizePx: (arrows.markerSizePx ?? d.enemyArrows.markerSizePx) * scale,
    },
    orders: {
      throttleEpsilon: orders.throttleEpsilon ?? d.orders.throttleEpsilon,
      turnEpsilon,
      pitchEpsilon: orders.pitchEpsilon ?? turnEpsilon,
      aimEpsilon: orders.aimEpsilon ?? d.orders.aimEpsilon,
      heartbeatMs: orders.heartbeatMs ?? d.orders.heartbeatMs,
      minIntervalMs: orders.minIntervalMs ?? d.orders.minIntervalMs,
    },
  };
}

/** The live chase-camera geometry the reticle sizing needs. */
export interface CameraView {
  /** Vertical field of view (radians) — Babylon's default FOV mode. */
  fovRad: number;
  /** Orbit tilt (radians, polar from +Y): π/2 is dead level. */
  betaRad: number;
}

/** Result of {@link reticleRadiusPx}: the drawn radius plus whether it had to be clamped. */
export interface ReticleSize {
  radiusPx: number;
  /** True when the honest projection exceeded `maxRadiusFraction` and was clipped. */
  clamped: boolean;
}

/**
 * Screen radius (CSS px) of the circle that visualizes the sim's lock cone.
 *
 * The cone is a facing-relative cone of half-angle `θ = coneDeg/2` (FLIGHT.md §2,
 * 3D since BUBBLE.md §A), and the chase camera looks down its axis from behind.
 * Put the ship at the origin with `G` = its 3D facing and `L` any unit vector
 * perpendicular to it; the camera's view axis at orbit tilt `β` is
 * `d = (cos h·sinβ, −cosβ, sin h·sinβ)`, and
 *
 *     d · G = cosβ·(−sin p) + sinβ·cos p = sin(β − p)
 *
 * so the angle between the view axis and the cone's axis is `π/2 − (β − p)`.
 * **`βₑ = β − shipPitchRad` is therefore the only tilt this projection cares
 * about**, and passing the raw `β` would over-report the zone by the ship's whole
 * pitch — exactly the bug a ship-relative chase camera would expose if its
 * orbit beta were treated as world-relative. In the ship frame the effective
 * tilt is constant, which is why the circle should barely breathe in a climb.
 *
 * The cone axis is offset from the view axis by
 * `α = |π/2 − βₑ|`. Its farthest edge is therefore `α + θ` from the view
 * axis, including the cross-term between camera offset and cone angle. The
 * vanishing-point envelope is simply `tanφ = tan(α + θ)`.
 *
 * That asymptote is what we draw: **every point inside the cone, at any
 * distance, projects inside a circle of this radius** — the circle is an honest
 * envelope of the zone rather than a decorative ring. (Sanity check: at
 * `βₑ = π/2` the camera looks straight down the nose, `tanφ` collapses to `tanθ`,
 * and the circle is the plain perspective projection of the cone.)
 *
 * A cone wider than the camera's field of view genuinely does not fit on screen
 * (60° of cone against ~60° of FOV), so the result is clamped to
 * `maxRadiusFraction` of the viewport's short side and flagged — the widget
 * marks a clamped reticle so the ring is never read as "the zone ends here".
 */
export function reticleRadiusPx(
  coneDeg: number,
  view: CameraView,
  viewport: Viewport,
  reticle: Pick<ReticleLayout, "maxRadiusFraction">,
  shipPitchRad = 0,
): ReticleSize {
  const shortSide = Math.min(viewport.width, viewport.height);
  const maxRadius = (shortSide / 2) * reticle.maxRadiusFraction;
  const halfCone = (coneDeg * Math.PI) / 360;
  const tanHalfFov = Math.tan(view.fovRad / 2);
  if (!(halfCone > 0) || !(tanHalfFov > 0) || viewport.height <= 0) {
    return { radiusPx: 0, clamped: false };
  }
  // A cone at/over 180° (or a rig looking at the cone from the side or behind)
  // has no finite envelope.
  const betaEff = view.betaRad - shipPitchRad;
  const sinBeta = Math.sin(betaEff);
  const axisOffset = Math.abs(Math.PI / 2 - betaEff);
  const farEdgeAngle = axisOffset + halfCone;
  if (farEdgeAngle >= Math.PI / 2 - 1e-4 || sinBeta <= 1e-4) {
    return { radiusPx: maxRadius, clamped: true };
  }

  // The far cone edge is halfCone farther from the view axis than the cone
  // axis itself. Adding the angles includes the cross-term omitted by combining
  // their tangents in quadrature.
  const tanPhi = Math.tan(farEdgeAngle);
  const honest = ((viewport.height / 2) * tanPhi) / tanHalfFov;
  return honest > maxRadius ? { radiusPx: maxRadius, clamped: true } : { radiusPx: honest, clamped: false };
}

/**
 * A world point run through the 3D layer's projection (`FlightHudBinding`).
 *
 * `behind` is not a synonym for "invisible": a point behind the camera still
 * yields usable numbers, because the projection divides by a negative `w` and
 * comes back MIRRORED through the screen centre. The lock bracket treats that as
 * "hide", but the off-screen arrows need it — mirroring is exactly the extra
 * information that says which way to point (see {@link offScreenArrowPlacement}).
 */
export interface ProjectedPoint {
  x: number;
  y: number;
  behind: boolean;
}

/** Where one off-screen arrow goes: HUD-root CSS px + its glyph rotation. */
export interface ArrowPlacement {
  x: number;
  y: number;
  /** Radians; 0 points along +x (screen right), growing clockwise on screen. */
  rotationRad: number;
}

/**
 * Place an off-screen enemy's arrow (BUBBLE.md §C). Returns **false** when the
 * enemy needs no arrow — it is on screen, inside `safeMarginPx` of the edges,
 * and in front of the camera — in which case `out` is untouched.
 *
 * The track is an ELLIPSE inset from the viewport edges (`insetXPx`/`insetYPx`),
 * not a rectangle: a rectangle's corners make an arrow jump as the bearing
 * sweeps past 45°, and an ellipse inscribed in the safe rect is the shape whose
 * radius varies smoothly with the angle. For a direction `(c, s)` the point on
 * the ellipse is `t·(c, s)` with `t = 1 / hypot(c/rx, s/ry)`, which is the
 * positive root of `(t·c/rx)² + (t·s/ry)² = 1`.
 *
 * With `ringRadiusPx` authored the track is instead a CIRCLE of that radius
 * about the screen centre (shifted by `ringOffsetYPx`), sized by the shipped
 * theme to sit in the interior of the hull/shield vital arcs — off-screen
 * contacts then read right around the ship instead of at the viewport rim. The
 * bearing math is identical; only the parked distance changes, clamped to the
 * edge ellipse so a viewport smaller than the ring never pushes arrows off
 * screen.
 *
 * **Behind-camera flip.** The projection mirrors a point behind the camera
 * through the screen centre, so the raw direction points *away* from the enemy;
 * negating it restores the true bearing. An enemy dead astern projects onto the
 * centre itself and has no bearing at all — that is the one degenerate case, and
 * it resolves to straight DOWN the screen, which reads as "behind you" and is
 * stable rather than flickering between opposite edges.
 *
 * Allocation-free: the result is written into the caller's `out`.
 */
export function offScreenArrowPlacement(
  point: ProjectedPoint,
  viewport: Viewport,
  arrows: ArrowTrack,
  out: ArrowPlacement,
): boolean {
  const width = viewport.width;
  const height = viewport.height;
  if (width <= 0 || height <= 0) return false;

  const margin = arrows.safeMarginPx;
  const inside =
    point.x >= margin && point.x <= width - margin && point.y >= margin && point.y <= height - margin;
  if (!point.behind && inside) return false;

  const cx = width / 2;
  const cy = height / 2;
  // Behind the camera the projection is mirrored through the centre, so the
  // vector to the projected point is the OPPOSITE of the bearing to the ship.
  const sign = point.behind ? -1 : 1;
  let dx = (point.x - cx) * sign;
  let dy = (point.y - cy) * sign;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    // Dead astern: no screen-space bearing exists. Point down.
    dx = 0;
    dy = 1;
  } else {
    dx /= len;
    dy /= len;
  }

  // The ellipse can never be inverted by a fat inset on a small viewport.
  const rx = Math.max(1, cx - arrows.insetXPx);
  const ry = Math.max(1, cy - arrows.insetYPx);
  const tEdge = 1 / Math.hypot(dx / rx, dy / ry);
  if (arrows.ringRadiusPx !== null) {
    const t = Math.min(arrows.ringRadiusPx, tEdge);
    out.x = cx + dx * t;
    out.y = cy + arrows.ringOffsetYPx + dy * t;
    out.rotationRad = Math.atan2(dy, dx);
    return true;
  }
  out.x = cx + dx * tEdge;
  out.y = cy + dy * tEdge;
  out.rotationRad = Math.atan2(dy, dx);
  return true;
}

/**
 * Distance fade for one arrow (BUBBLE.md §C): fully opaque at or inside
 * `fadeNearUnits`, `minOpacity` at or beyond `fadeFarUnits`, linear between. A
 * `fadeFarUnits` that does not exceed `fadeNearUnits` disables the fade rather
 * than dividing by zero — the same "content can't break the HUD" rule the rest
 * of the layout follows.
 */
export function arrowOpacity(distanceUnits: number, arrows: EnemyArrowsLayout): number {
  const near = arrows.fadeNearUnits;
  const far = arrows.fadeFarUnits;
  if (!(far > near)) return 1;
  if (distanceUnits <= near) return 1;
  if (distanceUnits >= far) return arrows.minOpacity;
  const t = (distanceUnits - near) / (far - near);
  return 1 + (arrows.minOpacity - 1) * t;
}

/**
 * Minimum interval between two flight orders: the theme's floor, raised if it
 * would spend more than {@link FLIGHT_ORDER_BUDGET_SHARE} of the server's
 * `tuning.maxOrdersPerSec`. `undefined`/non-positive caps mean "no server cap
 * known", so the theme value stands.
 */
export function orderMinIntervalMs(layout: FlightHudLayout, maxOrdersPerSec: number | undefined): number {
  const themeFloor = Math.max(0, layout.orders.minIntervalMs);
  if (!maxOrdersPerSec || maxOrdersPerSec <= 0) return themeFloor;
  const budgetFloor = 1000 / (maxOrdersPerSec * FLIGHT_ORDER_BUDGET_SHARE);
  return Math.max(themeFloor, budgetFloor);
}

/** CSS custom properties the HUD root carries for the flight controls. */
export function flightCssVars(layout: FlightHudLayout): Record<string, string> {
  return {
    "--hud-stick-x": `${layout.stick.xPx}px`,
    "--hud-stick-y": `${layout.stick.yPx}px`,
    "--hud-stick-radius": `${layout.stick.radiusPx}px`,
    "--hud-stick-thumb-radius": `${layout.stick.thumbRadiusPx}px`,
    "--hud-module-fill-pct": `${layout.modules.fillOpacity * 100}%`,
    "--hud-module-inner-border-pct": `${layout.modules.innerBorderOpacity * 100}%`,
    "--hud-action-ring-stroke": `${layout.modules.ringStrokePx}px`,
    "--hud-action-ring-tick-gap": `${layout.modules.ringTickGapDeg}deg`,
    "--hud-module-boost-color": layout.modules.boostColor,
    "--hud-reticle-stroke": `${layout.reticle.strokePx}px`,
    "--hud-reticle-ring-stroke": `${layout.reticle.ringStrokePx}px`,
    "--hud-enemy-arrow-size": `${layout.enemyArrows.sizePx}px`,
  };
}
