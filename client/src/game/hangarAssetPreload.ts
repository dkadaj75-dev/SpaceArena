import { playerShips, type ConfigService, type ShipConfig } from "@space-arena/shared";
import type { ModelLoadJob } from "../core/modelLoadQueue.js";

const hullJobs = (ships: readonly (ShipConfig | undefined)[]): ModelLoadJob[] =>
  ships.flatMap((ship) => (ship?.render.model ? [{ id: ship.id, render: ship.render }] : []));

/** The hulls this pilot owns, which the hangar shows first. Fitted modules load with the ship that carries them. */
export function hangarPriorityJobs(configs: ConfigService, ownedShipIds: ReadonlySet<string>): ModelLoadJob[] {
  return hullJobs([...ownedShipIds].map((id) => configs.get<ShipConfig>("ship", id)));
}

/** Locked/shop hulls use the same deduplicating background queue. */
export function allHangarShipJobs(configs: ConfigService): ModelLoadJob[] {
  return hullJobs(playerShips(configs));
}
