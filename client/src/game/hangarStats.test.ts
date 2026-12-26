import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfigService, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import { computeStatPanel } from "./hangarStats.js";

// Mirrors shared/src/sim/testutil.ts's fsLoader (that file lives inside the
// `shared` package and isn't part of its public `@space-arena/shared` export
// surface, so client tests load the real content pack the same way rather
// than reaching across package boundaries). Locates `content/` by walking up
// from `process.cwd()` instead of resolving against `import.meta.url`:
// vitest's `happy-dom` environment (this project's test env) rewrites
// `new URL(relative, import.meta.url)` through Vite's dev-server `/@fs/`
// asset-URL shim, so it never resolves back to a real `file:` URL there
// (the same pattern works fine in `shared`'s plain-"node" test environment).
function findContentDir(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "content", "manifest.json"))) return path.join(dir, "content");
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`content/manifest.json not found by walking up from ${start}`);
}
const CONTENT_DIR = findContentDir(process.cwd());
async function fsLoader(relPath: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(CONTENT_DIR, relPath), "utf8"));
}

let configs: ConfigService;
let interceptor: ShipConfig;

beforeAll(async () => {
  configs = new ConfigService(fsLoader);
  const result = await configs.load("manifest.json");
  if (!result.ok) throw new Error("test content failed to load: " + JSON.stringify(result.errors));
  // These cases assert that the panel ROLLS UP the fitted modules' authored
  // numbers. A hull's `core.combat` role profile scales exactly those (outgoing
  // damage, rate of fire, shield reserve) and is designer-tuned content the F10
  // tool writes, so a tuning pass must not turn this suite red. Strip it in
  // memory — `replace` never touches disk. (Mirrors `clearCombatProfiles` in
  // shared/src/sim/testutil.ts, which this package cannot import.)
  for (const ship of configs.getAll<ShipConfig>("ship")) {
    if (!ship.core.combat) continue;
    const core = { ...ship.core };
    delete (core as Record<string, unknown>)["combat"];
    const stripped = configs.replace({ ...ship, core });
    if (!stripped.ok) throw new Error("strip combat: " + JSON.stringify(stripped.errors));
  }
  interceptor = configs.get<ShipConfig>("ship", "ship.interceptor")!;
});

describe("computeStatPanel (Hangar stat panel)", () => {
  it("resolves base stats with an empty fit (no tanks, no dps)", () => {
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: [] });
    expect(panel.hullMax).toBe(interceptor.core.hull.base);
    // Nothing fitted, so nothing to stop a shot with and nothing to shoot.
    expect(panel.shield).toBe(0);
    expect(panel.dps).toBe(0);
  });

  it("adds up the guns of the default fitting", () => {
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: interceptor.defaultFitting });
    const laser = configs.get<ModuleConfig>("module", "module.laser-mk1")!;
    const missile = configs.get<ModuleConfig>("module", "module.missile-mk1")!;
    // The engine's boost bottle is a store of energy too, but no shield.
    expect(panel.shield).toBe(0);
    expect(panel.dps).toBeCloseTo(
      laser.fire!.damage / laser.fire!.cycleTime + missile.fire!.damage / missile.fire!.cycleTime,
      6,
    );
  });

  it("quotes the guns' critical strikes apart from their damage", () => {
    const quote = (...fittedModuleIds: string[]) => computeStatPanel(interceptor, configs, { fittedModuleIds });
    expect(quote().crit).toBeCloseTo(0.1, 9);
    expect(quote("module.laser-mk1", "module.sensors-sharpshooter-mk4").crit).toBeCloseTo(0.22, 9);
    expect(quote("module.laser-mk1", "module.sensors-sharpshooter-mk4").dps).toBeCloseTo(quote("module.laser-mk1").dps, 9);
    // Nominal damage is the other way to go.
    expect(quote("module.laser-mk1", "module.sensors-firecontrol-mk4").dps).toBeCloseTo(quote("module.laser-mk1").dps * 1.1, 9);
    // What only helps cannons does nothing for a laser, and half of it for a warhead.
    expect(quote("module.kinetic-longbarrel").crit).toBeCloseTo(0.16, 9);
    const mixed = quote("module.kinetic-longbarrel", "module.laser-mk1").crit;
    expect(mixed).toBeGreaterThan(0.1);
    expect(mixed).toBeLessThan(0.16);
  });

  it("quotes a gun at its rate while it fires, reloads aside", () => {
    const gun = configs.get<ModuleConfig>("module", "module.kinetic-mk1")!;
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: [gun.id] });
    expect(panel.dps).toBeCloseTo(gun.fire!.damage / gun.fire!.cycleTime, 6);
  });

  it("sums the tanks of a fit made entirely of shields", () => {
    // (computeStatPanel sums whatever it is handed; socket legality is the
    // Hangar's job, not the stat panel's.)
    const heavy = interceptor.defaultFitting.map(() => "module.shield-mk1");
    const shield = configs.get<ModuleConfig>("module", "module.shield-mk1")!;
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: heavy });
    expect(panel.shield).toBeCloseTo(shield.energy!.capacity * heavy.length, 6);
    expect(panel.dps).toBe(0); // a shield does not shoot
  });

  it("reflects fitted module passives (a battery deepens every shield)", () => {
    const withBattery = computeStatPanel(interceptor, configs, {
      fittedModuleIds: ["module.shield-mk1", "module.utility-capacitor-battery"],
    });
    const bare = computeStatPanel(interceptor, configs, { fittedModuleIds: ["module.shield-mk1"] });
    expect(withBattery.shield).toBeGreaterThan(bare.shield);
  });

  it("folds hull and engine modules in through the same resolveShipStats pipeline", () => {
    const better = computeStatPanel(interceptor, configs, {
      fittedModuleIds: ["module.engine-earth-eng4", "module.alloy-martian-p1"],
    });
    expect(better.hullMax).toBeCloseTo(interceptor.core.hull.base * 1.1, 6);
    expect(better.nominalSpeed).toBeCloseTo(interceptor.core.engine.nominalSpeed * 1.5 * 0.95, 6);
  });

  it("reports the power rail, and calls the stock fit comfortable (2026-07-31)", () => {
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: interceptor.defaultFitting });
    expect(panel.powerCapacity).toBeGreaterThan(0);
    expect(panel.powerDrawTotal).toBeLessThanOrEqual(panel.powerCapacity);
    expect(panel.unpowered).toEqual([]);
  });

  it("flags an over-subscribed fit without pretending it is illegal", () => {
    // A heavy gun and two heavy shields on a light hull: buildable, saveable,
    // and simply cannot run whole — which is exactly what the warning says.
    const fit = [...interceptor.defaultFitting];
    fit[0] = "module.laser-mk2";
    fit[1] = "module.shield-mk2";
    fit[2] = "module.shield-mk2";
    const panel = computeStatPanel(interceptor, configs, { fittedModuleIds: fit });
    expect(panel.powerDrawTotal).toBeGreaterThan(panel.powerCapacity);
    expect(panel.unpowered).toEqual([1, 2]);
  });

  it("names what the guns leave no power for, and never a gun", () => {
    // Six and a half twice is thirteen of fourteen: both fire, and the shield cannot be raised.
    const brawler = configs.get<ShipConfig>("ship", "ship.brawler")!;
    const panel = computeStatPanel(brawler, configs, {
      fittedModuleIds: ["module.laser-mk3", "module.shield-mk1", "module.laser-mk3", "module.engine-earth-eng1"],
    });
    expect(panel.unpowered).toEqual([1]);
    const armed = computeStatPanel(brawler, configs, { fittedModuleIds: ["module.laser-mk3", "module.laser-mk3", "module.laser-mk3"] });
    expect(armed.powerDrawTotal).toBeGreaterThan(armed.powerCapacity);
    expect(armed.unpowered).toEqual([]);
  });

  it("quotes the rail as a HULL property no alloy can widen (2026-08-22)", () => {
    const swap = (t: string) =>
      interceptor.defaultFitting.map((m) => (m?.startsWith("module.alloy-") ? t : m));
    const stock = computeStatPanel(interceptor, configs, { fittedModuleIds: swap("module.alloy-earth-p1") });
    const heavy = computeStatPanel(interceptor, configs, { fittedModuleIds: swap("module.alloy-martian-p4") });
    // The transformer used to feed the rail and this test used to prove it.
    // With that family retired the rail is authored on the airframe, so the
    // strongest alloy in the game moves the hull, the speed and the resists —
    // and leaves the power budget exactly where it found it.
    expect(heavy.powerCapacity).toBe(stock.powerCapacity);
    expect(heavy.powerDrawTotal).toBe(stock.powerDrawTotal);
    expect(heavy.hullMax).toBeGreaterThan(stock.hullMax);
  });

  it("shows the Earth alloy's 'Shields' column as a deeper shield", () => {
    const swap = (t: string) =>
      interceptor.defaultFitting.map((m) => (m?.startsWith("module.alloy-") ? t : m));
    const fit = (alloy: string) => {
      const ids = swap(alloy);
      ids[1] = "module.shield-mk1"; // the light hull's stock fit carries no shield
      return computeStatPanel(interceptor, configs, { fittedModuleIds: ids });
    };
    expect(fit("module.alloy-earth-p4").shield).toBeCloseTo(fit("module.alloy-earth-p1").shield * 1.2, 6);
  });

  it("is deterministic for identical inputs", () => {
    const a = computeStatPanel(interceptor, configs, { fittedModuleIds: interceptor.defaultFitting });
    const b = computeStatPanel(interceptor, configs, { fittedModuleIds: interceptor.defaultFitting });
    expect(a).toEqual(b);
  });
});
