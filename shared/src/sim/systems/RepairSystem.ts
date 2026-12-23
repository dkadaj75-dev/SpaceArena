import type { EntityId, RepairGate } from "../components.js";
import { dist3 } from "../math.js";
import type { World } from "../World.js";

/** Seconds between two steps of one repair. */
const STEP_SEC = 0.25;

/** How many steps a repair is dealt out in. */
export function repairSteps(overSec: number): number {
  return Math.max(1, Math.round(overSec / STEP_SEC));
}

/**
 * Repair gates (`arena.repairGates`): scenery that mends hulls.
 *
 * A gate that is ready takes on the first hurt ship to fly through it and works
 * on it for `overSec`, whether or not the ship stays, because at fighting speed
 * nobody is inside for more than a blink. Then it is dark for `cooldownSec`. A
 * ship with nothing to mend does not set it off, so flying through by accident
 * never spends it.
 *
 * Runs after collision and before cleanup, so a ship killed this tick is seen
 * dead rather than healed, and ships are asked in ascending id order, so two
 * arriving together always resolve the same way.
 */
export function repairSystem(world: World, dt: number): void {
  for (const gate of world.repairGates) {
    if (gate.patientId !== null) mend(world, gate, dt);
    else if (gate.cooldown > 0) gate.cooldown = Math.max(0, gate.cooldown - dt);
    else admit(world, gate);
  }
}

function admit(world: World, gate: RepairGate): void {
  const { config } = gate;
  for (const id of world.shipIds()) {
    const core = world.shipCores.get(id)!;
    if (core.hull <= 0 || core.hull >= core.hullMax || world.structures.has(id)) continue;
    if (config.team !== undefined && world.teams.get(id)?.team !== config.team) continue;
    const reach = config.radius + (world.colliders.get(id)?.radius ?? 0) * 0.5;
    if (dist3(gate.pos, world.transforms.get(id)!.pos) > reach) continue;
    gate.patientId = id;
    gate.stepsLeft = repairSteps(config.overSec);
    gate.stepTimer = 0;
    world.emit({ type: "repairStarted", entityId: id, gateId: config.id });
    return;
  }
}

function mend(world: World, gate: RepairGate, dt: number): void {
  const id: EntityId = gate.patientId!;
  const core = world.shipCores.get(id);
  gate.stepTimer -= dt;
  if (core && core.hull > 0 && gate.stepTimer <= 0) {
    gate.stepTimer += STEP_SEC;
    gate.stepsLeft -= 1;
    const amount = Math.min(core.hullMax - core.hull, gate.config.heal / repairSteps(gate.config.overSec));
    if (amount > 0) {
      core.hull += amount;
      // The gate is no entity, so the ship stands in as its own source.
      world.emit({ type: "hullRepaired", targetId: id, sourceId: id, amount, moduleId: gate.config.id });
    }
  }
  if (core && core.hull > 0 && core.hull < core.hullMax && gate.stepsLeft > 0) return;
  gate.patientId = null;
  gate.cooldown = gate.config.cooldownSec;
}
