import type { ConfigService, ModuleConfig, ModuleSnapshot, ShipConfig, ShipSnapshot } from "@space-arena/shared";

/** One module of every kind the flight controls tell apart. */
const MODULES: Record<string, object> = {
  "module.cannon": { name: "Autocannon Mk I", family: "kinetic", fire: { cycleTime: 0.2, range: 90, clip: { size: 24, reloadSec: 2 }, projectile: { speed: 60, lifetime: 1.5 } } },
  "module.laser": { name: "Pulse Laser Mk I", family: "laser", fire: { cycleTime: 0.5, range: 90, projectile: null } },
  "module.rack": {
    name: "Missile Rack Mk I",
    family: "missile",
    fire: { cycleTime: 2, clip: { size: 4, reloadSec: 8 }, projectile: { turnRate: 2 } },
  },
  "module.shield": { name: "Deflector Mk I", family: "shield", mitigation: { collapseCooldownSec: 6 }, energy: { rearmAbove: 0.2, rechargePerSec: 10 } },
  "module.slow": { name: "Slow Ray", family: "disruptor", slow: { cooldownSec: 10 } },
  "module.plate": { name: "Armor Plating", family: "utility", passives: [] },
  "module.engine": { name: "Earth Engine", family: "engine", boost: { speedMult: 1.7 }, energy: { rearmAbove: 0.2, rechargePerSec: 5 } },
  "module.flare": { name: "Flare Pod", family: "countermeasure", jettison: { cooldownSec: 10 } },
};

/** The hull {@link pilotedShip} stands for. */
export const PILOT_SHIP_ID = "ship.pilot";
const SHIP = {
  id: PILOT_SHIP_ID,
  type: "ship",
  version: 1,
  core: {
    hull: { base: 100, resists: { kinetic: 0, energy: 0 } },
    engine: { nominalSpeed: 27, accel: 18, turnRate: 3 },
    sensors: { lockRange: 195, lockTimeSec: 0.7, coneDeg: 90 },
  },
} as unknown as ShipConfig;

export const PILOT_CONFIGS = {
  get: (type: string, id: string) => {
    if (type === "ship") return id === PILOT_SHIP_ID ? SHIP : undefined;
    return type === "module" && MODULES[id] ? ({ id, type, version: 1, ui: {}, ...MODULES[id] } as unknown as ModuleConfig) : undefined;
  },
  getAll: () => [],
} as unknown as ConfigService;

/** A module as the sim replicates it: deployed and charged, unless `patch` says otherwise. */
export function fitted(hardpointIndex: number, id: string, patch: Partial<ModuleSnapshot> = {}): ModuleSnapshot {
  const clip = (MODULES[id] as { fire?: { clip?: { size: number } } }).fire?.clip;
  return {
    hardpointIndex,
    moduleId: id,
    state: id === "module.shield" || id === "module.engine" || id === "module.slow" ? "retracted" : "active",
    rounds: clip?.size ?? 0,
    energy: id === "module.shield" || id === "module.engine" ? 100 : 0,
    energyCapacity: id === "module.shield" || id === "module.engine" ? 100 : 0,
    stateTimer: 0,
    cycleTimer: 0,
    channeling: false,
    shieldPool: 0,
    ...patch,
  };
}

/** Two guns, a rack, a shield, an ability, a plate, an engine and a decoy pod. */
export function fullFit(): ModuleSnapshot[] {
  return [
    fitted(0, "module.cannon"),
    fitted(1, "module.laser"),
    fitted(2, "module.rack"),
    fitted(3, "module.shield"),
    fitted(4, "module.slow"),
    fitted(5, "module.plate"),
    fitted(6, "module.engine"),
    fitted(7, "module.flare"),
  ];
}

/** Hardpoint bits of {@link fullFit}. */
export const GUNS = 0b11;
export const RACK = 0b100;

/** The pilot's ship, level and heading along +X. */
export function pilotedShip(patch: Partial<ShipSnapshot> = {}): ShipSnapshot {
  return {
    id: 1,
    team: 0,
    pos: { x: 0, y: 0, z: 0 },
    heading: 0,
    pitch: 0,
    up: { x: 0, y: 1, z: 0 },
    hull: 100,
    hullMax: 100,
    targetId: null,
    throttle: 0,
    velocity: { x: 0, y: 0, z: 0 },
    lockProgress: 0,
    locked: false,
    modules: fullFit(),
    ...patch,
  };
}
