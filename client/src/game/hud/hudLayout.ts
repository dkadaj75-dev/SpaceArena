import type {
  HudOrientationConfig,
  HudStyleConfig,
  RadarConfig,
  ThemeConfig,
  VitalArcsConfig,
} from "@space-arena/shared";

/**
 * Pure layout math for the DOM HUD (5.4 / 5.5).
 *
 * Everything here is a plain function of `theme.json` + the viewport size, so
 * the portrait/landscape switch and the HUD scale factor are unit-testable without
 * a browser — and so *nothing* layout-related has to be hardcoded in CSS. The flight
 * controls have their own, in {@link import("./flightHudLayout.js")}.
 */

export type Orientation = "portrait" | "landscape";

export interface Viewport {
  width: number;
  height: number;
}

export interface HudLayout {
  orientation: Orientation;
  viewport: Viewport;
  scale: number;
  safeAreaInsetPx: number;
  minimapSizePx: number;
  minimapRangeUnits: number | undefined;
  radar: RadarLayout;
  vitalArcs: VitalArcsLayout;
  notificationMaxVisible: number;
  /** Look-only frame knobs (chamfer / glow / panel fill), shared by every widget. */
  style: HudStyleLayout;
}

export interface RadarLayout {
  sizePx: number;
  rangeUnits: number | undefined;
  elevationDeg: number;
  altitudeScale: number;
  altitudeStemMaxPx: number;
  contactSizePx: number;
  gridOpacity: number;
}

export interface VitalArcsLayout {
  enabled: boolean;
  radiusPx: number;
  strokePx: number;
  arcDeg: number;
  /**
   * Horizontal separation added between the two arcs — each slides half of this
   * away from the viewport centre, so the curvature stays whatever `radiusPx`
   * authored. See `vitalArcsSchema.gapPx` for why this is not folded into the
   * radius.
   */
  gapPx: number;
  offsetYPx: number;
  opacity: number;
  trackOpacity: number;
}

/**
 * Resolved `theme.hud.style`. Purely presentational, and deliberately NOT scaled
 * by `hud.scale`: a chamfer or a glow that grew with the HUD scale would read as
 * a different design rather than the same design at a different size. The one
 * exception is {@link HudStyleLayout.chamferPx}, which IS scaled — it is a
 * corner cut measured against control edges that do scale.
 */
export interface HudStyleLayout {
  chamferPx: number;
  glow: number;
  panelOpacity: number;
  tickOpacity: number;
  blurPx: number;
}

/** Fallbacks for a theme that omits a field (or is missing entirely). */
export const HUD_DEFAULTS = {
  scale: 1,
  safeAreaInsetPx: 12,
  minimapSizePx: 128,
  radar: {
    sizePx: 128,
    rangeUnits: undefined,
    elevationDeg: 30,
    altitudeScale: 0.65,
    altitudeStemMaxPx: 20,
    contactSizePx: 3.5,
    gridOpacity: 0.22,
  },
  vitalArcs: {
    enabled: false,
    radiusPx: 142,
    strokePx: 6,
    // A quarter-ish of a circle each, held well apart (owner 2026-08-22). The
    // pair used to be near-semicircles almost touching at the top and bottom of
    // the screen, which read as one closed ring around the ship rather than two
    // separate readouts flanking it.
    arcDeg: 100,
    gapPx: 48,
    offsetYPx: 10,
    opacity: 0.68,
    trackOpacity: 0.16,
  },
  style: {
    chamferPx: 8,
    glow: 0.55,
    panelOpacity: 0.58,
    tickOpacity: 0.34,
    blurPx: 6,
  },
  notificationMaxVisible: 3,
} as const satisfies Omit<HudLayout, "orientation" | "viewport" | "minimapRangeUnits">;

/** A viewport taller than it is wide is portrait; square counts as portrait. */
export function orientationOf(viewport: Viewport): Orientation {
  return viewport.width > viewport.height ? "landscape" : "portrait";
}

function mergeRadar(base: RadarConfig | undefined, over: RadarConfig | undefined): RadarConfig {
  return { ...(base ?? {}), ...stripUndefined(over ?? {}) };
}

function mergeVitalArcs(base: VitalArcsConfig | undefined, over: VitalArcsConfig | undefined): VitalArcsConfig {
  return { ...(base ?? {}), ...stripUndefined(over ?? {}) };
}

function stripUndefined<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (v !== undefined) out[key] = v;
  return out as T;
}

/**
 * Resolves the theme's base `hud` block, layers the matching orientation
 * override on top, then applies `scale` to every control dimension (the root
 * font-size is scaled in CSS by the same factor). Safe-area insets are NOT
 * scaled — they are edge margins, not controls.
 */
export function resolveHudLayout(theme: ThemeConfig | undefined, viewport: Viewport): HudLayout {
  const orientation = orientationOf(viewport);
  const hud = theme?.hud;
  const override: HudOrientationConfig = (orientation === "landscape" ? hud?.landscape : hud?.portrait) ?? {};

  const scale = override.scale ?? hud?.scale ?? HUD_DEFAULTS.scale;
  const rawRadar = mergeRadar(hud?.radar, override.radar);
  const rawVitalArcs = mergeVitalArcs(hud?.vitalArcs, override.vitalArcs);

  return {
    orientation,
    viewport,
    scale,
    safeAreaInsetPx: override.safeAreaInsetPx ?? hud?.safeAreaInsetPx ?? HUD_DEFAULTS.safeAreaInsetPx,
    minimapSizePx:
      (rawRadar.sizePx ?? override.minimapSizePx ?? hud?.minimapSizePx ?? HUD_DEFAULTS.minimapSizePx) * scale,
    minimapRangeUnits: rawRadar.rangeUnits ?? hud?.minimapRangeUnits,
    radar: {
      sizePx:
        (rawRadar.sizePx ?? override.minimapSizePx ?? hud?.minimapSizePx ?? HUD_DEFAULTS.radar.sizePx) * scale,
      rangeUnits: rawRadar.rangeUnits ?? hud?.minimapRangeUnits,
      elevationDeg: rawRadar.elevationDeg ?? HUD_DEFAULTS.radar.elevationDeg,
      altitudeScale: rawRadar.altitudeScale ?? HUD_DEFAULTS.radar.altitudeScale,
      altitudeStemMaxPx:
        (rawRadar.altitudeStemMaxPx ??
          override.minimapAltitudeTickPx ??
          hud?.minimapAltitudeTickPx ??
          HUD_DEFAULTS.radar.altitudeStemMaxPx) * scale,
      contactSizePx: (rawRadar.contactSizePx ?? HUD_DEFAULTS.radar.contactSizePx) * scale,
      gridOpacity: rawRadar.gridOpacity ?? HUD_DEFAULTS.radar.gridOpacity,
    },
    vitalArcs: {
      enabled: rawVitalArcs.enabled ?? HUD_DEFAULTS.vitalArcs.enabled,
      radiusPx: (rawVitalArcs.radiusPx ?? HUD_DEFAULTS.vitalArcs.radiusPx) * scale,
      strokePx: (rawVitalArcs.strokePx ?? HUD_DEFAULTS.vitalArcs.strokePx) * scale,
      // An angle, so it is NOT scaled — the arcs keep their shape at every HUD
      // scale, only their size changes.
      arcDeg: rawVitalArcs.arcDeg ?? HUD_DEFAULTS.vitalArcs.arcDeg,
      gapPx: (rawVitalArcs.gapPx ?? HUD_DEFAULTS.vitalArcs.gapPx) * scale,
      offsetYPx: (rawVitalArcs.offsetYPx ?? HUD_DEFAULTS.vitalArcs.offsetYPx) * scale,
      opacity: rawVitalArcs.opacity ?? HUD_DEFAULTS.vitalArcs.opacity,
      trackOpacity: rawVitalArcs.trackOpacity ?? HUD_DEFAULTS.vitalArcs.trackOpacity,
    },
    style: resolveHudStyle(hud?.style, scale),
    notificationMaxVisible: hud?.notificationMaxVisible ?? HUD_DEFAULTS.notificationMaxVisible,
  };
}

/**
 * Resolve the look block. There is no orientation override for it on purpose:
 * the shape language should not change when a phone is rotated, only the sizes
 * around it — and those are already per-orientation.
 */
function resolveHudStyle(style: HudStyleConfig | undefined, scale: number): HudStyleLayout {
  const d = HUD_DEFAULTS.style;
  return {
    chamferPx: (style?.chamferPx ?? d.chamferPx) * scale,
    glow: style?.glow ?? d.glow,
    panelOpacity: style?.panelOpacity ?? d.panelOpacity,
    tickOpacity: style?.tickOpacity ?? d.tickOpacity,
    blurPx: style?.blurPx ?? d.blurPx,
  };
}

/** CSS custom properties the HUD root carries for the current layout. */
export function hudCssVars(layout: HudLayout): Record<string, string> {
  // How far from the middle of the screen the arcs end: the speed stands at the left one.
  const halfArc = (layout.vitalArcs.arcDeg * Math.PI) / 360;
  return {
    "--hud-scale": String(layout.scale),
    "--hud-safe-inset": `${layout.safeAreaInsetPx}px`,
    "--hud-minimap-size": `${layout.minimapSizePx}px`,
    "--hud-radar-size": `${layout.radar.sizePx}px`,
    "--hud-chamfer": `${layout.style.chamferPx}px`,
    "--hud-glow": String(layout.style.glow),
    // Emitted as a ready-made percentage as well as a number: `color-mix()`
    // wants a <percentage> and not every engine accepts a calc() there, so the
    // panel-fill mix reads the pre-formatted one.
    "--hud-panel-opacity": String(layout.style.panelOpacity),
    "--hud-panel-pct": `${Math.round(layout.style.panelOpacity * 1000) / 10}%`,
    "--hud-tick-opacity": String(layout.style.tickOpacity),
    "--hud-blur": `${layout.style.blurPx}px`,
    "--hud-vital-end-x": `${layout.vitalArcs.gapPx / 2 + layout.vitalArcs.radiusPx * Math.cos(halfArc)}px`,
    "--hud-vital-end-y": `${layout.vitalArcs.offsetYPx + layout.vitalArcs.radiusPx * Math.sin(halfArc)}px`,
  };
}
