// @vitest-environment happy-dom
import { ArcRotateCamera, NullEngine, PointerEventTypes, PointerInfo, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigService, ModuleConfig, ShipConfig } from "@space-arena/shared";
import { AssetRegistry } from "../../core/AssetRegistry.js";
import type { AuthService, AuthState } from "../../core/AuthService.js";
import type { ModelLoadQueue } from "../../core/modelLoadQueue.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import { FakeOwnershipStore } from "../__fixtures__/ownershipStoreFake.js";
import { COSMETICS } from "../__fixtures__/shopContent.js";
import { Hangar, type HangarOptions } from "./Hangar.js";
import { HangarStage } from "./HangarStage.js";

/**
 * The hangar, driven through what the pilot presses: slots, module cards, the
 * marks on the ship, the arrows and the tabs. The stage behind it is the real one
 * on a `NullEngine`; `hangarDeck.test.ts` covers the panel's arithmetic,
 * `hangarLayout.test.ts` the framing and `hangarLoadout.test.ts` the storage.
 */

// --- content -------------------------------------------------------------------

/** `kinetic-mk2` asks for more power than any of these ships has. */
const MODULES: ModuleConfig[] = [
  weapon("module.kinetic-mk1", "Autocannon Mk I", "kinetic", 120, 3),
  weapon("module.kinetic-mk2", "Autocannon Mk II", "kinetic", 400, 14),
  weapon("module.laser-mk1", "Pulse Laser Mk I", "laser", 0, 2),
  weapon("module.laser-mk2", "Pulse Laser Mk II", "laser", 250, 4),
  weapon("module.laser-burst", "Burst Emitter", "laser", 300, 3, 9),
  { ...system("module.shield-mk1", "Shield Mk I", "shield"), power: { draw: 4 } },
  system("module.reactor-mk1", "Reactor Mk I", "generator"),
  system("module.engine-mk1", "Engine Mk I", "engine"),
];

/** In the bay by id: the brawler first, then the interceptor, which is the starter. */
const SHIPS: ShipConfig[] = [
  ship("ship.interceptor", "Interceptor", "light", [
    socket("hp-nose", "hardpoint", ["laser", "kinetic"], 0),
    socket("hp-wing-l", "hardpoint", ["kinetic", "shield"], -1),
    socket("in-generator", "internal", ["generator"], 0),
  ], ["module.laser-mk1", null, null]),
  ship("ship.brawler", "Brawler", "heavy", [
    socket("hp-spine", "hardpoint", ["kinetic"], 0),
    socket("in-generator", "internal", ["generator"], 0),
  ], [null, null]),
];

function configs(): ConfigService {
  const byType: Record<string, { id: string }[]> = { ship: SHIPS, module: MODULES, cosmetic: COSMETICS };
  return {
    get: (type: string, id: string) => byType[type]?.find((entry) => entry.id === id),
    getAll: (type: string) => byType[type] ?? [],
  } as unknown as ConfigService;
}

// --- the hangar and what it stands on -----------------------------------------------

let engine: NullEngine;
let scene: Scene;
let assets: AssetRegistry;
let camera: ArcRotateCamera;
const mounted: Hangar[] = [];

const OWNED_MODULES = ["module.laser-mk1", "module.laser-burst", "module.kinetic-mk1", "module.kinetic-mk2", "module.shield-mk1", "module.reactor-mk1", "module.engine-mk1"];
const store = (seed: ConstructorParameters<typeof FakeOwnershipStore>[0] = {}): FakeOwnershipStore =>
  new FakeOwnershipStore({ ships: ["ship.interceptor", "ship.brawler"], modules: OWNED_MODULES, ...seed });

const signedOut = { status: "anonymous" } as AuthState;
const auth = (state: AuthState): AuthService =>
  ({ getState: () => state, getAccessToken: () => "token", onChange: () => () => undefined, refreshProfile: () => Promise.resolve() }) as unknown as AuthService;

function stageCamera(): TacticalCamera {
  camera = new ArcRotateCamera("hangarTest", 1, 1, 9, Vector3.Zero(), scene);
  return {
    camera,
    setHangarMode: vi.fn(),
    resetStageOrbit: vi.fn(),
    setStageViewport: vi.fn(),
    setStageRadiusRange: vi.fn(),
    stageAt: vi.fn(),
  } as unknown as TacticalCamera;
}

/** Every ship is already loaded, unless a test says otherwise. */
const loadedShips = (over: object = {}): ModelLoadQueue =>
  ({
    hasLoaded: () => true,
    loadBlocking: () => Promise.resolve(),
    prioritize: () => Promise.resolve(),
    enqueue: () => Promise.resolve(),
    dispose: () => undefined,
    ...over,
  }) as unknown as ModelLoadQueue;

const revealed = (): Promise<void> =>
  vi.waitFor(() => expect(document.querySelector(".hangar-loading-overlay")).toBeNull());

interface Mount extends Partial<HangarOptions> {
  /** The ship this pilot flies, and the one they were looking at earlier in this session. */
  main?: string;
  browsed?: string;
  state?: AuthState;
}

async function mount({ main, browsed, state = signedOut, ...over }: Mount = {}): Promise<Hangar> {
  if (main) localStorage.setItem("hangar.shipId", main);
  if (browsed) sessionStorage.setItem("hangar.browseShipId", browsed);
  const hangar = new Hangar(document.body, {
    scene,
    configs: configs(),
    auth: auth(state),
    camera: stageCamera(),
    ownership: store(),
    ownershipReady: () => Promise.resolve(),
    assets,
    models: loadedShips(),
    onClose: vi.fn(),
    onShop: vi.fn(),
    ...over,
  });
  mounted.push(hangar);
  hangar.show();
  await revealed();
  return hangar;
}

/** Leave the hangar and come back, as a trip to the menu or the shop does. */
async function reopen(hangar: Hangar): Promise<void> {
  hangar.hide();
  hangar.show();
  await revealed();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  engine = new NullEngine();
  scene = new Scene(engine);
  assets = new AssetRegistry(scene);
  // Nothing draws in these tests, so nothing can wait to be drawn.
  vi.spyOn(HangarStage.prototype, "drawn").mockResolvedValue();
});

afterEach(() => {
  for (const hangar of mounted.splice(0)) hangar.dispose();
  assets.dispose();
  scene.dispose();
  engine.dispose();
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// --- what is on the screen -------------------------------------------------------------

const all = <T extends HTMLElement>(selector: string): T[] => [...document.querySelectorAll<T>(selector)];
const one = <T extends HTMLElement = HTMLButtonElement>(selector: string): T => {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`nothing on the screen matches ${selector}`);
  return found;
};
const text = (selector: string): string | null | undefined => document.querySelector(selector)?.textContent;

const slot = (socketId: string): HTMLButtonElement => one(`.hangar-slot[data-socket="${socketId}"]`);
const fit = (): (string | null)[] => all(".hangar-slot").map((tile) => tile.querySelector(".hangar-slot-label")!.textContent);
const chosenSlot = (): (string | undefined)[] => all(".hangar-slot.open").map((tile) => tile.dataset["socket"]);
const card = (moduleId: string): HTMLButtonElement => one(`.hangar-card[data-module="${moduleId}"]`);
const cards = (state: string): (string | undefined)[] => all(`.hangar-card${state}`).map((c) => c.dataset["module"]);
const mark = (socketId: string): HTMLButtonElement => one(`.hangar-mark[data-socket="${socketId}"]`);
const figure = (key: string): string => {
  const cell = one<HTMLElement>(`.hangar-spec[data-key="${key}"]`);
  return [cell.querySelector(".hangar-spec-value"), cell.querySelector(".hangar-spec-after")].flatMap((n) => n?.textContent ?? []).join(" → ");
};
const arrow = (which: "prev" | "next"): HTMLButtonElement => one(`.hangar-stage-arrow.${which}`);
const tab = (id: string): HTMLButtonElement => one(`.hangar-tab[data-tab="${id}"]`);
const shipName = (): string | null | undefined => text(".hangar-ship-name");
const closeUp = (): boolean => one(".hangar-overlay").classList.contains("close-up");
/** A pointer coming over a card, or leaving it. */
const point = (node: HTMLElement, type: "pointerenter" | "pointerleave", pointerType = "mouse"): void => {
  node.dispatchEvent(Object.assign(new Event(type), { pointerType }));
};

const launch = (): unknown => JSON.parse(localStorage.getItem("hangar.moduleIds") ?? "null");
const loadouts = (): Record<string, unknown> => JSON.parse(localStorage.getItem("hangar.loadouts") ?? "{}") as Record<string, unknown>;

// --- tests --------------------------------------------------------------------------------

describe("fitting a ship", () => {
  it("shows every slot by its place on the ship, with one always chosen and what fits it below", async () => {
    await mount();
    expect(all(".hangar-slot-place").map((n) => n.textContent)).toEqual(["Nose", "Left wing", "Power"]);
    expect(fit()).toEqual(["Pulse Laser Mk I", "Empty", "Empty"]);
    expect(chosenSlot()).toEqual(["hp-nose"]);
    // What the pilot has, then what the shop still holds.
    expect(cards(":not(.locked)")).toEqual(["module.laser-mk1", "module.laser-burst", "module.kinetic-mk1", "module.kinetic-mk2"]);
    expect(cards(".locked")).toEqual(["module.laser-mk2"]);
    expect(cards(".fitted")).toEqual(["module.laser-mk1"]);
  });

  it("puts a module on the ship at the first tap, and saves it", async () => {
    const onLoadoutChanged = vi.fn();
    await mount({ onLoadoutChanged });
    card("module.laser-burst").click();

    expect(fit()[0]).toBe("Burst Emitter");
    expect(cards(".fitted")).toEqual(["module.laser-burst"]);
    expect(loadouts()["ship.interceptor"]).toEqual({ "0": "module.laser-burst" });
    expect(launch()).toEqual({ shipId: "ship.interceptor", moduleIds: ["module.laser-burst", null, null] });
    expect(onLoadoutChanged).toHaveBeenCalledTimes(1);
    // The slot stays chosen, so the next tap simply tries another one.
    expect(chosenSlot()).toEqual(["hp-nose"]);

    card("module.laser-burst").click();
    expect(onLoadoutChanged).toHaveBeenCalledTimes(1);
  });

  it("takes a module out again", async () => {
    await mount();
    one(".hangar-remove").click();
    expect(fit()).toEqual(["Empty", "Empty", "Empty"]);
    expect(loadouts()["ship.interceptor"]).toEqual({});
    expect(one(".hangar-remove").disabled).toBe(true);
  });

  it("lets one module fill two slots: owning it is a licence, not a crate", async () => {
    await mount();
    card("module.kinetic-mk1").click();
    slot("hp-wing-l").click();
    card("module.kinetic-mk1").click();
    expect(fit().slice(0, 2)).toEqual(["Autocannon Mk I", "Autocannon Mk I"]);
  });

  it("takes the pilot to the shop for a module they do not have", async () => {
    const onShop = vi.fn();
    await mount({ onShop });
    expect(card("module.laser-mk2").querySelector(".hangar-card-tag")!.textContent).toBe("250 cr");
    card("module.laser-mk2").click();
    expect(onShop).toHaveBeenCalledWith("Pulse Laser Mk II");
    expect(fit()[0]).toBe("Pulse Laser Mk I");
  });

  it("says which level a module waits for when that is what is missing", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("offline"))));
    const state = { status: "authed", profile: { level: 1, credits: 0 } } as unknown as AuthState;
    await mount({ state });
    expect(card("module.laser-mk2").querySelector(".hangar-card-tag")!.textContent).toBe("LEVEL 3");
  });
});

describe("before and after", () => {
  it("shows what a module under the mouse would change, and forgets it when the mouse leaves", async () => {
    await mount();
    expect(figure("dps")).toBe("5");
    point(card("module.laser-burst"), "pointerenter");
    expect(figure("dps")).toBe("5 → 9");
    expect(figure("power")).toBe("2 → 3 / 12");
    expect(text(".hangar-detail strong")).toBe("Burst Emitter");
    expect(fit()[0]).toBe("Pulse Laser Mk I");
    point(card("module.laser-burst"), "pointerleave");
    expect(figure("dps")).toBe("5");
    expect(text(".hangar-detail strong")).toBe("Pulse Laser Mk I");
  });

  it("does not guess at a finger, which acts instead of asking", async () => {
    await mount();
    point(card("module.laser-burst"), "pointerenter", "touch");
    expect(figure("dps")).toBe("5");
  });

  it("goes on comparing with the fit the slot was chosen on, until another slot is", async () => {
    await mount();
    card("module.laser-burst").click();
    expect(figure("dps")).toBe("5 → 9");
    card("module.laser-mk1").click();
    expect(figure("dps")).toBe("5");
    card("module.laser-burst").click();
    slot("hp-wing-l").click();
    expect(figure("dps")).toBe("9");
  });

  it("marks what asks for more power than is left, and says what it leaves without: never a gun", async () => {
    await mount();
    expect(cards(".heavy")).toEqual(["module.kinetic-mk2"]);
    card("module.kinetic-mk2").click();
    expect(loadouts()["ship.interceptor"]).toEqual({ "0": "module.kinetic-mk2" });
    // More than the ship has, and it fires all the same.
    expect(document.querySelector(".hangar-over")).toBeNull();
    expect(slot("hp-nose").classList.contains("unpowered")).toBe(false);
    slot("hp-wing-l").click();
    card("module.shield-mk1").click();
    expect(one<HTMLElement>('.hangar-spec[data-key="power"]').classList.contains("warn")).toBe(true);
    expect(text(".hangar-over")).toBe("Not enough power. Stays off: Shield Mk I");
    expect(slot("hp-wing-l").classList.contains("unpowered")).toBe(true);
    // Unwise, not forbidden.
    expect(loadouts()["ship.interceptor"]).toEqual({ "0": "module.kinetic-mk2", "1": "module.shield-mk1" });
  });
});

describe("the marks on the ship", () => {
  it("names every mount and what is on it", async () => {
    await mount();
    expect(all(".hangar-mark-tag").map((n) => [...n.children].map((c) => c.textContent))).toEqual([
      ["Nose", "Pulse Laser Mk I"], ["Left wing", "Empty"],
    ]);
    slot("hp-wing-l").click();
    card("module.kinetic-mk1").click();
    expect(mark("hp-wing-l").querySelector("b")!.textContent).toBe("Autocannon Mk I");
    expect(mark("hp-wing-l").classList.contains("open")).toBe(true);
  });

  it("goes up to a mount, and back out by the same mark, the button or Escape", async () => {
    await mount();
    mark("hp-wing-l").click();
    expect(chosenSlot()).toEqual(["hp-wing-l"]);
    expect(closeUp()).toBe(true);
    mark("hp-wing-l").click();
    expect(closeUp()).toBe(false);

    slot("hp-nose").click();
    expect(closeUp()).toBe(true);
    one(".hangar-whole").click();
    expect(closeUp()).toBe(false);

    slot("hp-nose").click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closeUp()).toBe(false);
  });

  it("stays back for a system inside the hull, which cannot be seen", async () => {
    await mount();
    mark("hp-wing-l").click();
    slot("in-generator").click();
    expect(closeUp()).toBe(false);
    expect(cards("")).toEqual(["module.reactor-mk1"]);
  });

  it("goes round to the back for the engine, which shows on the hull", async () => {
    const plain = SHIPS[0]!;
    const { sockets } = plain;
    const nozzles = [{ pos: [0, 0, -1.3], radius: 0.15, length: 2 }];
    SHIPS[0] = {
      ...plain,
      sockets: [...sockets, socket("in-engine", "internal", ["engine"], 0)],
      defaultFitting: [...plain.defaultFitting, "module.engine-mk1"],
      render: { ...plain.render, moduleStyle: "sleek", exhaust: { preset: "ion", nozzles } },
    } as ShipConfig;
    try {
      await mount();
      slot("in-engine").click();
      expect(closeUp()).toBe(true);
      expect(cards("")).toEqual(["module.engine-mk1"]);
      vi.spyOn(engine, "getDeltaTime").mockReturnValue(100);
      for (let i = 0; i < 60; i++) scene.onBeforeRenderObservable.notifyObservers(scene);
      // Behind the nozzle, looking the way the ship is pointed.
      expect(Math.sin(camera.alpha)).toBeLessThan(-0.5);
      slot("in-generator").click();
      expect(closeUp()).toBe(false);
    } finally {
      SHIPS[0] = plain;
    }
  });
});

describe("another ship", () => {
  it("walks the bay both ways round, each ship with its own slots", async () => {
    await mount();
    expect(shipName()).toBe("INTERCEPTOR");
    expect(text(".hangar-ship-class")).toBe("LIGHT SHIP");
    expect(all(".hangar-ship-dots i").map((dot) => dot.className)).toEqual(["", "active"]);

    arrow("next").click();
    expect([arrow("prev").disabled, arrow("next").disabled]).toEqual([true, true]);
    // Nothing draws a frame here: the change must land by the clock alone.
    await vi.waitFor(() => expect(shipName()).toBe("BRAWLER"), { timeout: 3000 });
    expect([arrow("prev").disabled, arrow("next").disabled]).toEqual([false, false]);
    expect(all(".hangar-ship-dots i").map((dot) => dot.className)).toEqual(["active", ""]);
    expect(all(".hangar-slot-place").map((n) => n.textContent)).toEqual(["Spine", "Power"]);

    arrow("prev").click();
    await vi.waitFor(() => expect(shipName()).toBe("INTERCEPTOR"), { timeout: 3000 });
  });

  it("stays on the ship while a finger drags across it: that turns the view", async () => {
    await mount();
    const at = (type: number, x: number) =>
      scene.onPointerObservable.notifyObservers(new PointerInfo(type, { clientX: x, clientY: 200, isPrimary: true } as never, null), type);
    for (const dx of [-150, 150]) {
      at(PointerEventTypes.POINTERDOWN, 300);
      at(PointerEventTypes.POINTERUP, 300 + dx);
      // A change of ship locks the arrows from its first frame.
      expect(arrow("next").disabled).toBe(false);
    }
    expect(shipName()).toBe("INTERCEPTOR");
  });

  it("offers a ship that is not yours for sale, and lets you fit it once it is", async () => {
    const ownership = store({ ships: ["ship.interceptor"] });
    await mount({ ownership });
    arrow("prev").click();
    await vi.waitFor(() => expect(shipName()).toBe("BRAWLER"), { timeout: 3000 });
    expect(all(".hangar-slot, .hangar-mark")).toEqual([]);
    expect(tab("modules").disabled).toBe(true);

    one(".hangar-buy").click();
    await vi.waitFor(() => expect(fit()).toEqual(["Empty", "Empty"]));
    expect(ownership.calls).toContain("buyShip:ship.brawler");
  });

  it("says so when a purchase is refused", async () => {
    await mount({ ownership: store({ ships: ["ship.interceptor"], failWith: "Not enough credits" }) });
    arrow("prev").click();
    await vi.waitFor(() => expect(shipName()).toBe("BRAWLER"), { timeout: 3000 });
    one(".hangar-buy").click();
    await vi.waitFor(() => expect(text(".hangar-error")).toBe("Not enough credits"));
  });

  it("changes what you fly only when you say so", async () => {
    await mount({ main: "ship.interceptor", browsed: "ship.brawler" });
    card("module.kinetic-mk1").click();
    expect(localStorage.getItem("hangar.shipId")).toBe("ship.interceptor");
    expect(launch()).toBeNull();

    one(".hangar-stage-action button").click();
    expect(localStorage.getItem("hangar.shipId")).toBe("ship.brawler");
    expect(launch()).toEqual({ shipId: "ship.brawler", moduleIds: ["module.kinetic-mk1", null] });
    expect(document.querySelector(".hangar-stage-action button")).toBeNull();
    expect(text(".hangar-badge.main")).toMatch(/active ship/i);
    // The marks are drawn again with it, and still say what is on them.
    expect(mark("hp-spine").querySelector("b")!.textContent).toBe("Autocannon Mk I");
  });
});

describe("paint", () => {
  it("shows this ship's paints with the one it wears, and puts on another", async () => {
    const ownership = store();
    await mount({ ownership });
    tab("paint").click();
    expect(all(".hangar-skin").map((s) => s.dataset["cosmetic"])).toEqual([
      "cosmetic.paint-interceptor-crimson", "cosmetic.paint-interceptor-lance", "cosmetic.paint-interceptor-standard",
    ]);
    expect(all(".hangar-skin.equipped")).toHaveLength(1);
    all(".hangar-skin")[0]!.click();
    await vi.waitFor(() => expect(all(".hangar-skin.equipped").map((s) => s.dataset["cosmetic"])).toEqual(["cosmetic.paint-interceptor-crimson"]));
    expect(ownership.calls).toContain("selectCosmetic:ship.interceptor:cosmetic.paint-interceptor-crimson");
  });
});

describe("loadouts", () => {
  it("keeps one for each ship, flown or not", async () => {
    const hangar = await mount({ main: "ship.interceptor" });
    slot("hp-wing-l").click();
    card("module.kinetic-mk1").click();
    sessionStorage.setItem("hangar.browseShipId", "ship.brawler");
    await reopen(hangar);
    card("module.kinetic-mk1").click();
    sessionStorage.setItem("hangar.browseShipId", "ship.interceptor");
    await reopen(hangar);
    expect(fit()).toEqual(["Pulse Laser Mk I", "Autocannon Mk I", "Empty"]);
    expect(loadouts()["ship.brawler"]).toEqual({ "0": "module.kinetic-mk1" });
  });

  it("takes an emptied ship at its word: it does not go back to the stock fit", async () => {
    const hangar = await mount();
    one(".hangar-remove").click();
    await reopen(hangar);
    expect(fit()).toEqual(["Empty", "Empty", "Empty"]);
  });

  it("uses the server's copy for a pilot who is signed in, and says when a change is refused", async () => {
    const answer = (body: unknown, ok = true): Response => ({ ok, status: ok ? 200 : 403, json: () => Promise.resolve(body) }) as unknown as Response;
    const fetched = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return Promise.resolve(answer({ error: { code: "module_locked", message: "Not your module" } }, false));
      if (url.endsWith("/api/fittings")) return Promise.resolve(answer({ fittings: [{ ship_id: "ship.interceptor", hardpointMap: { "1": "module.kinetic-mk1" } }] }));
      throw new Error(`the hangar asked for ${url}`);
    });
    vi.stubGlobal("fetch", fetched);
    await mount({ state: { status: "authed", profile: { level: 9, credits: 0 } } as unknown as AuthState });
    await vi.waitFor(() => expect(fit()).toEqual(["Empty", "Autocannon Mk I", "Empty"]));

    card("module.laser-mk1").click();
    await vi.waitFor(() => expect(text(".hangar-error")).toBe("Not your module"));
    const [url, init] = fetched.mock.calls.at(-1)!;
    expect(url).toContain("/api/fittings/ship.interceptor");
    expect(JSON.parse(String(init!.body))).toEqual({ hardpointMap: { "0": "module.laser-mk1", "1": "module.kinetic-mk1" } });
  });
});

describe("a visit", () => {
  it("opens on the ship you fly, not on where an earlier run left off", async () => {
    // What builds before 2026-08-23 wrote, and then obeyed for good.
    localStorage.setItem("hangar.browseShipId", "ship.interceptor");
    await mount({ main: "ship.brawler" });
    expect(shipName()).toBe("BRAWLER");
  });

  it("comes back to the ship you were looking at, within one session", async () => {
    const hangar = await mount({ main: "ship.interceptor" });
    arrow("next").click();
    await vi.waitFor(() => expect(shipName()).toBe("BRAWLER"), { timeout: 3000 });
    await reopen(hangar);
    expect(shipName()).toBe("BRAWLER");
    expect(localStorage.getItem("hangar.shipId")).toBe("ship.interceptor");
  });

  it("never opens on a ship that cannot be flown", async () => {
    await mount({ ownership: store({ ships: ["ship.interceptor"] }), main: "ship.interceptor", browsed: "ship.brawler" });
    expect(shipName()).toBe("INTERCEPTOR");
  });

  it("stays behind its loading screen until the ships have loaded", async () => {
    let loaded = (): void => undefined;
    const models = loadedShips({ loadBlocking: () => new Promise<void>((resolve) => { loaded = resolve; }) });
    const mounting = mount({ models });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector(".hangar-loading-overlay")).not.toBeNull();
    loaded();
    await mounting;
  });

  it("watches the scene once however often it is shown, and not at all once hidden", async () => {
    // Babylon takes an observer out a moment after it is removed.
    const watchers = (): number => scene.onBeforeRenderObservable.observers.length;
    const before = watchers();
    const hangar = await mount();
    hangar.show();
    await revealed();
    await vi.waitFor(() => expect(watchers()).toBe(before + 1));
    hangar.hide();
    await vi.waitFor(() => expect(watchers()).toBe(before));
    expect(hangar.isOpen).toBe(false);
  });

  it("never carries a half-finished change of ship into the next one", async () => {
    const hangar = await mount();
    arrow("next").click();
    await reopen(hangar);
    expect(arrow("next").disabled).toBe(false);
    expect(shipName()).toBe("INTERCEPTOR");
  });

  it("goes back to where it was opened from", async () => {
    const onClose = vi.fn();
    await mount({ onClose });
    one(".hangar-close").click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// --- content builders --------------------------------------------------------------------

function socket(id: string, kind: "hardpoint" | "internal", accepts: string[], x: number): unknown {
  return { id, kind, accepts, transform: { pos: [x, 0, 1] } };
}

function ship(id: string, name: string, cls: string, sockets: unknown[], defaultFitting: (string | null)[]): ShipConfig {
  return {
    id,
    type: "ship",
    version: 3,
    name,
    class: cls,
    core: {
      hull: { base: 120, resists: { kinetic: 0.1, energy: 0.1 } },
      engine: { nominalSpeed: 27, accel: 18, turnRate: 3 },
      power: { capacity: 12 },
      efficiency: { energyDraw: 1 },
      recharge: { multiplier: 1 },
      energyStore: { multiplier: 1 },
      sensors: { lockRange: 100, lockTimeSec: 1, coneDeg: 30 },
    },
    sockets,
    defaultFitting,
    render: { recipe: "procedural.arrowhead" },
    collider: { shape: "circle", radius: 1 },
  } as unknown as ShipConfig;
}

function weapon(id: string, name: string, family: string, price: number, draw: number, damage = 5): ModuleConfig {
  return {
    id,
    type: "module",
    version: 1,
    name,
    family,
    level: 1,
    price,
    requiresLevel: 3,
    activation: { deployTime: 0, retractTime: 0 },
    power: { draw },
    fire: { mode: "held", range: 80, cycleTime: 1, damage, damageType: "energy" },
    ui: { icon: family, label: name },
  } as unknown as ModuleConfig;
}

function system(id: string, name: string, family: string): ModuleConfig {
  return {
    id,
    type: "module",
    version: 1,
    name,
    family,
    level: 1,
    price: 0,
    requiresLevel: 1,
    activation: { deployTime: 0, retractTime: 0 },
    recharge: { multiplier: 1.2 },
    ui: { icon: family, label: name },
  } as unknown as ModuleConfig;
}
