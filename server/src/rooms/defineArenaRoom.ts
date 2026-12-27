import type { Server } from "@colyseus/core";
import { ArenaRoom } from "./ArenaRoom.js";

/**
 * The match room, shared by mode and by whether its players can be told which
 * map it is on (`maps`). A filter field left out of a request matches ANY room,
 * so a client from before the rotation would be let into one it draws the wrong
 * map for: leaving it out is spelled 0.
 */
export function defineArenaRoom(server: Server): void {
  const handler = server.define("arena", ArenaRoom).filterBy(["gamemode", "maps"]);
  const pick = handler.getFilterOptions.bind(handler);
  handler.getFilterOptions = (options) => pick({ ...options, maps: options?.maps ?? 0 });
}
