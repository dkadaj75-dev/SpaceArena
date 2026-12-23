import { describe, expect, it } from "vitest";
import type { ShipConfig } from "../schemas/index.js";
import type { ConfigService } from "./ConfigService.js";
import { playerShip, playerShips } from "./playerShips.js";

const fleet = [{ id: "ship.dart" }, { id: "ship.raider", playable: false }, { id: "ship.hauler", playable: true }] as ShipConfig[];
const configs = {
  getAll: () => fleet,
  get: (_type: string, id: string) => fleet.find((ship) => ship.id === id),
} as unknown as Pick<ConfigService, "get" | "getAll">;

describe("the ships a player can fly", () => {
  it("lists every hull but a mission's own enemies", () => {
    expect(playerShips(configs).map((ship) => ship.id)).toEqual(["ship.dart", "ship.hauler"]);
  });

  it("looks one up by id, and does not find what a player may not have", () => {
    expect(playerShip(configs, "ship.dart")?.id).toBe("ship.dart");
    for (const id of ["ship.raider", "ship.unknown", "", null, undefined]) expect(playerShip(configs, id)).toBeUndefined();
  });
});
