import { describe, expect, it } from "vitest";
import type { ConfigService, ModuleSnapshot } from "@space-arena/shared";
import { TURN_SIGN_FOR_SCREEN_RIGHT } from "../chaseCamera.js";
import { carriesFlag, firstBoostModuleIndex, isTextEntry } from "./FlightControls.js";
import {
  flightKeyOf,
  keyHeld,
  keyLetter,
  learnKeyboard,
  learnKeyLetter,
  numberKeyOf,
  steerFromStick,
} from "./flightInput.js";

/**
 * The pure input math behind the flight controls. The turn SIGN is checked against the
 * camera's geometry in `chaseCamera.test.ts`; here is the shaping around it.
 */
describe("steerFromStick", () => {
  /** A stick 100 px in radius with no deadzone and no curve, unless the case says so. */
  const steer = (dx: number, dy: number, deadzone = 0, expo = 1, invert = false) =>
    steerFromStick(dx, dy, 100, deadzone, expo, invert);

  it("turns the way the thumb goes, and climbs when it is pushed up the screen", () => {
    expect(steer(100, 0).turn).toBe(TURN_SIGN_FOR_SCREEN_RIGHT);
    expect(steer(-100, 0).turn).toBe(-TURN_SIGN_FOR_SCREEN_RIGHT);
    // Screen y grows downward.
    expect(steer(0, -100).pitchStick).toBe(1);
    expect(steer(0, 100).pitchStick).toBe(-1);
  });

  it("treats a small push as a resting thumb, and stretches the rest back to the rim", () => {
    expect(steer(0, 0, 0.1)).toEqual({ turn: 0, pitchStick: 0 });
    expect(steer(10, 0, 0.1)).toEqual({ turn: 0, pitchStick: 0 });
    // Halfway through the LIVE travel (0.1 → 1) is half a turn, not 0.55.
    expect(Math.abs(steer(55, 0, 0.1).turn)).toBeCloseTo(0.5, 9);
    expect(Math.abs(steer(100, 0, 0.1).turn)).toBeCloseTo(1, 9);
  });

  it("never turns harder than the rim, however far the thumb goes", () => {
    expect(Math.abs(steer(900, 0).turn)).toBe(1);
  });

  it("keeps the direction of the thumb: the curve bends how hard, not which way", () => {
    const straight = steer(50, -50);
    const curved = steer(50, -50, 0, 2);
    expect(Math.hypot(straight.turn, straight.pitchStick)).toBeCloseTo(Math.SQRT1_2, 9);
    expect(Math.hypot(curved.turn, curved.pitchStick)).toBeCloseTo(0.5, 9);
    expect(curved.pitchStick / curved.turn).toBeCloseTo(straight.pitchStick / straight.turn, 9);
  });

  it("inverts the climb only, and by sign only", () => {
    const normal = steer(40, -60, 0.1, 1.4);
    const inverted = steer(40, -60, 0.1, 1.4, true);
    expect(inverted.turn).toBe(normal.turn);
    expect(inverted.pitchStick).toBeCloseTo(-normal.pitchStick, 12);
  });
});

describe("keys", () => {
  it("are read by their place, so the same fingers fly on every keyboard", () => {
    // On an AZERTY board the key left of S prints Q, and its code is still KeyA.
    expect(flightKeyOf("KeyA")).toBe("left");
    expect(flightKeyOf("KeyD")).toBe("right");
    expect(flightKeyOf("ArrowUp")).toBe("up");
    expect(flightKeyOf("ShiftLeft")).toBe("boost");
    expect(flightKeyOf("KeyW")).toBe("faster");
    expect(flightKeyOf("KeyS")).toBe("slower");
    expect(flightKeyOf("Space")).toBe("guns");
    expect(flightKeyOf("KeyE")).toBe("missiles");
    expect(flightKeyOf("KeyP")).toBeNull();
    expect(flightKeyOf("Enter")).toBeNull();
  });

  it("knows whether any of the keys for an action is down", () => {
    const down = new Set(["ArrowRight", "KeyS"]);
    expect(keyHeld(down, "right")).toBe(true);
    expect(keyHeld(down, "slower")).toBe(true);
    expect(keyHeld(down, "left")).toBe(false);
  });

  it("prints the letter this keyboard has there, once it knows", async () => {
    expect(keyLetter("KeyW")).toBe("W");
    // The first press of it tells, on any browser.
    expect(learnKeyLetter("KeyW", "z")).toBe(true);
    expect(learnKeyLetter("KeyW", "Z")).toBe(false);
    expect(keyLetter("KeyW")).toBe("Z");
    expect([learnKeyLetter("Space", " "), learnKeyLetter("KeyE", "Dead")]).toEqual([false, false]);
    // Some browsers know the whole board; one that does not, or will not say, is no trouble.
    await learnKeyboard({ keyboard: { getLayoutMap: () => Promise.resolve(new Map([["KeyW", "w"], ["KeyS", "o"]])) } });
    expect([keyLetter("KeyW"), keyLetter("KeyS")]).toEqual(["W", "O"]);
    await learnKeyboard({ keyboard: { getLayoutMap: () => Promise.reject(new Error("not allowed")) } });
    await learnKeyboard({});
    learnKeyLetter("KeyS", "s");
    expect(keyLetter("KeyS")).toBe("S");
  });

  it("numbers the row above the letters, whatever it prints", () => {
    expect(numberKeyOf("Digit1")).toBe(1);
    expect(numberKeyOf("Digit9")).toBe(9);
    expect(numberKeyOf("Digit0")).toBeNull();
    expect(numberKeyOf("Numpad1")).toBeNull();
  });

  it("belong to a text field while one is being typed in", () => {
    for (const tag of ["input", "textarea", "select"]) expect(isTextEntry(document.createElement(tag))).toBe(true);
    expect(isTextEntry(document.createElement("canvas"))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });
});

describe("firstBoostModuleIndex", () => {
  const module = (hardpointIndex: number, moduleId: string): ModuleSnapshot => ({
    hardpointIndex,
    moduleId,
    state: "retracted",
    energy: 0,
    energyCapacity: 0,
    stateTimer: 0,
    cycleTimer: 0,
    channeling: false,
    shieldPool: 0,
  });

  it("finds the engine that carries the afterburner, by its block rather than its family", () => {
    const configs = {
      get: (_type: string, id: string) =>
        id.startsWith("module.engine") ? { family: "engine", boost: { speedMult: 1.7 } } : { family: "laser" },
    } as unknown as ConfigService;
    const engine = module(7, "module.engine-earth-eng1");
    expect(firstBoostModuleIndex(configs, [module(0, "module.laser-mk1"), engine, module(9, engine.moduleId)])).toBe(1);
    expect(firstBoostModuleIndex(configs, [module(0, "module.laser-mk1")])).toBe(-1);
  });
});

/** A flag carrier has no afterburner: `resolveBoostMult` in the sim refuses it. */
describe("carriesFlag", () => {
  const flag = (carrierId: number | null) => ({ carrierId }) as never;

  it("is true only for the ship that is holding a flag", () => {
    const snapshot = { flags: [flag(null), flag(7)] };
    expect(carriesFlag(snapshot, 7)).toBe(true);
    expect(carriesFlag(snapshot, 3)).toBe(false);
    expect(carriesFlag({ flags: [] }, 7)).toBe(false);
  });
});
