import type { ShipConfig } from "../schemas/index.js";
import type { ConfigService } from "./ConfigService.js";

/** Every hull a player can own and fly: all of them but a mission's own enemies (`playable: false`). */
export function playerShips(configs: Pick<ConfigService, "getAll">): ShipConfig[] {
  return configs.getAll<ShipConfig>("ship").filter((ship) => ship.playable !== false);
}

/** The hull `id` names, if a player may fly it. */
export function playerShip(configs: Pick<ConfigService, "get">, id: string | null | undefined): ShipConfig | undefined {
  const ship = id ? configs.get<ShipConfig>("ship", id) : undefined;
  return ship?.playable === false ? undefined : ship;
}
