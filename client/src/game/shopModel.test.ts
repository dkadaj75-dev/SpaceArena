import { describe, expect, it } from "vitest";
import type { ConfigService, ConfigType, ModuleConfig } from "@space-arena/shared";
import { FakeOwnershipStore } from "./__fixtures__/ownershipStoreFake.js";
import { shopConfigs } from "./__fixtures__/shopContent.js";
import {
  matchesShopFilter,
  moduleGroups,
  paintEntries,
  priceLabel,
  selectedCosmeticId,
  selectionValueFor,
  shipEntries,
} from "./shopModel.js";

const configs = shopConfigs();

/**
 * The shipped fixture gives every module `requiresLevel: 1`, which is the one
 * case that proves nothing about a level gate. This re-levels them in place —
 * locally, because the fixture is shared with the Hangar's suites.
 */
function configsRequiring(levels: Record<string, number>): ConfigService {
  return {
    get: () => undefined,
    getAll: (type: ConfigType) =>
      type === "module"
        ? configs.getAll<ModuleConfig>("module").map((mod) => ({ ...mod, requiresLevel: levels[mod.id] ?? mod.requiresLevel }))
        : configs.getAll(type),
  } as unknown as ConfigService;
}

describe("shop price chips", () => {
  it("renders the authored value and says FREE only at zero", () => {
    // The buy step is real, only the cost is not: FREE is what a 0 reads as,
    // never a state the shop invents.
    expect(priceLabel(0)).toBe("FREE");
    expect(priceLabel(-5)).toBe("FREE");
    expect(priceLabel(250)).toBe("250 cr");
  });
});

describe("shop ships tab", () => {
  it("marks the owned hull OWNED and the rest BUY, with key stat chips", () => {
    const store = new FakeOwnershipStore({ ships: ["ship.interceptor"] });
    const entries = shipEntries(configs, store);
    expect(entries.map((e) => [e.id, e.state])).toEqual([
      ["ship.brawler", "buy"],
      ["ship.interceptor", "owned"],
    ]);
    const interceptor = entries.find((e) => e.id === "ship.interceptor")!;
    expect(interceptor.sub).toBe("light hull");
    expect(interceptor.price).toBe(0);
    expect(interceptor.chips).toEqual([
      { label: "Hull", value: "120" },
      { label: "Speed", value: "27" },
      { label: "Turn", value: "3.0" },
      { label: "Power", value: "10" },
    ]);
  });
});

describe("shop modules tab", () => {
  it("groups by family, ladders by level, and carries the authored price", () => {
    const store = new FakeOwnershipStore({ modules: ["module.laser-mk1"] });
    const groups = moduleGroups(configs, store);
    expect(groups.map((g) => g.title)).toEqual(["kinetic", "laser"]);
    const laser = groups.find((g) => g.title === "laser")!;
    expect(laser.entries.map((e) => [e.name, e.state, e.price])).toEqual([
      ["Pulse Laser Mk I", "owned", 0],
      ["Pulse Laser Mk II", "buy", 250],
    ]);
    // Chips come from moduleSummary so the shop and the Hangar picker agree.
    expect(laser.entries[0]!.chips[0]).toEqual({ label: "DPS", value: "5" });
  });

  it("carries the requirement the SERVER enforces, not the family ladder position", () => {
    // Finding 44: the card printed `module.level` — a Mk I/Mk II/Mk III rung —
    // as "LV 2", and the purchase was refused with "requires level 3".
    const configs = configsRequiring({ "module.laser-mk2": 3 });
    const groups = moduleGroups(configs, new FakeOwnershipStore());
    const laser = groups.find((g) => g.title === "laser")!;
    const [mk1, mk2] = laser.entries;
    expect(mk2!.requiresLevel).toBe(3);
    expect(mk2!.sub).toBe("laser · Requires Lv 3");
    // A gate of 1 is no gate: it neither shows nor blocks.
    expect(mk1!.requiresLevel).toBeUndefined();
    expect(mk1!.sub).toBe("laser");
  });

  it("asks for no credits and no level while the shop is free (progression.freeShop)", () => {
    const base = configsRequiring({ "module.laser-mk2": 3 });
    const free = {
      ...base,
      getAll: (type: ConfigType) => (type === "progression" ? [{ freeShop: true }] : base.getAll(type)),
    } as unknown as ConfigService;
    const entries = (from: ConfigService) => moduleGroups(from, new FakeOwnershipStore()).flatMap((g) => g.entries);
    expect(entries(base).some((e) => e.price > 0 && e.requiresLevel !== undefined)).toBe(true);
    for (const entry of entries(free)) {
      expect(entry.price, entry.id).toBe(0);
      expect(entry.requiresLevel, entry.id).toBeUndefined();
      expect(entry.state, entry.id).toBe("buy");
      expect(entry.sub).not.toContain("Lv");
    }
  });

  it("ignores ownership of modules the pack no longer ships (2026-08-22)", () => {
    // A player who bought a transformer before the family was retired still has
    // the purchase row, and the API still hands the id back in `owned.modules`.
    // The shop is a projection of the CATALOGUE — it lists what exists and asks
    // ownership about each one — so a dead id has nothing to attach to and can
    // neither add a phantom row nor wedge the list. Verified rather than
    // assumed, because the opposite shape (iterate what is OWNED, look up the
    // config) would have thrown on every one of these rows.
    const live = new FakeOwnershipStore({ modules: ["module.laser-mk1"] });
    const withGhosts = new FakeOwnershipStore({
      modules: ["module.laser-mk1", "module.transformer-stock", "module.engine-civ", "module.sensors-basic"],
    });
    expect(moduleGroups(configs, withGhosts)).toEqual(moduleGroups(configs, live));
  });
});

describe("shop paints tab", () => {
  it("exposes exactly one ownership-aware target hull", () => {
    const store = new FakeOwnershipStore({
      ships: ["ship.interceptor", "ship.brawler"],
      cosmetics: ["cosmetic.paint-interceptor-crimson", "cosmetic.paint-interceptor-lance"],
    });
    const entries = paintEntries(configs, store);
    const crimson = entries.find((e) => e.id === "cosmetic.paint-interceptor-crimson")!;
    const lance = entries.find((e) => e.id === "cosmetic.paint-interceptor-lance")!;
    expect(crimson.sub).toBe("Fits Interceptor");
    expect(crimson.target).toMatchObject({ shipId: "ship.interceptor", owned: true });
    expect(lance.sub).toBe("Fits Interceptor");
    expect(lance.target.shipId).toBe("ship.interceptor");
  });

  it("hides hulls the pilot does not own", () => {
    const store = new FakeOwnershipStore({ ships: ["ship.interceptor"] });
    const base = paintEntries(configs, store).find((e) => e.id === "cosmetic.paint-brawler-standard")!;
    expect(base.target).toMatchObject({ shipId: "ship.brawler", owned: false });
  });

  it("states are BUY unbought, OWNED bought, EQUIPPED once worn", () => {
    const store = new FakeOwnershipStore({
      ships: ["ship.interceptor"],
      cosmetics: ["cosmetic.paint-interceptor-standard", "cosmetic.paint-interceptor-crimson"],
      selections: { "ship.interceptor": "cosmetic.paint-interceptor-crimson" },
    });
    const byId = new Map(paintEntries(configs, store).map((e) => [e.id, e]));
    expect(byId.get("cosmetic.paint-interceptor-crimson")!.state).toBe("equipped");
    expect(byId.get("cosmetic.paint-interceptor-lance")!.state).toBe("buy");
    // Standard is owned by everyone — it is the authored look, not a purchase.
    expect(byId.get("cosmetic.paint-interceptor-standard")!.state).toBe("owned");
    expect(byId.get("cosmetic.paint-interceptor-crimson")!.target.equipped).toBe(true);
  });

  it("an absent selection reads as the hull-scoped base id", () => {
    const store = new FakeOwnershipStore({ ships: ["ship.interceptor"] });
    expect(selectedCosmeticId(store, "ship.interceptor")).toBe("cosmetic.paint-interceptor-standard");
    expect(selectionValueFor("cosmetic.paint-interceptor-standard")).toBe("cosmetic.paint-interceptor-standard");
  });

  it("a pack with no cosmetics yields an empty tab rather than throwing", () => {
    const store = new FakeOwnershipStore({ ships: ["ship.interceptor"] });
    expect(paintEntries(shopConfigs([]), store)).toEqual([]);
  });
});

describe("shop filter", () => {
  const entries = moduleGroups(configs, new FakeOwnershipStore()).flatMap((g) => g.entries);
  const matching = (query: string): string[] =>
    entries.filter((e) => matchesShopFilter(e, query)).map((e) => e.name);

  it("matches the name and the family line, case- and space-insensitively", () => {
    expect(matching("autocannon")).toEqual(["Autocannon Mk I"]);
    // "kinetic" is as likely a search as the weapon's own name.
    expect(matching("KINETIC")).toEqual(["Autocannon Mk I"]);
    expect(matching("  laser ")).toEqual(["Pulse Laser Mk I", "Pulse Laser Mk II"]);
  });

  it("shows everything for an empty query and nothing for a miss", () => {
    expect(matching("")).toHaveLength(entries.length);
    expect(matching("torpedo")).toEqual([]);
  });
});
