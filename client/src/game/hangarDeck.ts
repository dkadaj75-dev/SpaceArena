import type { ModuleConfig, ModuleFamily } from "@space-arena/shared";
import type { HangarStatPanel } from "./hangarStats.js";
import { moduleStats, type ModuleStat } from "./moduleSummary.js";

/**
 * The hangar panel's words, order and arithmetic, without any DOM.
 *
 * Nothing here resolves stats: the compare rows are built from two
 * {@link HangarStatPanel}s, so a preview and the fit it is compared against
 * always come out of the same resolver the sim uses.
 */

// --- names ------------------------------------------------------------------

/** What each inside bay is called: short enough for a 46px tile. */
const BAY_NAMES: Readonly<Record<string, string>> = {
  engine: "Engine",
  generator: "Power",
  hull: "Armour",
  countermeasure: "Decoys",
  sensors: "Sensors",
  auxiliary: "Extra",
};

/** A socket id as a place on the ship: `hp-wing-l` → "Left wing", `in-engine` → "Engine". */
export function slotName(socketId: string): string {
  const [bay, ...words] = socketId.split("-");
  if (bay === "in") return BAY_NAMES[words[0] ?? ""] ?? capitalised(words.join(" "));
  if (bay !== "hp") return socketId;
  const side = { l: "left ", r: "right " }[words.at(-1) ?? ""];
  return capitalised(side ? side + words.slice(0, -1).join(" ") : words.join(" "));
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// --- the choice of modules --------------------------------------------------

/** Guns first, then what keeps the ship alive, then what helps the others. */
const FAMILY_ORDER: readonly ModuleFamily[] = ["laser", "kinetic", "missile", "shield", "disruptor", "repair"];

/**
 * What one socket can take, split into what the pilot has and what they do not:
 * the first is what can be fitted now, the second what there is to look forward to.
 */
export function moduleChoices(
  modules: readonly ModuleConfig[],
  accepts: readonly ModuleFamily[],
  usable: (module: ModuleConfig) => boolean,
): { owned: ModuleConfig[]; locked: ModuleConfig[] } {
  const rank = (module: ModuleConfig): number => {
    const at = FAMILY_ORDER.indexOf(module.family);
    return at < 0 ? FAMILY_ORDER.length : at;
  };
  // Within a family, the ladder a pilot climbs: from what they start with to what they save for.
  const fits = modules
    .filter((module) => accepts.includes(module.family))
    .sort((a, b) => rank(a) - rank(b) || a.price - b.price || (a.name ?? a.id).localeCompare(b.name ?? b.id));
  return { owned: fits.filter(usable), locked: fits.filter((module) => !usable(module)) };
}

/**
 * A module's numbers as THIS hull delivers them: a ship built around lasers gets
 * several times out of one what another ship does, and that is what the pilot is
 * choosing on. `alone` is the hull with nothing but this module fitted.
 */
export function statsOnShip(module: ModuleConfig, alone: HangarStatPanel): ModuleStat[] {
  const stats = moduleStats(module).map((stat) => (stat.label === "DPS" ? { ...stat, value: read(alone.dps) } : stat));
  if (!module.mitigation) return stats;
  // What a shield holds is what it can stop, so it leads.
  return [{ label: "Shield", value: read(alone.shield) }, ...stats.filter((stat) => stat.label !== "Tank")];
}

/** The one number a module is chosen on; its power and its tank are what it costs, not what it does. */
export function mainFigure(stats: readonly ModuleStat[]): string {
  const main = stats.find((stat) => stat.label !== "Power" && stat.label !== "Tank");
  return main ? `${main.label} ${main.value}` : "Standard";
}

// --- before / after -----------------------------------------------------------

export interface FitFigure {
  key: "hull" | "shield" | "speed" | "dps" | "power";
  label: string;
  /** The reading before. */
  value: string;
  /** Where it lands, or null when it does not change. */
  after: string | null;
  trend: "none" | "better" | "worse";
  /** The fit asks for more power than the ship has. */
  warn: boolean;
  /** How full its bar is, 0..1, before and after. */
  fraction: number;
  afterFraction: number;
}

/** The figures where more is better, each with the value that fills its bar on a strong ship. */
const GAINS = [
  { key: "hull", label: "HULL", full: 350, of: (p: HangarStatPanel) => p.hullMax },
  { key: "shield", label: "SHIELD", full: 400, of: (p: HangarStatPanel) => p.shield },
  { key: "speed", label: "SPEED", full: 45, of: (p: HangarStatPanel) => p.nominalSpeed },
  { key: "dps", label: "DPS", full: 250, of: (p: HangarStatPanel) => p.dps },
] as const;

const read = (value: number): string => String(value < 100 ? Math.round(value * 10) / 10 : Math.round(value));
const share = (value: number, full: number): number => Math.min(1, Math.max(0, value / full));

/** The figures a fit is judged on, as they are and as they would become. */
export function fitFigures(before: HangarStatPanel, after: HangarStatPanel | null): FitFigure[] {
  const gains = GAINS.map(({ key, label, full, of }): FitFigure => {
    const from = of(before);
    const to = of(after ?? before);
    // A change lost in rounding ("27 → 27") reads as a mistake.
    const changed = read(to) !== read(from);
    return {
      key,
      label,
      value: read(from),
      after: changed ? read(to) : null,
      trend: !changed ? "none" : to > from ? "better" : "worse",
      warn: false,
      // A bar is never clipped: what goes past its end stretches the scale instead.
      fraction: share(from, Math.max(full, from, to)),
      afterFraction: share(to, Math.max(full, from, to)),
    };
  });
  const now = after ?? before;
  const [used, uses] = [Math.round(before.powerDrawTotal), Math.round(now.powerDrawTotal)];
  const supply = Math.round(now.powerCapacity);
  return [...gains, {
    key: "power",
    label: "POWER",
    value: uses === used ? `${used} / ${supply}` : String(used),
    after: uses === used ? null : `${uses} / ${supply}`,
    // Drawing more power is the price of every module, not a loss by itself.
    trend: "none",
    warn: now.powerOverSubscribed,
    fraction: share(used, supply),
    afterFraction: share(uses, supply),
  }];
}
