import { Router } from "express";
import {
  buyShipBodySchema,
  hardpointsOf,
  playerShip,
  playerShips,
  shopTerms,
} from "@space-arena/shared";
import { getConfigService } from "../configService.js";
import { withTransaction } from "../db/index.js";
import { ownedShipsRepo, profilesRepo } from "../db/repos.js";
import { ownedShipIds } from "./ownership.js";
import { asyncHandler, parseBody, requireAuth, sendError, type AuthedRequest } from "./http.js";

export function createShipsRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  // GET /api/ships — every ship a player can fly.
  router.get(
    "/",
    asyncHandler(async (_req: AuthedRequest, res) => {
      const configs = getConfigService();
      const ships = playerShips(configs).map((ship) => ({
        id: ship.id,
        name: ship.name,
        class: ship.class,
        // Ordered hardpoint list derived from the socket graph (id + accepts,
        // matching the pre-socket API shape). Emitter sockets are visual-only.
        hardpoints: hardpointsOf(ship).map((h) => ({ id: h.id, accepts: h.accepts })),
        // Full socket graph (transforms + kinds) for the 3D hangar preview / editor.
        sockets: ship.sockets,
      }));
      res.json({ ships });
    }),
  );

  // POST /api/ships/buy { shipId } — spend credits to own a hull.
  router.post(
    "/buy",
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = parseBody(res, buyShipBodySchema, req.body);
      if (!body) return;
      const configs = getConfigService();
      const ship = playerShip(configs, body.shipId);
      if (!ship) {
        sendError(res, 404, "unknown-ship", `unknown ship: ${body.shipId}`);
        return;
      }
      const profile = profilesRepo.byUser(req.userId!)!;
      // Idempotent: a second buy is the state the caller asked for, so it is a
      // success with an unchanged balance — never a second debit.
      if (ownedShipIds(configs, req.userId!).has(ship.id)) {
        res.json({ shipId: ship.id, credits: profile.credits });
        return;
      }
      const { price } = shopTerms(configs, ship);
      // Atomic: guarded debit + grant in one transaction; the funds check IS the
      // conditional UPDATE, so concurrent buys cannot overspend.
      const credits = withTransaction(() => {
        if (!profilesRepo.tryDebit(req.userId!, price)) return null;
        ownedShipsRepo.grant(req.userId!, ship.id);
        return profilesRepo.byUser(req.userId!)!.credits;
      });
      if (credits === null) {
        sendError(res, 409, "insufficient-credits", `need ${price} credits, have ${profile.credits}`);
        return;
      }
      res.json({ shipId: ship.id, credits });
    }),
  );

  return router;
}
