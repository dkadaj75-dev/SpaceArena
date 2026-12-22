import type { EntityId, ShipSnapshot, Snapshot } from "@space-arena/shared";

/**
 * The one "which ship is this id" lookup on the client.
 *
 * An indexed scan rather than `Array.find`: most callers sit on per-frame paths
 * (HUD, views, camera, prediction) and a predicate closure per call is an
 * allocation per ship per frame that buys nothing.
 */
export function findShip(snapshot: Pick<Snapshot, "ships">, id: EntityId): ShipSnapshot | undefined {
  const ships = snapshot.ships;
  for (let i = 0; i < ships.length; i++) if (ships[i]!.id === id) return ships[i];
  return undefined;
}
