import { beforeAll, describe, expect, it } from "vitest";
import type { ConfigService } from "../core/ConfigService.js";
import type { DamageType } from "../schemas/common.js";
import type { ModuleConfig, ShipConfig, TuningConfig } from "../schemas/index.js";
import type { EntityId } from "./components.js";
import { applyDamageToAsteroid, applyDamageToShip, rollCrit } from "./damage.js";
import type { SimEvent } from "./events.js";
import { resolveShipStats } from "./resolveStats.js";
import { spawnAsteroid, spawnShipFromConfig } from "./spawn.js";
import { combatSystem } from "./systems/CombatSystem.js";
import { INTERCEPTOR_FITTING, INTERCEPTOR_FITTING_SHIELD, loadTestConfigs, makeWorld, rebuildSpatial, ROCK_SMALL, warmLock } from "./testutil.js";
import type { World } from "./World.js";

/**
 * CRITICAL STRIKES (owner 2026-12-26): one hit in ten by default, energy half as much
 * again and physical as much again, a mixed warhead in proportion, and modules that add
 * to the chance, percent on percent.
 */

const DT = 1 / 60;
let configs: ConfigService;
beforeAll(async () => {
  configs = await loadTestConfigs({ critChance: 0.1 });
});

type Hit = Extract<SimEvent, { type: "damage" }>;
type Absorb = Extract<SimEvent, { type: "shieldAbsorb" }>;

/** Two ships 20 apart, the first pointing at the second, neither with a role profile of its own. */
function duel(
  crit: { kinetic: number; energy: number },
  fitting: readonly (string | null)[] = INTERCEPTOR_FITTING,
  tuningOverride?: Partial<TuningConfig>,
): { world: World; me: EntityId; foe: EntityId } {
  const world = makeWorld(configs, tuningOverride ? { tuningOverride } : {});
  const me = spawnShipFromConfig(world, configs, "ship.interceptor", fitting, 0, { x: 0, z: 0 }, 0);
  const foe = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING_SHIELD, 1, { x: 20, z: 0 }, 0);
  const combat = world.shipCores.get(me)!.combat;
  combat.damageOutput = { kinetic: 1, energy: 1 };
  combat.critChance = crit;
  const target = world.shipCores.get(foe)!;
  target.hull = target.hullMax = 100_000;
  for (const m of world.modules.get(foe)!.modules) if (m.state === "active") m.state = "retracted";
  rebuildSpatial(world);
  world.drainEvents();
  return { world, me, foe };
}

/** One hit of 100, and the event it makes. */
function hit(type: DamageType, crit: { kinetic: number; energy: number }): Hit {
  const { world, me, foe } = duel(crit);
  applyDamageToShip(world, foe, me, 100, type);
  return world.drainEvents().find((e) => e.type === "damage") as Hit;
}

const NEVER = { kinetic: 0, energy: 0 };
const ALWAYS = { kinetic: 1, energy: 1 };

describe("what a critical strike does", () => {
  it.each([
    ["energy", 1.5],
    ["kinetic", 2],
  ] as const)("adds to %s, ×%d in all", (type, times) => {
    const plain = hit(type, NEVER);
    const crit = hit(type, ALWAYS);
    expect(crit.amount / plain.amount).toBeCloseTo(times, 9);
    expect(crit.crit).toBe(true);
    // An ordinary hit does not carry the key at all.
    expect("crit" in plain).toBe(false);
  });

  it("adds 75% to a warhead that is half energy and half kinetic", () => {
    // On a hull that treats both halves alike, so that only the strike shows.
    const damageTypes = { ...configs.tuning()!.damageTypes, energy: { hullMult: 1 } };
    const { world, me, foe } = duel(ALWAYS, undefined, { damageTypes });
    world.shipCores.get(foe)!.resists = { kinetic: 0, energy: 0 };
    applyDamageToShip(world, foe, me, 100, "hybrid");
    expect((world.drainEvents()[0] as Hit).amount).toBeCloseTo(175, 9);
  });

  it("says so when a shield stops it", () => {
    const { world, me, foe } = duel(ALWAYS);
    const shield = world.modules.get(foe)!.modules[1]!;
    shield.state = "active";
    applyDamageToShip(world, foe, me, 10, "energy");
    expect((world.drainEvents().find((e) => e.type === "shieldAbsorb") as Absorb).crit).toBe(true);
  });

  it("never comes from nobody, nor strikes a rock", () => {
    const { world, me, foe } = duel(ALWAYS);
    expect(rollCrit(world, null, "kinetic")).toBe(false);
    world.destroyEntity(foe);
    expect(rollCrit(world, foe, "kinetic")).toBe(false);
    const rock = spawnAsteroid(world, configs, ROCK_SMALL, { x: 0, z: 40 });
    world.asteroids.get(rock)!.destructible = true;
    applyDamageToAsteroid(world, rock, me, 7, "kinetic");
    expect((world.drainEvents().find((e) => e.type === "damage") as Hit).amount).toBeCloseTo(7, 9);
  });
});

describe("how often", () => {
  /** The share of 20 000 hits of `type` that are critical. */
  function share(type: DamageType, crit: { kinetic: number; energy: number }): number {
    const { world, me } = duel(crit);
    let crits = 0;
    for (let i = 0; i < 20_000; i++) if (rollCrit(world, me, type)) crits++;
    return crits / 20_000;
  }

  it("is the ship's chance for that kind of damage, and for a mixed warhead the average", () => {
    const chance = { kinetic: 0.5, energy: 0.1 };
    expect(share("kinetic", chance)).toBeCloseTo(0.5, 1);
    expect(share("energy", chance)).toBeCloseTo(0.1, 1);
    expect(share("hybrid", chance)).toBeCloseTo(0.3, 1);
  });

  it("leaves the dice alone when there is no chance at all", () => {
    const { world, me } = duel(NEVER);
    const untouched = makeWorld(configs).rng.next();
    rollCrit(world, me, "kinetic");
    expect(world.rng.next()).toBe(untouched);
  });

  it("is the same for every machine that plays the match", () => {
    const run = (): boolean[] => {
      const { world, me } = duel({ kinetic: 0.3, energy: 0.3 });
      return Array.from({ length: 50 }, () => rollCrit(world, me, "energy"));
    };
    expect(run()).toEqual(run());
  });
});

describe("where the chance comes from", () => {
  const crew = (ship: string): ShipConfig => configs.get<ShipConfig>("ship", ship)!;
  const chanceOf = (ship: string, modules: readonly (string | null)[]) =>
    resolveShipStats(crew(ship), configs, { fittedModuleIds: modules }).combat.critChance;

  it("is one in ten on every hull with its stock fit", () => {
    for (const ship of configs.getAll<ShipConfig>("ship")) {
      const chance = chanceOf(ship.id, ship.defaultFitting);
      expect(chance.kinetic, ship.id).toBeCloseTo(0.1, 9);
      expect(chance.energy, ship.id).toBeCloseTo(0.1, 9);
    }
  });

  it("modules add to it, percent on percent, up to every hit", () => {
    const base = configs.get<ModuleConfig>("module", "module.sensors-common-mk1")!;
    const plus = (id: string, value: number): string => {
      const result = configs.replace({
        ...base,
        id,
        passives: [
          { target: "combat.critChance.kinetic", op: "add", value },
          { target: "core.combat.critChance.energy", op: "add", value: value / 2 },
        ],
      });
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      return id;
    };
    const small = plus("module.crit-small", 0.08);
    const huge = plus("module.crit-huge", 5);
    const both = chanceOf("ship.interceptor", [small, small]);
    expect(both.kinetic).toBeCloseTo(0.26, 9);
    expect(both.energy).toBeCloseTo(0.18, 9);
    expect(chanceOf("ship.interceptor", [huge])).toEqual({ kinetic: 1, energy: 1 });
  });

  it("a hull may have its own", () => {
    const ship = crew("ship.interceptor");
    const own: ShipConfig = { ...ship, core: { ...ship.core, combat: { critChance: { kinetic: 0.25 } } } };
    expect(resolveShipStats(own, configs).combat.critChance).toEqual({ kinetic: 0.25, energy: 0.1 });
  });
});

describe("a beam", () => {
  it("is critical for a whole reading at a time, and says which", () => {
    const { world, me, foe } = duel({ kinetic: 0, energy: 0.5 }, ["module.beamlaser-mk1"]);
    world.modules.get(me)!.modules[0]!.state = "active";
    warmLock(world, me);
    world.flightStates.set(me, { throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: true, firePrev: false, triggers: 0 });
    world.drainEvents();
    const hits: Hit[] = [];
    for (let t = 0; t < 4; t += DT) {
      combatSystem(world, DT);
      hits.push(...(world.drainEvents().filter((e) => e.type === "damage" && e.targetId === foe) as Hit[]));
    }
    const crits = hits.filter((h) => h.crit);
    const plain = hits.filter((h) => !h.crit);
    expect(crits.length).toBeGreaterThan(2);
    expect(plain.length).toBeGreaterThan(2);
    // Every tick of a reading is worth the same, so none mixes the two kinds.
    const beam = configs.get<ModuleConfig>("module", "module.beamlaser-mk1")!.fire!;
    const tick = beam.damage * DT * world.shipCores.get(me)!.combat.rateOfFire.energy * 0.5;
    for (const h of hits) {
      const ticks = h.amount / (tick * (h.crit ? 1.5 : 1));
      expect(Math.abs(ticks - Math.round(ticks))).toBeLessThan(1e-6);
    }
  });
});
