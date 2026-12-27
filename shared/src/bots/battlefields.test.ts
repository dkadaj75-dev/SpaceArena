import { beforeAll, describe, expect, it } from "vitest";
import { decodeFloat32Array } from "../collision/base64.js";
import { StaticWorld } from "../collision/staticWorld.js";
import type { ConfigService } from "../core/ConfigService.js";
import type { ArenaConfig, BotprofileConfig, GamemodeConfig, PropConfig, ShipConfig } from "../schemas/index.js";
import { ArenaSimulation } from "../sim/ArenaSimulation.js";
import { deckPose, fromDeck, newDeckPose } from "../sim/carriers.js";
import { deriveRng } from "../sim/rng.js";
import { loadTestConfigs } from "../sim/testutil.js";
import type { SimEvent } from "../sim/events.js";
import { BotDriver } from "./BotDriver.js";
import { visualRadiusOf } from "./createBotDriver.js";
import { clearRoleAllocationCache } from "./roleAllocator.js";

/** The team maps over Mars and Europa, flown by bots. */
const DT = 1 / 30;
const TDM = "gamemode.practice-bots-5v5";
const CTF = "gamemode.practice-ctf-5v5";

let configs: ConfigService;
beforeAll(async () => {
  configs = await loadTestConfigs();
});

function play(arenaId: string, modeId: string, seed: number, seconds: number): { sim: ArenaSimulation; events: SimEvent[] } {
  clearRoleAllocationCache();
  const sim = new ArenaSimulation(configs, arenaId, modeId, seed);
  const mode = configs.get<GamemodeConfig>("gamemode", modeId)!;
  const ship = configs.get<ShipConfig>("ship", mode.bots!.defaultShip ?? "ship.interceptor")!;
  const profiles = ["bot.flagrunner", "bot.aggressive", "bot.cautious", "bot.rookie"].map((id) => configs.get<BotprofileConfig>("botprofile", id)!);
  const drivers = Array.from({ length: 10 }, (_, i) => {
    const id = sim.spawnPlayer(ship.id, ship.defaultFitting, i % 2);
    return { id, driver: new BotDriver({
      entityId: id, profile: profiles[(i >> 1) % 4]!, configs, rng: deriveRng(seed, id), arenaBounds: sim.world.arena.bounds,
      staticWorld: sim.world.staticWorld, ...(sim.world.carriers && { carriers: sim.world.carriers }), navRoute: sim.world.navRoute, visualRadius: visualRadiusOf(ship),
    }) };
  });
  const events: SimEvent[] = [];
  for (let tick = 0; tick < seconds / DT && !sim.isEnded; tick++) {
    const snapshot = sim.snapshot();
    for (const { id, driver } of drivers) if (sim.hasShip(id)) for (const order of driver.update(snapshot, tick * DT * 1000)) sim.applyOrder(id, order);
    sim.tick(DT);
    events.push(...sim.getEvents());
  }
  return { sim, events };
}

describe("team maps over Mars and Europa", () => {
  it.each(["arena.valles-skies", "arena.conamara-skies"])("%s: its carriers fly clear of the ground all the way round", (arenaId) => {
    const { world } = new ArenaSimulation(configs, arenaId, TDM, 1);
    const rules = world.carrierRules!;
    const { bounds } = world.arena;
    if (bounds.shape !== "box") throw new Error("a box");
    const hull = decodeFloat32Array(configs.get<PropConfig>("prop", rules.props[0]!)!.collision!.positions);
    const deck = newDeckPose();
    // The map alone, without the carriers.
    const ground = new StaticWorld(configs.get<ArenaConfig>("arena", arenaId)!.propPlacements ?? [], (id) => configs.get<PropConfig>("prop", id)!);
    for (let step = 0; step < 48; step++) {
      deckPose(rules, 0, (step / 48) * rules.lapSec, deck);
      for (let i = 0; i < hull.length; i += 9) {
        const at = fromDeck(deck, { x: hull[i]!, y: hull[i + 1]!, z: hull[i + 2]! });
        expect(Math.abs(at.x), `step ${step}`).toBeLessThan(bounds.width / 2);
        expect(Math.abs(at.z), `step ${step}`).toBeLessThan(bounds.height / 2);
        expect(at.y).toBeLessThan(bounds.ceilingY);
        expect(ground.raycast({ ...at, y: bounds.ceilingY }, { ...at, y: at.y - 6 }), `step ${step}`).toBeNull();
      }
    }
  });

  it.each(["arena.valles-skies", "arena.conamara-skies"])("%s: bots launch, find each other and fight", (arenaId) => {
    const deaths = play(arenaId, TDM, 7, 120).events.filter((event) => event.type === "entityDestroyed" && !event.isAsteroid);
    const crashes = deaths.filter((event) => event.type === "entityDestroyed" && event.killerId === null);
    expect(deaths.length).toBeGreaterThan(10);
    expect(crashes.length).toBeLessThan(deaths.length * 0.1);
  });

  it.each(["arena.valles-bastion", "arena.conamara-bastion"])("%s: bots of both teams reach the other's flag", (arenaId) => {
    const takers = new Set<number>();
    let kills = 0, crashes = 0;
    for (const seed of [7, 8]) {
      for (const event of play(arenaId, CTF, seed, 360).events) {
        if (event.type === "flagTaken") takers.add(event.carrierTeam);
        if (event.type !== "entityDestroyed" || event.isAsteroid) continue;
        kills++;
        if (event.killerId === null) crashes++;
      }
    }
    expect(takers).toEqual(new Set([0, 1]));
    expect(crashes).toBeLessThan(kills * 0.1);
  });
});
