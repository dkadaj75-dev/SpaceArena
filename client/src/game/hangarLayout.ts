/** How the hangar shares the screen between the ship and the panel, and where the camera stands to show the ship. */

/** A camera viewport: normalised, with the origin at the BOTTOM left. */
export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HangarSplit {
  /** Ship on the left and panel on the right; otherwise ship on top and panel underneath. */
  landscape: boolean;
  /** How much of the split side the panel takes, in CSS pixels. */
  panelPx: number;
  /** The rest of the screen, which is what the camera draws into. */
  stage: ViewportRect;
}

const PANEL_SHARE = 0.385;
const PANEL_MIN_PX = 300;
const PANEL_MAX_PX = 480;
/** Never more than this, however small the screen: the ship is what the hangar is for. */
const PANEL_MAX_SHARE = 0.6;
const PANEL_SHARE_STACKED = 0.54;

export function hangarSplit(width: number, height: number): HangarSplit {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  if (w > h) {
    const panelPx = Math.min(w * PANEL_MAX_SHARE, Math.max(PANEL_MIN_PX, Math.min(PANEL_MAX_PX, w * PANEL_SHARE)));
    return { landscape: true, panelPx, stage: { x: 0, y: 0, width: 1 - panelPx / w, height: 1 } };
  }
  const panelPx = h * PANEL_SHARE_STACKED;
  return { landscape: false, panelPx, stage: { x: 0, y: panelPx / h, width: 1, height: 1 - panelPx / h } };
}

/** What is drawn over the edges of the ship's window, as shares of its height and width. */
export interface CoveredEdges {
  top: number;
  bottom: number;
  sides: number;
}

/** A point of the ship as the camera sees it: along its right, its up and its line of sight, from the ship's middle. */
export interface SeenPoint {
  right: number;
  up: number;
  ahead: number;
}

/**
 * How far back the camera stands for the ship to fill the free part of its window,
 * and what it looks at: that many units right of and above the ship's middle.
 * Never nearer than `nearest`.
 */
export function frameShip(
  points: readonly SeenPoint[],
  fov: number,
  aspect: number,
  covered: CoveredEdges,
  nearest: number,
): { radius: number; right: number; up: number } {
  // How far the free part of the window reaches from its middle, for each unit of distance.
  const half = Math.tan(Math.min(Math.max(fov, 0.1), 3) / 2);
  const side = half * Math.max(0.1, aspect * (1 - 2 * covered.sides));
  const above = half * Math.max(0.1, 1 - 2 * covered.top);
  const below = half * Math.max(0.1, 1 - 2 * covered.bottom);
  // A point is inside while it lies less than that times its distance off the middle:
  // for each edge, the point that asks for the most is the one that counts.
  const most = (reach: (point: SeenPoint) => number): number => Math.max(...points.map(reach));
  const radius = Math.max(
    nearest,
    0.5,
    // From inside the ship there is nothing to see of it.
    1.1 * most((point) => -point.ahead),
    (most((point) => point.right - side * point.ahead) + most((point) => -point.right - side * point.ahead)) / (2 * side),
    (most((point) => point.up - above * point.ahead) + most((point) => -point.up - below * point.ahead)) / (above + below),
  );
  return {
    radius,
    right: centreOf(points, radius, (point) => point.right, 0),
    up: centreOf(points, radius, (point) => point.up, (above - below) / 2),
  };
}

/** Where to look along one axis for the outermost points to end up equally far from `middle` of the window. */
function centreOf(points: readonly SeenPoint[], radius: number, at: (point: SeenPoint) => number, middle: number): number {
  let look = 0;
  // Which points are outermost can change with where one looks: a few rounds settle it.
  for (let round = 0; round < 8; round++) {
    const seen = points.map((point) => (at(point) - look) / (radius + point.ahead));
    const first = points[seen.indexOf(Math.min(...seen))]!;
    const last = points[seen.indexOf(Math.max(...seen))]!;
    const [a, b] = [1 / (radius + first.ahead), 1 / (radius + last.ahead)];
    look = (at(first) * a + at(last) * b - 2 * middle) / (a + b);
  }
  return look;
}
