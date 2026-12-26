import { beforeAll, describe, expect, it } from "vitest";
import { decodeFloat32Array } from "../collision/base64.js";
import { StaticWorld } from "../collision/staticWorld.js";
import type { ConfigService } from "../core/ConfigService.js";
import { playerShips } from "../core/playerShips.js";
import type { ArenaConfig, AsteroidConfig, GamemodeConfig, ModuleConfig, PropConfig, ShipConfig } from "../schemas/index.js";
import { ArenaSimulation, LAUNCH_RUN_SEC } from "./ArenaSimulation.js";
import { carrierArena, deckPose, fromDeck, newDeckPose, seatOnPad, toDeck } from "./carriers.js";
import { applyDamageToShip } from "./damage.js";
import { INTERCEPTOR_FITTING, loadTestConfigs } from "./testutil.js";

const DT = 1 / 30;
const MODES = ["gamemode.practice-bots", "gamemode.practice-bots-5v5"];
const ARENAS = ["arena.ring-nebula", "arena.parker-point"];

type Spot = { x: number; y: number; z: number };

let configs: ConfigService;
beforeAll(async () => {
  configs = await loadTestConfigs();
});

const stock = (ship: string) => configs.get<ShipConfig>("ship", ship)!.defaultFitting;
const rulesOf = (mode: string) => configs.get<GamemodeConfig>("gamemode", mode)!.carriers!;
const run = (sim: ArenaSimulation, sec: number): void => {
  for (let i = 0; i < Math.round(sec / DT); i++) {
    sim.tick(DT);
    sim.getEvents();
  }
};
/** Where a ship stands on its own team's deck. */
const onDeck = (sim: ArenaSimulation, mode: string, id: number) =>
  toDeck(deckPose(rulesOf(mode), sim.world.teams.get(id)!.team, sim.snapshot().elapsed, newDeckPose()), sim.world.transforms.get(id)!.pos);

describe("team carriers", () => {
  it.each(MODES)("%s: always opposite each other, near the rim and inside it", (mode) => {
    const rules = rulesOf(mode);
    const hull = decodeFloat32Array(configs.get<PropConfig>("prop", rules.props[0]!)!.collision!.positions);
    for (const arenaId of ARENAS) {
      const { bounds } = new ArenaSimulation(configs, arenaId, mode, 1).world.arena;
      if (bounds.shape !== "sphere") throw new Error("a round arena");
      for (const elapsed of [0, 3, 47, 200, 900]) {
        const [ours, theirs] = [0, 1].map((team) => deckPose(rules, team, elapsed, newDeckPose()));
        expect(ours!.x).toBeCloseTo(-theirs!.x, 6);
        expect(ours!.z).toBeCloseTo(-theirs!.z, 6);
        // Each hangar looks across the middle at the other.
        expect(Math.cos(ours!.heading) * theirs!.x + Math.sin(ours!.heading) * theirs!.z).toBeCloseTo(rules.orbitRadius, 6);
        let furthest = 0;
        for (let i = 0; i < hull.length; i += 3) {
          const at = fromDeck(ours!, { x: hull[i]!, y: hull[i + 1]!, z: hull[i + 2]! });
          furthest = Math.max(furthest, Math.hypot(at.x, at.y, at.z));
        }
        expect(furthest).toBeLessThan(bounds.radius);
        expect(furthest).toBeGreaterThan(bounds.radius * 0.85);
      }
    }
    expect(deckPose(rules, 0, rules.lapSec / 4, newDeckPose()).angle).toBeGreaterThan(rules.startAngle + 1);
  });

  it.each(MODES)("%s: too far apart to shoot from one hangar into the other", (mode) => {
    const rules = rulesOf(mode);
    const mouth = configs.get<PropConfig>("prop", rules.props[0]!)!.collision!.bounds.max.z;
    const apart = 2 * (rules.orbitRadius - mouth);
    for (const { id, fire } of configs.getAll<ModuleConfig>("module")) expect(apart, id).toBeGreaterThan(fire?.range ?? 0);
    for (const { id, core } of playerShips(configs)) expect(apart, id).toBeGreaterThan(core.sensors.lockRange);
  });

  it.each(ARENAS)("%s: wider than its map, with that map in the middle", (arenaId) => {
    const map = configs.get<ArenaConfig>("arena", arenaId)!;
    const mode = configs.get<GamemodeConfig>("gamemode", MODES[0]!)!;
    const played = carrierArena(configs, map, mode);
    if (map.bounds.shape !== "sphere" || played.bounds.shape !== "sphere") throw new Error("a round arena");
    const edge = map.bounds.radius;
    expect(played.bounds.radius).toBe(mode.carriers!.arenaRadius);
    expect(played.bounds.radius).toBeGreaterThan(edge * 1.5);
    const count = map.asteroidPlacements.length;
    expect(played.asteroidPlacements.slice(0, count)).toEqual(map.asteroidPlacements);
    const outskirts = played.asteroidPlacements.slice(count);
    expect(outskirts.length).toBeGreaterThan(15);
    for (const { asteroidId, position: { x, y = 0, z }, scale = 1 } of outskirts) {
      const out = Math.hypot(x, y, z);
      expect(out).toBeGreaterThan(edge);
      expect(out + configs.get<AsteroidConfig>("asteroid", asteroidId)!.radius * scale).toBeLessThan(played.bounds.radius);
    }
    // The edge's hexagons keep their size, and a mode without carriers its map.
    expect(played.render!.boundaryShield!.hexDensity / played.bounds.radius).toBeCloseTo(map.render!.boundaryShield!.hexDensity / edge, 1);
    expect(carrierArena(configs, map, configs.get<GamemodeConfig>("gamemode", "gamemode.practice-bots-1v1")!)).toBe(map);
  });

  it.each(MODES)("%s: puts a position that came over the wire back on its pad, and leaves others alone", (mode) => {
    const rules = rulesOf(mode);
    for (const team of [0, 1]) {
      const deck = deckPose(rules, team, 61.3, newDeckPose());
      for (const pad of rules.pads) {
        const exact = fromDeck(deck, pad);
        const sent = { x: Math.round(exact.x * 10) / 10, y: Math.round(exact.y * 10) / 10, z: Math.round(exact.z * 10) / 10 };
        seatOnPad(rules, team, 61.3, sent);
        expect(sent).toEqual(exact);
      }
      const away = fromDeck(deck, { x: rules.pads[0]!.x, y: 2.8, z: 6 });
      const before = { ...away };
      seatOnPad(rules, team, 61.3, away);
      expect(away).toEqual(before);
    }
  });

  it("starts five a side on their own deck, clear of its walls and of each other", () => {
    const mode = MODES[1]!;
    const sim = new ArenaSimulation(configs, ARENAS[0]!, mode, 3);
    const ids = [0, 1].flatMap((team) => Array.from({ length: 5 }, () => sim.spawnPlayer("ship.brawler", stock("ship.brawler"), team)));
    const stands = new Set(ids.map((id) => {
      const at = onDeck(sim, mode, id);
      expect(sim.world.staticWorld.sphereContact(sim.world.transforms.get(id)!.pos, sim.world.colliders.get(id)!.radius)).toBeNull();
      expect(rulesOf(mode).pads.some((pad) => Math.hypot(pad.x - at.x, (pad.y ?? 0) - at.y, pad.z - at.z) < 1e-6)).toBe(true);
      return `${sim.world.teams.get(id)!.team}:${at.x.toFixed(1)}`;
    }));
    expect(stands.size).toBe(10);
  });

  it("carries a respawned pilot on the moving deck through the hold, then flies them out of the hangar", () => {
    const mode = MODES[0]!;
    const sim = new ArenaSimulation(configs, ARENAS[0]!, mode, 5);
    const id = sim.spawnPlayer("ship.interceptor", INTERCEPTOR_FITTING, 1);
    run(sim, 5);
    applyDamageToShip(sim.world, id, null, 100_000, "kinetic");
    run(sim, DT);
    expect(sim.hasShip(id)).toBe(false);
    for (let i = 0; i < 300 && !sim.hasShip(id); i++) run(sim, DT);
    const pad = onDeck(sim, mode, id);
    const start = { ...sim.world.transforms.get(id)!.pos };
    run(sim, 1);
    const held = onDeck(sim, mode, id);
    expect(held.x).toBeCloseTo(pad.x, 6);
    expect(held.z).toBeCloseTo(pad.z, 6);
    const now = sim.world.transforms.get(id)!.pos;
    expect(Math.hypot(now.x - start.x, now.z - start.z)).toBeGreaterThan(1.5);
    // Damage waits, as in the bays of Capture the Flag.
    const { hull } = sim.world.shipCores.get(id)!;
    applyDamageToShip(sim.world, id, null, 500, "kinetic");
    expect(sim.world.shipCores.get(id)!.hull).toBe(hull);
    run(sim, 2 + DT);
    const out = onDeck(sim, mode, id);
    expect(sim.snapshot().ships.find((ship) => ship.id === id)!.launchLocked).toBe(false);
    expect(out.x).toBeCloseTo(pad.x, 0);
    expect(out.z).toBeGreaterThan(15);
  });

  it("never runs over a pilot who lets go of the stick after the launch", () => {
    const mode = MODES[0]!;
    for (const { id: ship } of playerShips(configs)) {
      const sim = new ArenaSimulation(configs, ARENAS[0]!, mode, 5);
      const id = sim.spawnPlayer(ship, stock(ship), 0);
      do run(sim, DT); while (sim.snapshot().ships[0]!.launchLocked);
      sim.applyOrder(id, { kind: "flight", throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: false });
      const { hull } = sim.world.shipCores.get(id)!;
      for (let sec = 0; sec < 40; sec++) {
        run(sim, 1);
        const { pos } = sim.world.transforms.get(id)!;
        expect(sim.world.staticWorld.sphereContact(pos, sim.world.colliders.get(id)!.radius), ship).toBeNull();
      }
      expect(sim.world.shipCores.get(id)!.hull, ship).toBe(hull);
    }
  });

  it("takes along whoever is parked in a hangar, whichever team they are", () => {
    const mode = MODES[0]!;
    const sim = new ArenaSimulation(configs, ARENAS[0]!, mode, 5);
    run(sim, 20);
    const deck = deckPose(rulesOf(mode), 0, sim.snapshot().elapsed, newDeckPose());
    const at = { x: 2, y: 2.5, z: 4 };
    const id = sim.spawnPlayerAt("ship.interceptor", INTERCEPTOR_FITTING, 1, fromDeck(deck, at), 0, 0);
    sim.releaseLaunchSequences();
    run(sim, 30);
    const now = toDeck(deckPose(rulesOf(mode), 0, sim.snapshot().elapsed, deck), sim.world.transforms.get(id)!.pos);
    for (const axis of ["x", "y", "z"] as const) expect(now[axis]).toBeCloseTo(at[axis], 3);
  });

  it("clears every bay of every hull in a run, with the enemy ahead", () => {
    const mode = MODES[1]!;
    for (const { id: ship } of playerShips(configs)) {
      const sim = new ArenaSimulation(configs, ARENAS[1]!, mode, 9);
      const ids = Array.from({ length: 5 }, () => sim.spawnPlayer(ship, stock(ship), 0));
      run(sim, LAUNCH_RUN_SEC + 2.5);
      for (const id of ids) {
        expect(sim.hasShip(id), ship).toBe(true);
        expect(onDeck(sim, mode, id).z, ship).toBeGreaterThan(15);
      }
    }
  });

  it.each(ARENAS)("%s: no rock in the carriers' way, nor in another rock", (arenaId) => {
    const mode = MODES[1]!;
    const sim = new ArenaSimulation(configs, arenaId, mode, 1);
    const { min, max } = configs.get<PropConfig>("prop", rulesOf(mode).props[0]!)!.collision!.bounds;
    const rocks = sim.snapshot().asteroids.map((rock) => ({ ...rock.pos, y: rock.pos.y ?? 0, r: rock.boundRadius ?? rock.radius }));
    expect(rocks.length).toBeGreaterThan(20);
    const deck = newDeckPose();
    for (let sec = 0; sec < rulesOf(mode).lapSec / 2 + 10; sec += 2) for (const team of [0, 1]) {
      deckPose(rulesOf(mode), team, sec, deck);
      for (const rock of rocks) {
        const at = toDeck(deck, rock);
        const gap = Math.hypot(at.x - Math.min(max.x, Math.max(min.x, at.x)), at.y - Math.min(max.y, Math.max(min.y, at.y)), at.z - Math.min(max.z, Math.max(min.z, at.z)));
        expect(gap).toBeGreaterThan(rock.r);
      }
    }
    rocks.forEach((a, i) => rocks.slice(0, i).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(a.r + b.r)));
  });

  it("stops a shot and a ship where the hull is now, not where it was", () => {
    const sim = new ArenaSimulation(configs, ARENAS[0]!, MODES[0]!, 1);
    const id = sim.spawnPlayer("ship.interceptor", INTERCEPTOR_FITTING, 0);
    const then = deckPose(rulesOf(MODES[0]!), 0, 0, newDeckPose());
    const across = (deck: typeof then) => sim.world.staticWorld.raycast(fromDeck(deck, { x: 0, y: 12, z: 60 }), fromDeck(deck, { x: 0, y: 12, z: -60 }));
    expect(across(then)).not.toBeNull();
    sim.removeShip(id);
    run(sim, 80);
    expect(across(then)).toBeNull();
    expect(across(deckPose(rulesOf(MODES[0]!), 0, sim.snapshot().elapsed, newDeckPose()))).not.toBeNull();
  });

  it.each(["prop.carrier-blue", "prop.carrier-red", "prop.repair-gate", "prop.station-33-solar"])("%s: every solid face looks outward", (propId) => {
    const prop = configs.get<PropConfig>("prop", propId)!;
    const { min, max } = prop.collision!.bounds;
    const world = new StaticWorld([{ propId, position: { x: 0, y: 0, z: 0 } }], () => prop);
    const at = (axis: "x" | "y" | "z", share: number) => min[axis] + (max[axis] - min[axis]) * share;
    let hits = 0;
    for (let i = 1; i < 14; i++) for (let j = 1; j < 14; j++) for (const [a, b, c] of [["x", "y", "z"], ["y", "z", "x"], ["z", "x", "y"]] as const) {
      const over = { [a]: at(a, i / 14), [b]: at(b, j / 14) };
      for (const [from, to] of [[min[c] - 9, max[c] + 9], [max[c] + 9, min[c] - 9]] as const) {
        const hit = world.raycast({ ...over, [c]: from } as unknown as Spot, { ...over, [c]: to } as unknown as Spot);
        if (!hit) continue;
        hits++;
        expect(hit.normal[c] * (to - from), JSON.stringify(hit.point)).toBeLessThanOrEqual(1e-6);
      }
    }
    expect(hits).toBeGreaterThan(100);
  });

  it("keeps out whoever flies into a hull, whatever they fly and wherever they hit it", () => {
    const mode = MODES[0]!;
    const { min, max } = configs.get<PropConfig>("prop", rulesOf(mode).props[1]!)!.collision!.bounds;
    const deck = newDeckPose();
    playerShips(configs).forEach(({ id: ship }, n) => {
      for (let flight = 0; flight < 6; flight++) {
        const sim = new ArenaSimulation(configs, ARENAS[flight % 2]!, mode, 1 + flight);
        const { world } = sim;
        run(sim, flight);
        const now = () => deckPose(rulesOf(mode), 1, sim.snapshot().elapsed, deck);
        const turn = (flight + n * 0.37) * 2.4;
        const start = { x: Math.cos(turn) * 70, y: 3 + Math.sin(turn * 1.7) * 40, z: Math.abs(Math.sin(turn)) * 40 + 20 };
        const id = sim.spawnPlayerAt(ship, stock(ship), 0, fromDeck(now(), start), 0, 0);
        sim.releaseLaunchSequences();
        for (let i = 0; i < 10 / DT; i++) {
          world.shipCores.get(id)!.hull = 1e6;
          // Another spot on it every other second.
          const k = Math.floor((i * DT) / 2) + flight * 5 + n;
          const share = (step: number) => (k * step) % 1;
          const goal = fromDeck(now(), { x: min.x + (max.x - min.x) * share(0.618), y: min.y + 25 * share(0.414), z: min.z + (max.z - min.z) * share(0.732) });
          const { pos, heading, pitch } = world.transforms.get(id)!;
          const was = toDeck(deck, pos);
          const across = Math.atan2(goal.z - pos.z, goal.x - pos.x) - heading;
          const up = Math.atan2(goal.y - pos.y, Math.hypot(goal.x - pos.x, goal.z - pos.z)) - pitch;
          sim.applyOrder(id, {
            kind: "flight", throttle: 1, boost: false, fire: false,
            turn: Math.max(-1, Math.min(1, 3 * Math.atan2(Math.sin(across), Math.cos(across)))), pitchStick: Math.max(-1, Math.min(1, 3 * up)),
          });
          run(sim, DT);
          const is = toDeck(now(), pos);
          const note = `${ship}, flight ${flight} at ${(i * DT).toFixed(1)} s: ${JSON.stringify(is)}`;
          const roof = world.staticWorld.raycast(pos, { ...pos, y: pos.y + 90 });
          expect(roof === null || roof.normal.y <= 1e-6, `inside: ${note}`).toBe(true);
          expect(Math.hypot(is.x - was.x, is.y - was.y, is.z - was.z), `thrown: ${note}`).toBeLessThan(3);
        }
      }
    });
  });

  it("shows a bot the way past a hull, and out of a hangar", () => {
    const { carriers } = new ArenaSimulation(configs, ARENAS[0]!, MODES[0]!, 1).world;
    const deck = deckPose(rulesOf(MODES[0]!), 0, 0, newDeckPose());
    const way = (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) => {
      const next = carriers!.wayRound(fromDeck(deck, from), fromDeck(deck, to), 4);
      return next && toDeck(deck, next);
    };
    const far = { x: 0, y: 3, z: 90 };
    // Nothing in the way.
    expect(way({ x: -60, y: 3, z: 50 }, { x: 60, y: 3, z: 50 })).toBeNull();
    // Behind it, close to its belly: under. Near the bow: round it.
    expect(way({ x: 0, y: -4, z: -40 }, { x: 0, y: -4, z: 40 })!.y).toBeLessThan(-9.6);
    expect(way({ x: 58, y: 10, z: -40 }, { x: 58, y: 10, z: 40 })!.x).toBeGreaterThan(61);
    // On the deck: straight out, whoever is behind.
    const out = way({ x: 13, y: 2.8, z: 0 }, { x: 0, y: 3, z: -90 })!;
    expect(out.x).toBeCloseTo(13, 6);
    expect(out.z).toBeGreaterThan(15);
    // Nobody is followed inside: wait in front.
    expect(way(far, { x: 0, y: 3, z: 0 })!.z).toBeGreaterThan(40);
  });
});
