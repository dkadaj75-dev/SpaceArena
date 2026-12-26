import { describe, expect, it } from "vitest";
import type { ModuleConfig } from "@space-arena/shared";
import { fitFigures, mainFigure, moduleChoices, slotName, statsOnShip } from "./hangarDeck.js";
import type { HangarStatPanel } from "./hangarStats.js";

/** The hangar panel's words and numbers. The screen itself is covered in `screens/Hangar.test.ts`. */

const module = (id: string, family: string, more: object = {}): ModuleConfig =>
  ({ id, name: id, family, level: 1, price: 0, activation: { deployTime: 0, retractTime: 0 }, ...more }) as unknown as ModuleConfig;

const panel = (over: Partial<HangarStatPanel> = {}): HangarStatPanel => ({
  hullMax: 145,
  shield: 0,
  nominalSpeed: 22,
  dps: 12,
  crit: 0.1,
  powerCapacity: 12,
  powerDrawTotal: 6,
  unpowered: [],
  ...over,
});

describe("slot names", () => {
  it("says where on the ship a socket is", () => {
    expect(slotName("hp-wing-l")).toBe("Left wing");
    expect(slotName("hp-nose-r")).toBe("Right nose");
    expect(slotName("hp-spine")).toBe("Spine");
    expect(slotName("in-engine")).toBe("Engine");
    expect(slotName("in-countermeasure")).toBe("Decoys");
    expect(slotName("in-core")).toBe("Core");
    expect(slotName("odd")).toBe("odd");
  });
});

describe("the choice of modules", () => {
  const all = [
    module("module.shield-mk1", "shield"),
    module("module.laser-mk2", "laser", { price: 350 }),
    module("module.missile-mk1", "missile"),
    module("module.laser-burst", "laser", { price: 900 }),
    module("module.laser-mk1", "laser"),
    module("module.engine-mk1", "engine"),
  ];
  const ids = (modules: readonly ModuleConfig[]): string[] => modules.map((m) => m.id.replace("module.", ""));

  it("offers only what the socket takes: guns first, each kind from cheap to dear", () => {
    const { owned, locked } = moduleChoices(all, ["laser", "missile", "shield"], () => true);
    expect(ids(owned)).toEqual(["laser-mk1", "laser-mk2", "laser-burst", "missile-mk1", "shield-mk1"]);
    expect(locked).toEqual([]);
  });

  it("keeps what the pilot has apart from what they do not", () => {
    const { owned, locked } = moduleChoices(all, ["laser", "shield"], (m) => m.id === "module.shield-mk1");
    expect(ids(owned)).toEqual(["shield-mk1"]);
    expect(ids(locked)).toEqual(["laser-mk1", "laser-mk2", "laser-burst"]);
  });
});

describe("a module's numbers on one ship", () => {
  it("quotes the damage THIS ship gets out of a gun, not the one on its label", () => {
    const gun = module("module.gun", "laser", { fire: { mode: "held", range: 80, cycleTime: 0.5, damage: 9 }, power: { draw: 2 } });
    const stats = statsOnShip(gun, panel({ dps: 39.6 }));
    expect(stats[0]).toEqual({ label: "DPS", value: "39.6" });
    expect(mainFigure(stats)).toBe("DPS 39.6");
  });

  it("leads with what a shield can stop", () => {
    const shield = module("module.shield", "shield", { mitigation: { damageReduction: 0.8 }, energy: { capacity: 60, drawPerSec: 0, rechargePerSec: 5 }, power: { draw: 3 } });
    const stats = statsOnShip(shield, panel({ shield: 165 }));
    expect(mainFigure(stats)).toBe("Shield 165");
    expect(stats.map((s) => s.label)).not.toContain("Tank");
  });

  it("says what a system changes, and is plain about one that changes nothing", () => {
    const engine = module("module.engine", "engine", { passives: [{ target: "core.engine.nominalSpeed", op: "mul", value: 1.15 }] });
    expect(mainFigure(statsOnShip(engine, panel()))).toBe("Speed +15%");
    expect(mainFigure(statsOnShip(module("module.stock", "generator"), panel()))).toBe("Standard");
  });
});

describe("before / after", () => {
  const byKey = (before: HangarStatPanel, after: HangarStatPanel | null) =>
    Object.fromEntries(fitFigures(before, after).map((figure) => [figure.key, figure]));

  it("reads the fit as it stands when nothing has changed", () => {
    const figures = fitFigures(panel(), null);
    expect(figures.map((f) => f.label)).toEqual(["HULL", "SHIELD", "SPEED", "DPS", "CRIT", "POWER"]);
    expect(figures.map((f) => f.value)).toEqual(["145", "0", "22", "12", "10%", "6 / 12"]);
    expect(figures.every((f) => f.after === null && f.trend === "none" && !f.warn && f.fraction === f.afterFraction)).toBe(true);
  });

  it("marks a change that helps as better and one that hurts as worse", () => {
    const { hull, dps, speed, crit } = byKey(panel(), panel({ hullMax: 185, dps: 9, crit: 0.225 }));
    expect(crit).toMatchObject({ value: "10%", after: "22.5%", trend: "better" });
    expect(hull).toMatchObject({ after: "185", trend: "better" });
    expect(hull!.afterFraction).toBeGreaterThan(hull!.fraction);
    expect(dps).toMatchObject({ after: "9", trend: "worse" });
    // Nothing moved the speed, so it says nothing rather than repeating itself.
    expect(speed).toMatchObject({ after: null, trend: "none" });
  });

  it("stays quiet about a change its own rounding would hide", () => {
    // Real, but "5 → 5 / 12" and "22 → 22" read as mistakes.
    const { power, speed } = byKey(panel({ powerDrawTotal: 4.6 }), panel({ powerDrawTotal: 5.4, nominalSpeed: 22.02 }));
    expect(power!.after).toBeNull();
    expect(speed!.after).toBeNull();
  });

  it("stretches a bar's scale rather than letting it run past its end", () => {
    const { dps } = byKey(panel({ dps: 300 }), panel({ dps: 600 }));
    expect(dps!.afterFraction).toBe(1);
    expect(dps!.fraction).toBeCloseTo(0.5, 9);
  });

  it("keeps POWER neutral until the fit asks for more than the ship has", () => {
    expect(byKey(panel(), panel({ powerDrawTotal: 9 })).power).toMatchObject({ value: "6", after: "9 / 12", trend: "none", warn: false });
    const over = panel({ powerDrawTotal: 15, unpowered: [1] });
    expect(byKey(panel(), over).power).toMatchObject({ after: "15 / 12", warn: true });
    // …and it keeps saying so once that fit is simply the fit.
    expect(byKey(over, null).power).toMatchObject({ value: "15 / 12", warn: true });
  });
});
