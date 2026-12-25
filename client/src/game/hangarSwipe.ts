/**
 * Swipe to change ship (owner 2026-07-31).
 *
 * The hangar's stage shares its pointer with the camera, so this is strict: only
 * a fast, decidedly HORIZONTAL drag counts. Anything slower, shorter or slanted is
 * the pilot turning the ship around, who must never end up looking at another one.
 */

export interface SwipePoint {
  x: number;
  y: number;
  /** Milliseconds on any clock: only differences are used. */
  t: number;
}

/** Shortest travel in CSS pixels, how much more across than up or down, and the longest it may take. */
const MIN_TRAVEL_PX = 64;
const ACROSS_RATIO = 1.8;
const MAX_MS = 700;

/** `1` for the next ship, `-1` for the previous one, `0` for no swipe. Dragging LEFT pulls the next ship in. */
export function classifySwipe(start: SwipePoint, end: SwipePoint): -1 | 0 | 1 {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dt = end.t - start.t;
  if (dt < 0 || dt > MAX_MS) return 0;
  if (Math.abs(dx) < MIN_TRAVEL_PX || Math.abs(dx) < Math.abs(dy) * ACROSS_RATIO) return 0;
  return dx < 0 ? 1 : -1;
}
