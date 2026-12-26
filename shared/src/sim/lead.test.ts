import { beforeAll, describe, expect, it } from "vitest";
import type { ConfigService } from "../core/ConfigService.js";
import type { ModuleConfig } from "../schemas/index.js";
import type { EntityId } from "./components.js";
import { aimsAhead, leadDirection } from "./lead.js";
import { facingVec } from "./math.js";
import { spawnShipFromConfig } from "./spawn.js";
import { combatSystem } from "./systems/CombatSystem.js";
import { projectileSystem } from "./systems/ProjectileSystem.js";
import { INTERCEPTOR_FITTING, loadTestConfigs, makeWorld, rebuildSpatial, warmLock } from "./testutil.js";
import type { World } from "./World.js";

const DT = 1 / 60;
const AT = { x: 0, y: 0, z: 0 };

describe("leadDirection", () => {
  const out = { x: 0, y: 0, z: 0 };

  it("points straight at a target that is not moving", () => {
    expect(leadDirection(AT, { x: 30, y: 0, z: 40 }, AT, 50, 2, out)).toBeCloseTo(1, 9);
    expect(out.x).toBeCloseTo(0.6, 9);
    expect(out.z).toBeCloseTo(0.8, 9);
  });

  it("puts the round and the target in the same place at the same time", () => {
    const target = { x: 40, y: 12, z: -9 };
    const velocity = { x: -6, y: 9, z: 21 };
    const t = leadDirection(AT, target, velocity, 60, 3, out)!;
    expect(out.x * 60 * t).toBeCloseTo(target.x + velocity.x * t, 6);
    expect(out.y * 60 * t).toBeCloseTo(target.y + velocity.y * t, 6);
    expect(out.z * 60 * t).toBeCloseTo(target.z + velocity.z * t, 6);
  });

  it("copes with a target as fast as the round", () => {
    // Coming in it can be met, going away it cannot.
    expect(leadDirection(AT, { x: 30, y: 0, z: 0 }, { x: -60, y: 0, z: 0 }, 60, 3, out)).toBeCloseTo(0.25, 9);
    expect(leadDirection(AT, { x: 30, y: 0, z: 0 }, { x: 60, y: 0, z: 0 }, 60, 3, out)).toBeNull();
    expect(leadDirection(AT, { x: 30, y: 0, z: 0 }, { x: 90, y: 0, z: 0 }, 60, 3, out)).toBeNull();
  });

  it("gives up when the round would burn out first", () => {
    expect(leadDirection(AT, { x: 100, y: 0, z: 0 }, AT, 50, 1.5, out)).toBeNull();
  });
});

describe("aimsAhead", () => {
  it("is nearer to the marker than to the target", () => {
    const target = { x: 50, y: 0, z: 0 };
    const lead = { x: Math.cos(0.4), y: 0, z: Math.sin(0.4) };
    const nose = (angle: number) => ({ x: Math.cos(angle), y: 0, z: Math.sin(angle) });
    expect(aimsAhead(nose(0), AT, target, lead)).toBe(false);
    expect(aimsAhead(nose(0.19), AT, target, lead)).toBe(false);
    expect(aimsAhead(nose(0.21), AT, target, lead)).toBe(true);
    expect(aimsAhead(nose(0.4), AT, target, lead)).toBe(true);
    expect(aimsAhead(nose(-0.4), AT, target, lead)).toBe(false);
  });
});

describe("a locked autocannon", () => {
  let configs: ConfigService;
  beforeAll(async () => {
    configs = await loadTestConfigs();
  });

  /** Locked on a ship 45 ahead that crosses at 24 a second, the nose turned `ahead` of the way to it. */
  function crossing(ahead: number): { world: World; me: EntityId; foe: EntityId } {
    const world = makeWorld(configs);
    const me = spawnShipFromConfig(world, configs, "ship.interceptor", ["module.kinetic-mk1"], 0, { x: 0, z: 0 }, 0);
    const foe = spawnShipFromConfig(world, configs, "ship.interceptor", INTERCEPTOR_FITTING, 1, { x: 45, z: 0 }, 0);
    rebuildSpatial(world);
    warmLock(world, me);
    const velocity = { x: 0, y: 0, z: 24 };
    world.velocities.set(foe, velocity);
    const round = configs.get<ModuleConfig>("module", "module.kinetic-mk1")!.fire!.projectile!;
    const way = { x: 0, y: 0, z: 0 };
    leadDirection(AT, world.transforms.get(foe)!.pos, velocity, round.speed, round.lifetime, way);
    world.transforms.get(me)!.heading = Math.atan2(way.z, way.x) * ahead;
    const gun = world.modules.get(me)!.modules[0]!;
    gun.state = "active";
    gun.cycleTimer = 0;
    world.flightStates.set(me, { throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: true, firePrev: false, triggers: 0 });
    return { world, me, foe };
  }

  /** Fire once and let the round and the target fly on. Did they meet? */
  function lands(ahead: number): boolean {
    const { world, me, foe } = crossing(ahead);
    combatSystem(world, DT);
    world.flightStates.get(me)!.fire = false;
    world.drainEvents();
    const target = world.transforms.get(foe)!.pos;
    for (let t = 0; t < 1.6; t += DT) {
      target.z += 24 * DT;
      rebuildSpatial(world);
      projectileSystem(world, DT);
      if (world.drainEvents().some((e) => e.type === "damage")) return true;
    }
    return false;
  }

  it("misses a crossing ship when the pilot points at it, and hits when they point at the marker", () => {
    expect(lands(0)).toBe(false);
    expect(lands(1)).toBe(true);
    // Near enough will do: the marker takes over halfway there.
    expect(lands(0.6)).toBe(true);
    expect(lands(0.4)).toBe(false);
  });

  it("sends the round the way the nose points once it is on the marker", () => {
    const { world, me } = crossing(1);
    combatSystem(world, DT);
    const round = [...world.projectiles.keys()].at(-1)!;
    const velocity = world.velocities.get(round)!;
    const speed = world.projectiles.get(round)!.speed;
    const nose = facingVec(world.transforms.get(me)!.heading, 0, { x: 0, y: 0, z: 0 });
    expect(velocity.x / speed).toBeCloseTo(nose.x, 6);
    expect(velocity.z / speed).toBeCloseTo(nose.z, 6);
  });
});
