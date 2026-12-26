import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimEvent, Snapshot } from "@space-arena/shared";
import {
  DAMAGE_FULL_VISIBLE_DISTANCE,
  DAMAGE_HIDDEN_DISTANCE,
  FloatingDamageText,
  arcHeight,
  critPop,
  damageDistanceOpacity,
  formatDamageAmount,
} from "./FloatingDamageText.js";

const PLAYER = 1;
const ENEMY = 2;
const TEAMMATE = 3;

/** Teams matter now: colour reads which SIDE took the hit, not who threw it. */
function snapshot(x = 40): Snapshot {
  return {
    ships: [
      { id: PLAYER, team: 0, pos: { x: 0, y: 0, z: 0 } },
      { id: ENEMY, team: 1, pos: { x, y: 2, z: 8 } },
      { id: TEAMMATE, team: 0, pos: { x: -10, y: 1, z: 4 } },
    ],
  } as unknown as Snapshot;
}

/** Projection that always succeeds on-screen, so a test isolates distance alone. */
function fixedProject(_x: number, _y: number, _z: number, out: { x: number; y: number; behind: boolean }): boolean {
  out.x = 30;
  out.y = 40;
  out.behind = false;
  return true;
}

function damage(amount: number, crit?: true): SimEvent {
  return { type: "damage", targetId: ENEMY, sourceId: PLAYER, amount, damageType: "kinetic", isAsteroid: false, ...(crit && { crit }) };
}

describe("FloatingDamageText", () => {
  // Whole numbers only (2026-08-14): a beam's per-tick fraction used to show as
  // "2.5" and read as noise. Rounding never reaches 0 — `add()` has already
  // rejected a non-positive hit, so anything that gets here landed.
  it("formats every value as a whole number", () => {
    expect(formatDamageAmount(0.04)).toBe("1");
    expect(formatDamageAmount(0.5)).toBe("1");
    expect(formatDamageAmount(2.34)).toBe("2");
    expect(formatDamageAmount(2.5)).toBe("3");
    expect(formatDamageAmount(24.4)).toBe("24");
    expect(formatDamageAmount(24.6)).toBe("25");
  });

  it("fades a value out between the full-visible and hidden distances", () => {
    expect(damageDistanceOpacity(0)).toBe(1);
    expect(damageDistanceOpacity(DAMAGE_FULL_VISIBLE_DISTANCE)).toBe(1);
    expect(damageDistanceOpacity(450)).toBeCloseTo(0.5, 6);
    expect(damageDistanceOpacity(DAMAGE_HIDDEN_DISTANCE)).toBe(0);
    expect(damageDistanceOpacity(9999)).toBe(0);
    // An unplaceable point must never blank a value that is really in view.
    expect(damageDistanceOpacity(Number.NaN)).toBe(1);
  });

  it("never spawns a label for a hit beyond the hidden distance", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, { project: fixedProject });
    // Seed the viewer/ship positions the way a live frame does: the enemy sits
    // 600 units out, past the 500-unit cutoff.
    text.update(snapshot(600), snapshot(600), 1, 16);
    text.consumeEvents([damage(7)]);
    text.update(snapshot(600), snapshot(600), 1, 16);
    expect(root.querySelector(".hud-damage-number:not([hidden])")).toBeNull();
    text.dispose();
  });

  it("dims a label inside the fade band and retires one that drifts out of range", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, { project: fixedProject });
    text.update(snapshot(450), snapshot(450), 1, 16);
    text.consumeEvents([damage(7)]);
    text.update(snapshot(450), snapshot(450), 1, 16);
    const label = root.querySelector<HTMLElement>(".hud-damage-number:not([hidden])")!;
    // Halfway through the band; its age has not begun to count.
    expect(Number(label.style.opacity)).toBeCloseTo(0.5, 2);
    // The same ship drifts past the cutoff: its label goes, slot and all.
    text.update(snapshot(600), snapshot(600), 1, 16);
    expect(root.querySelector(".hud-damage-number:not([hidden])")).toBeNull();
    text.dispose();
  });

  it("never fades own-ship damage — the player edge is at zero range", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, null);
    text.update(snapshot(900), snapshot(900), 1, 16);
    text.consumeEvents([
      { type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 9, damageType: "energy", isAsteroid: false },
    ]);
    text.update(snapshot(900), snapshot(900), 1, 16);
    const label = root.querySelector<HTMLElement>(".hud-damage-number:not([hidden])")!;
    expect(label.textContent).toBe("9");
    expect(Number(label.style.opacity)).toBeGreaterThan(0.9);
    text.dispose();
  });

  it("wires hull and shield events into distinct, pooled labels and merges rapid hits", () => {
    const root = document.createElement("div");
    const project = vi.fn((x: number, _y: number, _z: number, out: { x: number; y: number; behind: boolean }) => {
      out.x = x * 2;
      out.y = 100;
      out.behind = false;
      return true;
    });
    const text = new FloatingDamageText(root, PLAYER, { project });
    text.consumeEvents([damage(3), damage(4), {
      type: "shieldAbsorb", targetId: ENEMY, sourceId: PLAYER, hardpointIndex: 0, amount: 4, hullAvoided: 2, damageType: "energy",
    }]);
    text.update(snapshot(), snapshot(), 1, 16);

    const labels = root.querySelectorAll<HTMLElement>(".hud-damage-number:not([hidden])");
    expect(labels).toHaveLength(2);
    expect(labels[0]?.textContent).toBe("7");
    expect(labels[0]?.classList.contains("hull")).toBe(true);
    expect(labels[0]?.classList.contains("hostile")).toBe(true);
    expect(labels[1]?.classList.contains("shield")).toBe(true);
    // A shield label quotes the damage AVOIDED (`hullAvoided`), never the charge
    // the shield spent (`amount`). The fixture deliberately gives the two
    // different values so this cannot pass by coincidence: the 4 points of
    // reserve an energy hit costs only ever saved 2 points of hull.
    expect(labels[1]?.textContent).toBe("2");
    expect(project).toHaveBeenCalled();
    text.dispose();
  });

  it("uses the player-edge convention and the threat tint for own-ship damage", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, null);
    text.consumeEvents([{ type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 9, damageType: "energy", isAsteroid: false }]);
    text.update(snapshot(), snapshot(), 1, 16);
    const label = root.querySelector<HTMLElement>(".hud-damage-number:not([hidden])")!;
    expect(label.classList.contains("friendly")).toBe(true);
    expect(label.textContent).toBe("9");
    text.dispose();
  });

  // The owner's rule (2026-08-06): my side bleeding is an alarm, so a
  // TEAMMATE's damage reads the same red as my own — never the neutral white
  // reserved for damage landing on the enemy.
  it("colours a teammate's damage as threat and an enemy's as information", () => {
    const root = document.createElement("div");
    // Off-ship values need a projection; only own-ship damage uses the edge.
    const text = new FloatingDamageText(root, PLAYER, {
      project: (_x, _y, _z, out) => {
        out.x = 30;
        out.y = 40;
        out.behind = false;
        return true;
      },
    });
    // Seed the team lookup the way a live frame does, then take the hits.
    text.update(snapshot(), snapshot(), 1, 16);
    text.consumeEvents([
      { type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 5, damageType: "energy", isAsteroid: false },
      { type: "damage", targetId: ENEMY, sourceId: PLAYER, amount: 6, damageType: "energy", isAsteroid: false },
    ]);
    text.update(snapshot(), snapshot(), 1, 16);

    const labels = root.querySelectorAll<HTMLElement>(".hud-damage-number:not([hidden])");
    expect(labels).toHaveLength(2);
    const takenHit = [...labels].find((el) => el.textContent === "5")!;
    const dealtHit = [...labels].find((el) => el.textContent === "6")!;
    expect(takenHit.classList.contains("friendly")).toBe(true);
    expect(dealtHit.classList.contains("hostile")).toBe(true);
    text.dispose();
  });

  // Owner's rule (2026-08-15): the board is the PLAYER's fight. Ten ships
  // trading hits produced labels for exchanges the player cannot act on, and
  // they competed with the two numbers that decide the next move.
  it("ignores damage the player neither dealt nor took", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, {
      project: (_x, _y, _z, out) => {
        out.x = 30;
        out.y = 40;
        out.behind = false;
        return true;
      },
    });
    text.update(snapshot(), snapshot(), 1, 16);
    text.consumeEvents([
      // A teammate and an enemy duelling somewhere else on the map.
      { type: "damage", targetId: TEAMMATE, sourceId: ENEMY, amount: 5, damageType: "energy", isAsteroid: false },
      { type: "damage", targetId: ENEMY, sourceId: TEAMMATE, amount: 6, damageType: "energy", isAsteroid: false },
      { type: "shieldAbsorb", targetId: TEAMMATE, sourceId: ENEMY, hardpointIndex: 0, amount: 8, hullAvoided: 4, damageType: "energy" },
      // An unattributed hit on someone else — no source to claim it either.
      { type: "damage", targetId: TEAMMATE, sourceId: null, amount: 7, damageType: "kinetic", isAsteroid: false },
    ]);
    text.update(snapshot(), snapshot(), 1, 16);

    expect(root.querySelectorAll(".hud-damage-number:not([hidden])")).toHaveLength(0);
    text.dispose();
  });

  it("expires labels after their lifetime", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, { project: (_x, _y, _z, out) => {
      out.x = 20;
      out.y = 20;
      out.behind = false;
      return true;
    } });
    text.consumeEvents([damage(3)]);
    text.update(snapshot(), snapshot(), 1, 1101);
    expect(root.querySelector(".hud-damage-number:not([hidden])")).toBeNull();
    text.dispose();
  });

  it("caps the DOM pool and evicts the oldest live label when saturated", () => {
    const root = document.createElement("div");
    const text = new FloatingDamageText(root, PLAYER, null);
    const events: SimEvent[] = [];
    for (let i = 0; i < 40; i++) {
      // The player's own hits: only damage they dealt or took reaches the pool.
      events.push({ type: "damage", targetId: 100 + i, sourceId: PLAYER, amount: 1, damageType: "kinetic", isAsteroid: false });
    }
    text.consumeEvents(events);
    expect(root.querySelectorAll(".hud-damage-number")).toHaveLength(32);
    expect(root.querySelectorAll(".hud-damage-number:not([hidden])")).toHaveLength(32);
    text.dispose();
  });

  describe("one number for every hit, and a big one for a critical strike", () => {
    let root: HTMLDivElement;
    let text: FloatingDamageText;
    const shown = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(".hud-damage-number:not([hidden])")];
    const said = (): string[] => shown().map((label) => label.textContent ?? "");
    /** `ms` of frames, 60 a second, with the enemy in view or gone. */
    const wait = (ms: number, now = snapshot()): void => {
      for (let t = 0; t < ms; t += 1000 / 60) text.update(now, now, 1, 1000 / 60);
    };

    beforeEach(() => {
      root = document.createElement("div");
      text = new FloatingDamageText(root, PLAYER, { project: fixedProject });
      wait(20);
    });
    afterEach(() => text.dispose());

    it("gives a held trigger a number per shot, not one that grows", () => {
      for (let shot = 0; shot < 4; shot++) {
        text.consumeEvents([damage(9)]);
        wait(150);
      }
      expect(said()).toEqual(["9", "9", "9", "9"]);
      // Side by side: no two in a row on the same side of the ship.
      const x = shown().map((label) => Number(/translate\((-?\d+)px/.exec(label.style.transform)![1]) - 30);
      expect(x.map(Math.sign)).toEqual([-1, 1, -1, 1]);
    });

    it("adds up what lands together, which even the fastest cannon does by twos", () => {
      text.consumeEvents([damage(9), damage(5)]);
      expect(said()).toEqual(["14"]);
      for (let shot = 0; shot < 6; shot++) {
        text.consumeEvents([damage(9)]);
        wait(66);
      }
      expect(said().length).toBeGreaterThan(2);
    });

    it("keeps a critical strike apart from everything else, another one included", () => {
      text.consumeEvents([damage(9), damage(18, true), damage(9), damage(20, true)]);
      expect(said()).toEqual(["18", "18", "20"]);
      expect(shown().map((label) => label.classList.contains("crit"))).toEqual([false, true, true]);
    });

    it("throws an ordinary number up and to one side, and lets it drop back as it fades", () => {
      text.consumeEvents([damage(9)]);
      const seen: Array<[x: number, y: number, opacity: number]> = [];
      for (let step = 0; step < 10; step++) {
        wait(100);
        const [, x, y] = /translate\((-?\d+)px, (-?\d+)px\)/.exec(shown()[0]!.style.transform)!;
        seen.push([Number(x), Number(y), Number(shown()[0]!.style.opacity)]);
      }
      const x = seen.map(([at]) => at);
      expect([...x].sort((one, other) => other - one)).toEqual(x); // ever further to its side
      const top = Math.min(...seen.map(([, y]) => y));
      expect(top).toBeLessThan(40 - 19 * 3);
      expect(seen.at(-1)![1]).toBeGreaterThan(top + 5);
      expect([seen[3]![2], seen.at(-1)![2]].map((o) => o === 1)).toEqual([true, false]);
      expect(arcHeight(0)).toBeCloseTo(0, 9);
    });

    it("tells a laser from a cannon by its colour, and keeps the two apart", () => {
      text.consumeEvents([damage(9), { ...damage(8), damageType: "energy" } as SimEvent, { ...damage(30), damageType: "hybrid" } as SimEvent]);
      expect(shown().map((label) => [label.textContent, label.classList.contains("spell")])).toEqual([["9", false], ["38", true]]);
    });

    it("swells to twice its size in an instant, then hangs over the ship and outlasts the others", () => {
      expect([critPop(0), critPop(50), critPop(150), critPop(250), critPop(900)]).toEqual([1, 2, 1.5, 1, 1]);
      text.consumeEvents([damage(9), damage(18, true)]);
      wait(45);
      const [plain, crit] = shown();
      expect(plain!.style.transform).not.toContain("scale");
      expect(Number(/scale\((.+)\)/.exec(crit!.style.transform)![1])).toBeGreaterThan(1.8);
      wait(250);
      expect(crit!.style.transform).not.toContain("scale");
      const placed = crit!.style.transform;
      wait(400);
      expect(crit!.style.transform).toBe(placed);
      wait(500);
      expect(said()).toEqual(["18"]);
      expect(crit!.style.transform).not.toBe(placed);
      wait(800);
      expect(said()).toEqual([]);
    });

    it("pushes the older ones up when critical strikes come in a row", () => {
      for (let shot = 0; shot < 6; shot++) {
        text.consumeEvents([damage(18, true)]);
        wait(120);
      }
      const at = shown().map((label) => /translate\((-?\d+)px, (-?\d+)px\)/.exec(label.style.transform)!.slice(1).map(Number) as [number, number]);
      expect(at).toHaveLength(6);
      for (const side of [at.filter(([x]) => x < 30), at.filter(([x]) => x > 30)]) {
        expect(side).toHaveLength(3);
        const heights = side.map(([, y]) => y); // oldest first, so highest first
        // No closer than the numbers are tall.
        expect(heights[1]! - heights[0]!).toBeGreaterThanOrEqual(29);
        expect(heights[2]! - heights[1]!).toBeGreaterThanOrEqual(29);
      }
    });

    it("shows a strike that a shield stopped, in the shield's own colour", () => {
      text.consumeEvents([{ type: "shieldAbsorb", targetId: ENEMY, sourceId: PLAYER, hardpointIndex: 0, amount: 30, hullAvoided: 15, damageType: "energy", crit: true }]);
      expect(shown()[0]!.className).toBe("hud-damage-number shield hostile spell crit");
    });

    it("still shows the hit that destroyed the ship", () => {
      const gone = { ships: snapshot().ships.filter((ship) => ship.id !== ENEMY) } as unknown as Snapshot;
      text.consumeEvents([damage(40, true)]);
      wait(100, gone);
      expect(said()).toEqual(["40"]);
    });
  });
});
