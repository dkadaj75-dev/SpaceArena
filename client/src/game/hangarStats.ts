import {
  fittingPowerDraw,
  moduleTankCapacity,
  railAdmitted,
  rateOfFireFor,
  resolveShipStats,
  type ConfigService,
  type ModuleConfig,
  type ShipCore,
  type ShipConfig,
} from "@space-arena/shared";

/** What a fit is worth, in the figures the hangar shows. They come out of the resolver the sim uses. */
export interface HangarStatPanel {
  hullMax: number;
  /** Damage the fitted shields can take before they run dry. */
  shield: number;
  nominalSpeed: number;
  /** Damage per second of every fitted weapon together, leaving range and reloads aside. */
  dps: number;
  /**
   * Share of the guns' hits that are critical strikes, 0..1. Kept apart from
   * {@link dps}, which is the nominal damage: a fit is built around one or the other.
   */
  crit: number;
  /** What the hull supplies, and what the fit asks for with everything switched on. */
  powerCapacity: number;
  powerDrawTotal: number;
  /**
   * Slots whose module the hull has no power left for. Not an error: the fit can be
   * saved and flown, but these cannot be switched on. Never a gun: those always fire.
   */
  unpowered: number[];
}

export interface ComputeStatPanelOptions {
  fittedModuleIds: readonly (string | null | undefined)[];
}

/**
 * Damage per shot this hull deals with `mod`, after its outgoing role profile.
 * A `hybrid` warhead is split the way the damage pipeline splits it — half its
 * damage carries the kinetic multiplier, half the energy one (the shipped
 * 50/50 mix) — so the previewed number matches what the sim will deal.
 */
function shotDamage(fire: NonNullable<ModuleConfig["fire"]>, core: ShipCore): number {
  const out = core.combat.damageOutput;
  if (fire.damageType === "kinetic") return fire.damage * out.kinetic;
  if (fire.damageType === "energy") return fire.damage * out.energy;
  return fire.damage * (out.kinetic + out.energy) / 2;
}

/** The chance that a shot of this gun is a critical strike, a mixed warhead's split the same way. */
function critChance(fire: NonNullable<ModuleConfig["fire"]>, core: ShipCore): number {
  const own = core.combat.critChance;
  return fire.damageType === "kinetic" ? own.kinetic : fire.damageType === "energy" ? own.energy : (own.kinetic + own.energy) / 2;
}

export function computeStatPanel(ship: ShipConfig, configs: ConfigService, opts: ComputeStatPanelOptions): HangarStatPanel {
  const core = resolveShipStats(ship, configs, { fittedModuleIds: opts.fittedModuleIds });

  let shield = 0;
  let dps = 0;
  let crits = 0;
  for (const moduleId of opts.fittedModuleIds) {
    const mod = moduleId ? configs.get<ModuleConfig>("module", moduleId) : undefined;
    if (!mod) continue;
    // A shield's tank IS the shield: what it holds is what it can stop.
    if (mod.mitigation) shield += moduleTankCapacity(mod, core);
    if (mod.fire) {
      // A beam authors its damage per second, everything else per shot.
      const cycle = mod.fire.mode === "continuous" ? 1 : mod.fire.cycleTime;
      const own = shotDamage(mod.fire, core) * rateOfFireFor(core, mod.fire.damageType) / cycle;
      dps += own;
      crits += own * critChance(mod.fire, core);
    }
  }

  const fitted = opts.fittedModuleIds.flatMap((moduleId, hardpointIndex) => (moduleId ? [{ moduleId, hardpointIndex }] : []));
  const powered = railAdmitted(configs, fitted, core.power.capacity);
  return {
    hullMax: core.hullMax,
    shield,
    nominalSpeed: core.engine.nominalSpeed,
    dps,
    // The guns that do the most count the most. Unarmed, it is what the hull would bring.
    crit: dps > 0 ? crits / dps : (core.combat.critChance.kinetic + core.combat.critChance.energy) / 2,
    powerCapacity: core.power.capacity,
    powerDrawTotal: fittingPowerDraw(configs, opts.fittedModuleIds),
    unpowered: fitted.filter((module) => !powered.has(module)).map((module) => module.hardpointIndex),
  };
}
