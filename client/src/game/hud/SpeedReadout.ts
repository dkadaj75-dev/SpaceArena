import type { ShipSnapshot } from "@space-arena/shared";
import type { FlightHudLayout } from "./flightHudLayout.js";

const UPDATE_INTERVAL_MS = 100;

/** Clamp and round a world-space distance for compact HUD presentation. */
export function roundedHudMeters(distanceM: number): number {
  return Number.isFinite(distanceM) ? Math.max(0, Math.round(distanceM)) : 0;
}

/** Shared distance label format for arrows and the target bracket. */
export function formatHudDistance(distanceM: number): string {
  return `${roundedHudMeters(distanceM)}m`;
}

/**
 * Authoritative 3D speed of one ship, in world units per second.
 *
 * Reads the snapshot's REPLICATED velocity — the sim's own value, not an
 * estimate. `0` for a ship whose sample carries none (a pre-velocity server, a
 * genuinely stationary hull), which is the same number the differencing this
 * replaced produced for a hull that was not moving.
 */
export function snapshotSpeedMps(ship: ShipSnapshot): number {
  const v = ship.velocity;
  if (!v) return 0;
  const speed = Math.hypot(v.x, v.y, v.z);
  return Number.isFinite(speed) ? speed : 0;
}

/**
 * How fast she is really going, small and under the ship.
 *
 * It reads the snapshot's own velocity. It once timed the drawn position instead, and
 * online that wandered with every correction the server made to the prediction.
 */
export class SpeedReadout {
  private readonly value: HTMLDivElement;
  private lastUpdateMs = Number.NEGATIVE_INFINITY;
  private lastSpeedMps = Number.NaN;
  /** Display-only unit→metre factor (theme.hud.metersPerUnit). */
  private metersPerUnit = 1;

  constructor(root: HTMLElement) {
    this.value = document.createElement("div");
    this.value.className = "hud-speed";
    this.value.textContent = "0 m/s";
    root.appendChild(this.value);
  }

  applyLayout(layout: Pick<FlightHudLayout, "metersPerUnit">): void {
    this.metersPerUnit = layout.metersPerUnit;
  }

  /** `nowMs` only paces the display: a digit that changes 60 times a second cannot be read. */
  update(ship: ShipSnapshot, nowMs: number): void {
    if (nowMs - this.lastUpdateMs < UPDATE_INTERVAL_MS) return;
    this.lastUpdateMs = nowMs;
    const speedMps = Math.max(0, Math.round(snapshotSpeedMps(ship) * this.metersPerUnit));
    if (speedMps === this.lastSpeedMps) return;
    this.lastSpeedMps = speedMps;
    this.value.textContent = `${speedMps} m/s`;
  }

  dispose(): void {
    this.value.remove();
  }
}
