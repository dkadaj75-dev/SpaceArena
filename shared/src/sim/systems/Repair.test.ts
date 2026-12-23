import { beforeAll, describe, expect, it } from "vitest";
import type { ConfigService } from "../../core/ConfigService.js";
import type { ArenaConfig } from "../../schemas/index.js";
import { ArenaSimulation } from "../ArenaSimulation.js";
import type { EntityId } from "../components.js";
import { applyDamageToShip } from "../damage.js";
import type { SimEvent } from "../events.js";
import { INTERCEPTOR_FITTING, loadTestConfigs } from "../testutil.js";

const DT = 1 / 30;
const GATE = { x: 0, y: 0, z: 90 };
const AWAY = { x: 0, y: -90, z: 0 };
const HEAL = 60;
const OVER = 1.5;
const COOLDOWN = 4;

let configs: ConfigService;
let base: ArenaConfig;
beforeAll(async () => {
  configs = await loadTestConfigs();
  base = configs.get<ArenaConfig>("arena", "arena.ring-nebula")!;
});

function simOf(arena: ArenaConfig): ArenaSimulation {
  const result = configs.replace(arena);
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return new ArenaSimulation(configs, arena.id, "gamemode.practice-ctf-5v5", 7);
}

/** A match in open space with one gate in it, and a team-0 ship parked away from everything. */
function match(team?: number) {
  const sim = simOf({
    ...base,
    repairGates: [{ id: "gate", position: GATE, radius: 8, heal: HEAL, overSec: OVER, cooldownSec: COOLDOWN, ...(team !== undefined && { team }) }],
  });
  const ship = sim.spawnPlayer("ship.interceptor", INTERCEPTOR_FITTING, 0);
  place(sim, ship, AWAY);
  return { sim, ship };
}

function place(sim: ArenaSimulation, id: EntityId, at: { x: number; y: number; z: number }): void {
  Object.assign(sim.world.transforms.get(id)!.pos, at);
  Object.assign(sim.world.velocities.get(id)!, { x: 0, y: 0, z: 0 });
}

function run(sim: ArenaSimulation, seconds: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    sim.tick(DT);
    events.push(...sim.getEvents());
  }
  return events;
}

const hull = (sim: ArenaSimulation, id: EntityId): number => sim.world.shipCores.get(id)!.hull;
const gate = (sim: ArenaSimulation) => sim.snapshot().repairGates![0]!;
const hurt = (sim: ArenaSimulation, id: EntityId, amount: number): void => {
  sim.world.shipCores.get(id)!.hull -= amount;
};

describe("repair gates", () => {
  it("are absent from an arena that has none", () => {
    expect(simOf(base).snapshot().repairGates).toBeUndefined();
  });

  it("mend a hurt ship that only passes through, then go dark and come back", () => {
    const { sim, ship } = match();
    hurt(sim, ship, 100);
    const before = hull(sim, ship);
    place(sim, ship, GATE);
    const events = run(sim, DT);
    expect(events).toContainEqual({ type: "repairStarted", entityId: ship, gateId: "gate" });
    expect(gate(sim).patientId).toBe(ship);

    place(sim, ship, AWAY);
    const healed = run(sim, OVER + 0.2).filter((e) => e.type === "hullRepaired");
    expect(healed.reduce((sum, e) => sum + e.amount, 0)).toBeCloseTo(HEAL, 5);
    expect(hull(sim, ship)).toBeCloseTo(before + HEAL, 5);
    expect(gate(sim).patientId).toBeNull();
    expect(gate(sim).charge).toBeLessThan(0.2);

    place(sim, ship, GATE);
    expect(run(sim, COOLDOWN / 2)).not.toContainEqual(expect.objectContaining({ type: "repairStarted" }));
    expect(run(sim, COOLDOWN / 2 + 0.2)).toContainEqual(expect.objectContaining({ type: "repairStarted" }));
  });

  it("are not spent by a ship with nothing to mend, and never overfill one", () => {
    const { sim, ship } = match();
    place(sim, ship, GATE);
    expect(run(sim, 0.5)).not.toContainEqual(expect.objectContaining({ type: "repairStarted" }));
    expect(gate(sim).charge).toBe(1);

    hurt(sim, ship, 5);
    const max = sim.world.shipCores.get(ship)!.hullMax;
    run(sim, OVER + 0.2);
    expect(hull(sim, ship)).toBe(max);
  });

  it("serve only their own team where they have one", () => {
    const { sim, ship } = match(1);
    hurt(sim, ship, 50);
    place(sim, ship, GATE);
    run(sim, 1);
    expect(gate(sim)).toMatchObject({ team: 1, charge: 1, patientId: null });
  });

  it("let go of a ship that is shot down on the table", () => {
    const { sim, ship } = match();
    hurt(sim, ship, 50);
    place(sim, ship, GATE);
    run(sim, DT);
    applyDamageToShip(sim.world, ship, null, 10_000, "energy");
    expect(run(sim, DT)).not.toContainEqual(expect.objectContaining({ type: "hullRepaired" }));
    expect(gate(sim).patientId).toBeNull();
  });
});
