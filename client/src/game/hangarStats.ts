import {
  fittingPowerDraw,
  moduleTankCapacity,
  rateOfFireFor,
  resolveShipStats,
  type ConfigService,
  type ModuleConfig,
  type ShipCore,
  type ShipConfig,
  type UpgradeLevels,
} from "@space-arena/shared";

/** What a fit is worth, in the figures the hangar shows. They come out of the resolver the sim uses. */
export interface HangarStatPanel {
  hullMax: number;
  /** Damage the fitted shields can take before they run dry. */
  shield: number;
  nominalSpeed: number;
  /** Damage per second of every fitted weapon together, leaving range and reloads aside. */
  dps: number;
  /** What the hull supplies, and what the fit asks for with everything switched on. */
  powerCapacity: number;
  powerDrawTotal: number;
  /** Not an error: the fit can be saved and flown, but the sim shuts one module down when another comes up. */
  powerOverSubscribed: boolean;
}

export interface ComputeStatPanelOptions {
  upgradeLevels?: UpgradeLevels;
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

export function computeStatPanel(ship: ShipConfig, configs: ConfigService, opts: ComputeStatPanelOptions): HangarStatPanel {
  const core = resolveShipStats(ship, configs, {
    upgradeLevels: opts.upgradeLevels,
    fittedModuleIds: opts.fittedModuleIds,
  });

  let shield = 0;
  let dps = 0;
  for (const moduleId of opts.fittedModuleIds) {
    const mod = moduleId ? configs.get<ModuleConfig>("module", moduleId) : undefined;
    if (!mod) continue;
    // A shield's tank IS the shield: what it holds is what it can stop.
    if (mod.mitigation) shield += moduleTankCapacity(mod, core);
    if (mod.fire) {
      // A beam authors its damage per second, everything else per shot.
      const cycle = mod.fire.mode === "continuous" ? 1 : mod.fire.cycleTime;
      dps += shotDamage(mod.fire, core) * rateOfFireFor(core, mod.fire.damageType) / cycle;
    }
  }

  const powerDrawTotal = fittingPowerDraw(configs, opts.fittedModuleIds);
  return {
    hullMax: core.hullMax,
    shield,
    nominalSpeed: core.engine.nominalSpeed,
    dps,
    powerCapacity: core.power.capacity,
    powerDrawTotal,
    powerOverSubscribed: powerDrawTotal > core.power.capacity,
  };
}
