/**
 * Marks a HUD element as a control: a finger that lands on it is using it, and must
 * not also steer the ship. Doubles as the hook the styles and the tests query.
 */
export const HUD_CONTROL_ATTR = "data-hud-control";

export function startsOnHudControl(target: Element): boolean {
  return target.closest(`[${HUD_CONTROL_ATTR}]`) !== null;
}
