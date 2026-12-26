import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModuleConfig, ModuleSnapshot, Order, ShipConfig, ShipSnapshot, ThemeConfig } from "@space-arena/shared";
import { fitted, fullFit, GUNS, PILOT_CONFIGS, pilotedShip, RACK } from "../__fixtures__/pilotedShip.js";
import { pointer } from "../__fixtures__/pointerLockFake.js";
import type { GameSession } from "../GameSession.js";
import {
  FlightButtons,
  formatRemainingSec,
  isGun,
  lowAmmoThreshold,
  moduleCaption,
  MODULE_FAMILY_COLOR_FALLBACKS,
  resolveModuleFamilyColor,
  type PilotActions,
} from "./FlightButtons.js";
import { FLIGHT_HUD_DEFAULTS, resolveFlightHudLayout } from "./flightHudLayout.js";
import { Throttle } from "./Throttle.js";

const LAYOUT = resolveFlightHudLayout(undefined, { width: 384, height: 832 });
const IDLE: PilotActions = { firing: 0, boosting: false, boostBlocked: false, speed: 0, refill: { shields: 2, others: 1 } };

describe("FlightButtons", () => {
  let root: HTMLDivElement;
  let orders: Order[];
  let throttle: Throttle;
  let pulls: number;
  let buttons: FlightButtons;

  const show = (modules: ModuleSnapshot[] = fullFit(), actions: Partial<PilotActions> = {}, ship: Partial<ShipSnapshot> = {}): void =>
    buttons.update(pilotedShip({ modules, ...ship }), { ...IDLE, ...actions });
  /** The button for a control, or for the module in a hardpoint. */
  const button = (of: string | number): HTMLElement =>
    root.querySelector<HTMLElement>(typeof of === "number" ? `[data-hardpoint="${of}"]` : `[data-hud-control="${of}"]`)!;
  const text = (of: string | number, part: string): string => button(of).querySelector(`.${part}`)!.textContent!;
  const ring = (of: string | number): string => button(of).style.getPropertyValue("--ring");
  const finger = (type: string, on: EventTarget, pointerId = 1, init: PointerEventInit = {}): void =>
    void on.dispatchEvent(pointer(type, { pointerId, pointerType: "touch", ...init }));
  const tap = (of: string | number): void => {
    finger("pointerdown", button(of));
    finger("pointerup", button(of));
  };

  beforeEach(() => {
    root = document.createElement("div");
    document.body.append(root);
    orders = [];
    pulls = 0;
    throttle = new Throttle(LAYOUT.throttle);
    const session = { order: (o: Order) => orders.push(o) } as unknown as GameSession;
    buttons = new FlightButtons(root, PILOT_CONFIGS, session, LAYOUT, throttle, () => void pulls++);
    buttons.applyLayout(LAYOUT, "touch");
    buttons.setEnabled(true);
    show();
  });
  afterEach(() => {
    buttons.dispose();
    document.body.replaceChildren();
  });

  it("puts every gun behind one FIRE, and gives a button to each thing that needs its own", () => {
    expect([buttons.guns, buttons.seekers]).toEqual([GUNS, RACK]);
    const shown = [...root.querySelectorAll<HTMLElement>(".hud-module-btn")].map((el) => el.dataset["hardpoint"] ?? el.dataset["hudControl"]);
    // Rack, shield and slow ray. A plate and an engine just work: nothing to press.
    expect(shown.sort()).toEqual(["2", "3", "4", "boost", "faster", "fire", "jettison", "slower"]);
  });

  it("pulls every gun with FIRE and one rack with its button, until that finger lifts", () => {
    const held = (): unknown[] => [buttons.fireHeld, buttons.racksHeld];
    finger("pointerdown", button("fire"), 1);
    expect(held()).toEqual([true, 0]);
    finger("pointerdown", button(2), 2);
    expect(held()).toEqual([true, RACK]);
    // The steering thumb lifting is not a release…
    finger("pointerup", document, 9);
    expect(held()).toEqual([true, RACK]);
    // …and a finger that slid off the button still is.
    finger("pointerup", document, 1);
    expect(held()).toEqual([false, RACK]);
    finger("pointercancel", document, 2);
    expect(held()).toEqual([false, 0]);
    // However short, that was one pull of the trigger.
    expect(pulls).toBe(1);
  });

  it("holds BOOST like a pedal, beside a thumb on the speed", () => {
    finger("pointerdown", button("boost"), 1);
    finger("pointerdown", button("slower"), 2);
    expect([buttons.boostHeld, buttons.speedHeld, throttle.percent]).toEqual([true, -1, 50]);
    finger("pointerup", document, 1);
    expect([buttons.boostHeld, buttons.speedHeld]).toEqual([false, -1]);
    finger("pointerup", document, 2);
    expect([buttons.speedHeld, throttle.percent]).toEqual([0, 50]);
  });

  it("switches a shield or an ability with a tap, by its own hardpoint", () => {
    tap(3);
    tap(4);
    expect(orders).toEqual([
      { kind: "moduleToggle", hardpointIndex: 3 },
      { kind: "moduleToggle", hardpointIndex: 4 },
    ]);
    expect([buttons.fireHeld, buttons.racksHeld]).toEqual([false, 0]);
    // A thumb that lands on it and slides away changed its mind.
    finger("pointerdown", button(3), 1, { clientX: 10 });
    finger("pointerup", button(3), 1, { clientX: 90 });
    expect(orders).toHaveLength(2);
  });

  it("throws the decoy, then counts down to the next one", () => {
    tap("jettison");
    expect(orders).toEqual([{ kind: "jettisonCountermeasure" }]);
    show([fitted(7, "module.flare", { cycleTimer: 2.5 })]);
    expect(button("jettison").classList).toContain("disabled");
    expect(text("jettison", "cooldown-secs")).toBe("3");
    expect(ring("jettison")).toBe("75");
    show([fitted(7, "module.flare")]);
    expect(button("jettison").classList).not.toContain("disabled");
    expect(text("jettison", "cooldown-secs")).toBe("");
  });

  it("does nothing for a dead pilot, and lets go of what was held", () => {
    finger("pointerdown", button("fire"));
    finger("pointerdown", button("faster"), 2);
    buttons.setEnabled(false);
    expect([buttons.fireHeld, buttons.speedHeld]).toEqual([false, 0]);
    tap(3);
    tap("jettison");
    buttons.tap(1);
    expect(orders).toEqual([]);
    buttons.setEnabled(true);
    finger("pointerdown", button("fire"));
    window.dispatchEvent(new Event("blur"));
    expect(buttons.fireHeld).toBe(false);
  });

  it("counts the rounds of all the guns together, and warns on the last of them", () => {
    expect(text("fire", "rounds")).toBe("24");
    const cannons = (a: number, b: number): ModuleSnapshot[] => [
      fitted(0, "module.cannon", { rounds: a }),
      fitted(1, "module.cannon", { rounds: b }),
    ];
    show(cannons(20, 12));
    expect(text("fire", "rounds")).toBe("32");
    expect(button("fire").classList).not.toContain("low-ammo");
    show(cannons(8, 4));
    expect(button("fire").classList).toContain("low-ammo");
    show(cannons(0, 0));
    expect(text("fire", "rounds")).toBe("DRY");
    // A laser has no magazine, so it gets no number rather than an invented one.
    show([fitted(1, "module.laser")]);
    expect(text("fire", "rounds")).toBe("");
  });

  it("only looks out of action when every gun is", () => {
    const reloading = fitted(0, "module.cannon", { state: "reloading", rounds: 0, stateTimer: 0.5 });
    show([reloading, fitted(1, "module.laser")]);
    expect(button("fire").classList).toContain("state-active");
    expect(button("fire").classList).not.toContain("dry");
    expect(text("fire", "rounds")).toBe("");
    expect(text("fire", "cooldown-secs")).toBe("");
    // The ring still shows the cannon on its way back: 2 s to reload, half a second left.
    expect(button("fire").classList).toContain("ring-reload");
    expect(ring("fire")).toBe("25");
    show([reloading]);
    expect(button("fire").classList).toContain("state-reloading");
    expect(text("fire", "rounds")).toBe("DRY");
    expect(text("fire", "cooldown-secs")).toBe("2");
    // An older server left a gun without power: cold for the whole match.
    show([fitted(0, "module.cannon", { state: "retracted" })]);
    expect(button("fire").classList).toContain("unpowered");
  });

  it("shows a rack's rounds, its wait between missiles, and whether it has a target", () => {
    expect(text(2, "rounds")).toBe("4");
    expect(button(2).classList).toContain("unarmable");
    show(fullFit(), {}, { locked: true });
    expect(button(2).classList).not.toContain("unarmable");
    show([fitted(2, "module.rack", { cycleTimer: 0.5 })]);
    expect(button(2).classList).toContain("ring-cooldown");
    expect(ring(2)).toBe("75");
    expect(text(2, "cooldown-secs")).toBe("0.5");
    show([fitted(2, "module.rack", { rounds: 1 })]);
    expect(button(2).classList).toContain("low-ammo");
  });

  it("shows a shield's charge, and the wait after it was shot down", () => {
    show([fitted(3, "module.shield", { state: "active", energy: 40 })]);
    expect(button(3).classList).toContain("ring-energy");
    expect(ring(3)).toBe("40");
    expect(button(3).classList).toContain("state-active");
    show([fitted(3, "module.shield", { state: "active", energy: 10 })]);
    expect(button(3).classList).toContain("ring-danger");
    show([fitted(3, "module.shield", { energy: 0, cycleTimer: 3 })]);
    expect(button(3).classList).toContain("ring-cooldown");
    expect(text(3, "cooldown-secs")).toBe("3");
  });

  it("counts down to when a shield that ran empty can come up again", () => {
    // Ready at 20 of 100, filling at 10 a second on a hull that doubles it.
    show([fitted(3, "module.shield", { energy: 5 })]);
    expect(button(3).classList).toContain("ring-cooldown");
    expect(ring(3)).toBe("25");
    expect(text(3, "cooldown-secs")).toBe("0.8");
    // The lockout after a break goes first while it is the longer of the two.
    show([fitted(3, "module.shield", { energy: 5, cycleTimer: 3 })]);
    expect(text(3, "cooldown-secs")).toBe("3");
  });

  it("counts down to when an afterburner that ran dry can be lit again", () => {
    show([fitted(6, "module.engine", { state: "active", energy: 5 })], { boosting: true });
    expect(button("boost").classList).toContain("ring-energy");
    expect(text("boost", "cooldown-secs")).toBe("");
    // Ready at 20 of 100, filling at 5 a second.
    show([fitted(6, "module.engine", { energy: 0 })]);
    expect(button("boost").classList).toContain("ring-cooldown");
    expect(ring("boost")).toBe("0");
    expect(text("boost", "cooldown-secs")).toBe("4");
    show([fitted(6, "module.engine", { energy: 15 })]);
    expect(ring("boost")).toBe("75");
    expect(text("boost", "cooldown-secs")).toBe("1");
    show([fitted(6, "module.engine", { energy: 20 })]);
    expect(button("boost").classList).toContain("ring-energy");
    expect(text("boost", "cooldown-secs")).toBe("");
  });

  it("shows the afterburner's tank and that a flag carrier has none, and hides without one", () => {
    show([fitted(6, "module.engine", { energy: 60 })], { boosting: true });
    expect(button("boost").classList).toContain("active");
    expect(ring("boost")).toBe("60");
    show([fitted(6, "module.engine")], { boostBlocked: true });
    expect(button("boost").classList).toContain("disabled");
    show([fitted(0, "module.cannon")]);
    expect(button("boost").hidden).toBe(true);
  });

  it("lights what is firing, whatever set it off", () => {
    show(fullFit(), { firing: 0b1, speed: -1 });
    expect(button("fire").classList).toContain("firing");
    expect(button(2).classList).not.toContain("firing");
    expect(button("slower").classList).toContain("pressed");
    expect(button("faster").classList).not.toContain("pressed");
    show(fullFit(), { firing: RACK });
    expect(button("fire").classList).not.toContain("firing");
    expect(button(2).classList).toContain("firing");
  });

  it("builds the buttons again for another fitting, even with as many modules", () => {
    show([fitted(0, "module.cannon"), fitted(3, "module.shield")]);
    expect(button("jettison")).toBeNull();
    show([fitted(0, "module.rack"), fitted(3, "module.shield")]);
    expect(button("fire")).toBeNull();
    expect([buttons.guns, buttons.seekers]).toEqual([0, 0b1]);
    expect(text(0, "slot-type")).toBe("MISSILE");
  });

  describe("with a mouse", () => {
    beforeEach(() => buttons.applyLayout(LAYOUT, "mouse"));

    it("says which key does what, in the corner of the hand that does it", () => {
      const row = (corner: string): string[] =>
        [...root.querySelectorAll<HTMLElement>(`${corner} > .hud-module-btn`)]
          .sort((a, b) => parseFloat(b.style.right) - parseFloat(a.style.right))
          .map((el) => `${el.querySelector(".slot-type")!.textContent} ${el.querySelector(".key")!.textContent}`.trim());
      expect(row(".hud-buttons.left")).toEqual(["SLOWER", "FASTER", "BOOST SHIFT"]);
      expect([...button("speed").querySelectorAll(".key")].map((el) => el.textContent)).toEqual(["S", "WHEEL", "W"]);
      expect(row(".hud-buttons:not(.left)")).toEqual(["FIRE CLICK", "MISSILE R-CLICK", "SHIELD 1", "SLOW 2", "DECOY 3"]);
      const bottoms = [...root.querySelectorAll<HTMLElement>(".hud-module-btn")].map((el) => el.style.bottom);
      expect(new Set(bottoms).size).toBe(1);
    });

    it("answers to those numbers", () => {
      for (const number of [1, 2, 3, 4]) buttons.tap(number);
      expect(orders).toEqual([
        { kind: "moduleToggle", hardpointIndex: 3 },
        { kind: "moduleToggle", hardpointIndex: 4 },
        { kind: "jettisonCountermeasure" },
      ]);
    });

    it("gives the thumbs their own layout back, without keys", () => {
      buttons.applyLayout(LAYOUT, "touch");
      expect(root.querySelectorAll(".key:not(:empty)")).toHaveLength(0);
      expect(root.querySelector(".hud-buttons.left")!.children).toHaveLength(0);
      const { fire, modules } = LAYOUT.buttons;
      expect(button("fire").style.right).toBe(`${fire.xPx - fire.sizePx / 2}px`);
      // Rack, shield, slow ray, then the decoy in the first place left free.
      expect(button("jettison").style.right).toBe(`${modules[3]!.xPx - modules[3]!.sizePx / 2}px`);
    });
  });
});

describe("the shipped ships", () => {
  const read = <T>(folder: string): T[] =>
    readdirSync(`content/${folder}`)
      .filter((file) => file.endsWith(".json"))
      .map((file) => JSON.parse(readFileSync(`content/${folder}/${file}`, "utf8")) as T);

  it("never have more to press than there are places under the thumb", () => {
    const pressed = new Set(
      read<ModuleConfig>("modules").filter((m) => !isGun(m) && (m.fire || m.mitigation || m.slow || m.repairField)).map((m) => m.family),
    );
    expect([...pressed].sort()).toEqual(["disruptor", "missile", "repair", "shield"]);
    const theme = JSON.parse(readFileSync("content/themes/default.json", "utf8")) as ThemeConfig;
    for (const ship of read<ShipConfig>("ships").filter((s) => s.type === "ship")) {
      const sockets = ship.sockets.filter((s) => s.kind !== "emitter" && s.accepts.some((family) => pressed.has(family)));
      expect(sockets.length, `${ship.id} has something to press`).toBeGreaterThan(0);
      expect(sockets.length, ship.id).toBeLessThanOrEqual(FLIGHT_HUD_DEFAULTS.buttons.modules.length);
      expect(sockets.length, ship.id).toBeLessThanOrEqual(theme.hud!.flight!.buttons!.modules!.length);
    }
  });
});

describe("what a button prints", () => {
  const named = (name: string, family: ModuleConfig["family"], shortName?: string) =>
    ({ id: "module.x", name, family, ui: shortName ? { shortName } : {} }) as unknown as ModuleConfig;

  it("is the kind of module, or its family when the word is too long to print whole", () => {
    expect(moduleCaption(named("Slow Ray Mk I", "disruptor"))).toBe("SLOW");
    expect(moduleCaption(named("Deflector Mk I", "shield"))).toBe("SHIELD");
    expect(moduleCaption(named("Deflector Mk I", "shield", "Ward"))).toBe("WARD");
  });

  it("counts whole seconds until the last one, then tenths", () => {
    expect([formatRemainingSec(6.2), formatRemainingSec(1), formatRemainingSec(0.42)]).toEqual(["7", "1", "0.4"]);
  });

  it("calls the last quarter of a magazine low, and never less than one round", () => {
    expect([lowAmmoThreshold(24), lowAmmoThreshold(4), lowAmmoThreshold(1)]).toEqual([6, 1, 1]);
  });

  it("wears the theme's colour for its family, or a built-in one", () => {
    const theme = { hud: { modules: { familyColors: { laser: "#123456" } } } } as unknown as ThemeConfig;
    expect(resolveModuleFamilyColor(theme, "laser")).toBe("#123456");
    expect(resolveModuleFamilyColor(theme, "shield")).toBe(MODULE_FAMILY_COLOR_FALLBACKS.shield);
    expect(resolveModuleFamilyColor(undefined, "repair")).toBe(MODULE_FAMILY_COLOR_FALLBACKS.repair);
  });
});
