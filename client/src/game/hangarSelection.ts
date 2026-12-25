import { STARTER_SHIP_ID } from "./offlineOwnership.js";

/**
 * What the pilot flies: the MAIN ship and its loadout, as this browser last left
 * them. A match reads it on the way in, so it lives apart from the hangar screen,
 * whose code is only fetched when somebody opens the hangar.
 *
 * Browsing the hangar does not touch it. It changes when the pilot sets a new
 * main ship, or edits the fit of the one that already is.
 */

const LS_SHIP = "hangar.shipId";
/** The main ship's modules in hardpoint order: what an offline match spawns from. */
const LS_MODULES = "hangar.moduleIds";

export interface HangarSelection {
  shipId: string | null;
  /**
   * Modules in hardpoint order (`null` = empty socket), or null when unknown.
   * Offline matches spawn from it. An online match sends no loadout: the server
   * looks it up for the signed-in pilot, whose ownership it has to check anyway.
   */
  moduleIds: (string | null)[] | null;
}

export function mainShipId(): string | null {
  return localStorage.getItem(LS_SHIP);
}

/**
 * What to launch with. Falls back to the starter ship, so a pilot who has never
 * opened the hangar still flies a real one.
 */
export function loadHangarSelection(): HangarSelection {
  const shipId = mainShipId() ?? STARTER_SHIP_ID;
  return { shipId, moduleIds: cachedModules(shipId) };
}

export function saveMainLoadout(shipId: string, moduleIds: readonly (string | null)[]): void {
  localStorage.setItem(LS_SHIP, shipId);
  // Stored WITH its ship: another ship's would not fit this one.
  localStorage.setItem(LS_MODULES, JSON.stringify({ shipId, moduleIds }));
}

/** Point at a main ship without a loadout yet: it flies its stock fit. */
export function setMainShipId(shipId: string): void {
  localStorage.setItem(LS_SHIP, shipId);
}

/** A stored object, if it is readable and belongs to `shipId`. Damaged storage must never stop a match. */
function storedFor<T>(key: string, shipId: string): T | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null") as ({ shipId?: string } & T) | null;
    return parsed?.shipId === shipId ? parsed : null;
  } catch {
    return null;
  }
}

function cachedModules(shipId: string): (string | null)[] | null {
  const ids = storedFor<{ moduleIds?: unknown }>(LS_MODULES, shipId)?.moduleIds;
  if (!Array.isArray(ids)) return null;
  return ids.map((id) => (typeof id === "string" && id.length > 0 ? id : null));
}
