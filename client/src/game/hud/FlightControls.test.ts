import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModuleSnapshot, Order, RepairGateSnapshot, ShipSnapshot, Snapshot } from "@space-arena/shared";
import { fitted, fullFit, GUNS, PILOT_CONFIGS, PILOT_SHIP_ID, pilotedShip, RACK } from "../__fixtures__/pilotedShip.js";
import { fakePointerLock, pointer } from "../__fixtures__/pointerLockFake.js";
import { TURN_SIGN_FOR_SCREEN_RIGHT } from "../chaseCamera.js";
import type { GameSession } from "../GameSession.js";
import { FlightControls, nearestRepairGate, type ControlSettings } from "./FlightControls.js";
import { resolveFlightHudLayout } from "./flightHudLayout.js";
import { setInputMode } from "./inputMode.js";

const LAYOUT = resolveFlightHudLayout(undefined, { width: 1024, height: 768 });
const SETTINGS: ControlSettings = { invertPitch: false, mouseSensitivity: 1, touchSensitivity: 1, aimHelp: true, autoFire: true, keepLevel: true };
type FlightOrder = Extract<Order, { kind: "flight" }>;

function world(phase: Snapshot["phase"], ship: Partial<ShipSnapshot> | null = {}, rest: Partial<Snapshot> = {}): Snapshot {
  return { phase, flags: [], elapsed: 0, ships: ship ? [pilotedShip(ship)] : [], ...rest } as unknown as Snapshot;
}

describe("nearestRepairGate", () => {
  const ship = { pos: { x: 0, y: 0, z: 0 }, team: 1 };
  const gate = (id: string, x: number, rest: Partial<RepairGateSnapshot> = {}): RepairGateSnapshot =>
    ({ id, pos: { x, y: 0, z: 0 }, team: null, charge: 1, patientId: null, ...rest }) as RepairGateSnapshot;

  it("points at the closest gate that would take this ship on now", () => {
    const far = gate("far", 90);
    const passedOver = [gate("charging", 10, { charge: 0.4 }), gate("busy", 20, { patientId: 7 }), gate("theirs", 30, { team: 0 })];
    expect(nearestRepairGate([...passedOver, far, gate("further", 120)], ship)).toBe(far);
    const ours = gate("ours", 40, { team: 1 });
    expect(nearestRepairGate([...passedOver, far, ours], ship)).toBe(ours);
    expect(nearestRepairGate(passedOver, ship)).toBeNull();
  });
});

describe("FlightControls", () => {
  let root: HTMLDivElement;
  let view: HTMLCanvasElement;
  let lock: ReturnType<typeof fakePointerLock>;
  let orders: Order[];
  let blocked: number;
  let session: GameSession;
  let controls: FlightControls;
  let now: number;
  /** Heading the camera looks along. */
  let looking: number;

  /** Frames against an unchanging world, a second of them unless told otherwise. */
  function fly(snapshot: Snapshot, frames = 60): void {
    for (let i = 0; i < frames; i++) {
      now += 1000 / 60;
      controls.update(snapshot, snapshot, 1, 1000 / 60, now);
    }
  }
  /** She touched the edge of the arena, and this is what it does to ships there. */
  const touchEdge = (rule: "damageAndBounce" | "warning" = "damageAndBounce", entityId = 1): void =>
    controls.consumeEvents([{ type: "boundaryHit", entityId, rule }], now);
  const flights = (): FlightOrder[] => orders.filter((o): o is FlightOrder => o.kind === "flight");
  const last = (): FlightOrder => flights().at(-1)!;
  const toggles = (): number => orders.filter((o) => o.kind === "moduleToggle").length;
  const key = (type: "keydown" | "keyup", code: string): boolean =>
    window.dispatchEvent(new KeyboardEvent(type, { code, cancelable: true }));
  const mark = (name: string): HTMLElement => root.querySelector<HTMLElement>(`.hud-${name}`)!;
  const button = (control: string): HTMLElement => root.querySelector<HTMLElement>(`[data-hud-control="${control}"]`)!;

  beforeEach(() => {
    root = document.createElement("div");
    view = document.createElement("canvas");
    document.body.append(root, view);
    lock = fakePointerLock(view);
    orders = [];
    blocked = 0;
    now = 1000;
    looking = 0;
    session = {
      order: (o: Order) => void orders.push(o),
      shipConfigIdFor: () => PILOT_SHIP_ID,
      displayNameFor: () => undefined,
      onFlightInputLost: null,
    } as unknown as GameSession;
    setInputMode("mouse");
    controls = new FlightControls(
      root,
      PILOT_CONFIGS,
      session,
      1,
      {
        inputSurface: view,
        project: (x, y, z, out) => {
          out.x = z;
          out.y = y;
          out.behind = x < 0;
          return true;
        },
        cameraView: () => {},
        // Straight behind a ship heading along +X, until a test turns it.
        cameraAxes: (out) => {
          Object.assign(out.forward, { x: Math.cos(looking), y: 0, z: Math.sin(looking) });
          Object.assign(out.up, { x: 0, y: 1, z: 0 });
          Object.assign(out.right, { x: Math.sin(looking), y: 0, z: -Math.cos(looking) });
          out.tanX = 1;
          out.tanY = 0.55;
        },
      },
      LAYOUT,
      () => void blocked++,
    );
    controls.setSettings(SETTINGS);
  });
  afterEach(() => {
    controls.dispose();
    lock.restore();
    setInputMode("mouse");
    document.body.replaceChildren();
  });

  describe("with a mouse", () => {
    const press = (buttons = 1): void => void view.dispatchEvent(pointer("pointerdown", { buttons }));
    const release = (): void => void window.dispatchEvent(pointer("pointerup", { buttons: 0 }));
    const takeControls = (): void => {
      fly(world("live"), 1);
      press();
      release();
    };

    it("waits for the pilot to click, says so, then flies by itself", () => {
      fly(world("live"));
      expect(last().throttle).toBe(0);
      expect(mark("invite").hidden).toBe(false);
      press();
      fly(world("live"));
      expect(last().throttle).toBe(1);
      expect(mark("invite").hidden).toBe(true);
      // The click that took the controls was not a shot…
      expect(flights().every((o) => o.triggers === 0)).toBe(true);
      release();
      // …the next one is, with every gun.
      press();
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
      release();
      fly(world("live"));
      expect(last().triggers).toBe(0);
    });

    it("turns her to where the mouse points, and marks both on the view", () => {
      takeControls();
      fly(world("live"));
      window.dispatchEvent(pointer("pointermove", { movementX: 100 }));
      fly(world("live"));
      const { aim } = last();
      expect(aim!.x).toBeGreaterThan(0.9);
      expect(aim!.z).toBeLessThan(-0.2); // the camera's right
      expect(last().turn).toBe(0);
      expect(mark("aim").hidden).toBe(false);
      expect(mark("aim").style.transform).not.toBe(mark("nose").style.transform);
    });

    it("stops her and gives the mouse back on Escape", () => {
      takeControls();
      fly(world("live"));
      key("keydown", "Escape");
      fly(world("live"));
      expect(last().throttle).toBe(0);
      expect(last().aim).toBeUndefined();
      expect(document.pointerLockElement).toBeNull();
      expect(mark("invite").hidden).toBe(false);
      expect(mark("aim").hidden).toBe(true);
    });

    it("can be flown with the keys alone, which hand back to the mouse where she points", () => {
      fly(world("live"));
      key("keydown", "KeyD");
      fly(world("live"));
      expect([last().turn, last().aim]).toEqual([TURN_SIGN_FOR_SCREEN_RIGHT, undefined]);
      looking = -1;
      fly(world("live", { heading: -1 }));
      key("keyup", "KeyD");
      fly(world("live", { heading: -1 }));
      expect(last().turn).toBe(0);
      expect(last().aim!.x).toBeCloseTo(Math.cos(-1), 2);
      expect(last().aim!.z).toBeCloseTo(Math.sin(-1), 2);
      key("keydown", "ArrowUp");
      fly(world("live"));
      expect(last().pitchStick).toBe(1);
      controls.setSettings({ ...SETTINGS, invertPitch: true });
      fly(world("live"));
      expect(last().pitchStick).toBe(-1);
    });

    it("lets the edge of the arena turn her back inside, and starts again from there", () => {
      takeControls();
      window.dispatchEvent(pointer("pointermove", { movementX: 100 }));
      fly(world("live"));
      expect(last().aim!.x).toBeGreaterThan(0.9);
      // Online the news comes first, and the nose only follows over the next frames.
      touchEdge();
      fly(world("live"), 12);
      expect([last().throttle, last().turn, last().aim]).toEqual([1, 0, undefined]);
      expect(mark("aim").hidden).toBe(true);
      // Inside again, while the camera still looks at the wall.
      const inward = world("live", { heading: 1.3 });
      window.dispatchEvent(pointer("pointermove", { movementX: 60 }));
      fly(inward);
      expect(last().aim).toBeUndefined();
      // The camera is behind her again: what the mouse did meanwhile is not held against her.
      looking = 1.2;
      fly(inward);
      expect(last().aim!.x).toBeCloseTo(Math.cos(1.3), 2);
      expect(last().aim!.z).toBeCloseTo(Math.sin(1.3), 2);
      expect(mark("aim").hidden).toBe(false);
    });

    it("lets the pilot steer away from an edge she keeps touching", () => {
      takeControls();
      fly(world("live"));
      let aimed = 0;
      for (let i = 0; i < 20; i++) {
        touchEdge();
        fly(world("live"), 12);
        if (!mark("aim").hidden) aimed++;
      }
      expect(aimed).toBeGreaterThan(8);
    });

    it("keeps the aim when somebody else is turned back, or the edge only warns", () => {
      takeControls();
      touchEdge("damageAndBounce", 2);
      touchEdge("warning");
      fly(world("live"), 1);
      expect(mark("aim").hidden).toBe(false);
    });

    it("starts a new life from where she points, not from the last one's aim", () => {
      takeControls();
      window.dispatchEvent(pointer("pointermove", { movementX: 150 }));
      fly(world("live"));
      expect(last().aim!.z).toBeLessThan(-0.3);
      fly(world("live", null));
      looking = 2;
      fly(world("live", { heading: 2 }));
      expect(last().aim!.x).toBeCloseTo(Math.cos(2), 2);
      expect(last().aim!.z).toBeCloseTo(Math.sin(2), 2);
    });

    it("brakes for as long as S is held", () => {
      takeControls();
      key("keydown", "KeyS");
      fly(world("live"));
      expect(last().throttle).toBe(0);
      key("keyup", "KeyS");
      fly(world("live"));
      expect(last().throttle).toBe(1);
    });

    it("eases off through a long hard turn, unless the pilot is boosting", () => {
      takeControls();
      fly(world("live"));
      expect(last().throttle).toBe(1);
      // The mark is held off to the side: she turns as hard as she can to come round to it.
      window.dispatchEvent(pointer("pointermove", { movementX: 150 }));
      fly(world("live"), 10);
      expect(last().throttle).toBe(1);
      fly(world("live"), 30);
      expect(last().throttle).toBeLessThan(0.5);
      // Nearly there.
      looking = Math.atan2(last().aim!.z, last().aim!.x);
      fly(world("live", { heading: looking }), 10);
      expect(last().throttle).toBe(1);
      // The keys turn her just as hard.
      key("keydown", "KeyD");
      fly(world("live"));
      expect(last().throttle).toBeLessThan(0.5);
      key("keydown", "ShiftLeft");
      const burning = world("live", { modules: fullFit().map((m) => (m.hardpointIndex === 6 ? { ...m, state: "active" as const } : m)) });
      fly(burning);
      expect([last().throttle, last().boost]).toEqual([1, true]);
    });

    it("fires missiles with the right button, and says once when there is no lock", () => {
      takeControls();
      press(2);
      fly(world("live"));
      expect(last().triggers).toBe(RACK);
      expect(blocked).toBe(1);
      release();
      fly(world("live", { locked: true }));
      press(2);
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(RACK);
      expect(blocked).toBe(1);
    });

    it("does not respawn shooting: a trigger held through death must be pressed again", () => {
      takeControls();
      press();
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
      fly(world("live", null)); // dead, and still holding it
      window.dispatchEvent(pointer("pointermove", { buttons: 1 }));
      fly(world("live"));
      expect([last().throttle, last().triggers]).toEqual([1, 0]);
      press();
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
    });

    it("never fires by itself: that is for thumbs", () => {
      takeControls();
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(0);
    });

    it("leaves the number row and the typing to whom they belong", () => {
      fly(world("live"));
      key("keydown", "Digit1");
      expect(orders.at(-1)).toEqual({ kind: "moduleToggle", hardpointIndex: 3 });
      const field = document.createElement("input");
      document.body.append(field);
      const before = orders.length;
      field.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit1", bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit1", ctrlKey: true }));
      expect(orders.length).toBe(before);
      // Space must not scroll the page or press the focused button.
      expect(key("keydown", "Space")).toBe(false);
      expect(key("keydown", "KeyP")).toBe(true);
    });

    it("takes the controls during the countdown, so GO is not spent reaching for them", () => {
      fly(world("countdown"));
      expect(mark("invite").hidden).toBe(false);
      press();
      release();
      key("keydown", "ShiftLeft");
      key("keydown", "Space");
      fly(world("countdown"));
      expect(orders).toHaveLength(0);
      fly(world("live"));
      expect(last().throttle).toBe(1);
      expect(toggles()).toBeGreaterThan(0); // a held key bites on GO…
      expect(flights().every((o) => o.triggers === 0)).toBe(true); // …never a trigger
    });

    it("gives the mouse back when the match is over", () => {
      takeControls();
      controls.release();
      expect(document.pointerLockElement).toBeNull();
      expect(mark("invite").hidden).toBe(true);
      expect(mark("nose").hidden).toBe(true);
    });
  });

  describe("with two thumbs", () => {
    const finger = (type: string, on: EventTarget, pointerId: number, clientX = 0, clientY = 0): void =>
      void on.dispatchEvent(pointer(type, { pointerType: "touch", pointerId, clientX, clientY }));

    beforeEach(() => setInputMode("touch"));

    it("waits for the first touch, then keeps flying whatever the thumbs do", () => {
      fly(world("live"));
      expect(last().throttle).toBe(0);
      expect(mark("invite").hidden).toBe(true); // there is nothing to click
      finger("pointerdown", view, 1, 200, 400);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([1, 0]);
      finger("pointermove", view, 1, 260, 400);
      fly(world("live"));
      expect(last().turn).toBe(TURN_SIGN_FOR_SCREEN_RIGHT);
      expect(last().aim).toBeUndefined();
      finger("pointerup", view, 1);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([1, 0]);
    });

    it("stops while the brake is held, with the other thumb still steering", () => {
      fly(world("live"), 1);
      finger("pointerdown", view, 1, 200, 400);
      finger("pointermove", view, 1, 260, 400);
      finger("pointerdown", button("brake"), 2);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([0, TURN_SIGN_FOR_SCREEN_RIGHT]);
      finger("pointerup", document, 2);
      fly(world("live"));
      expect(last().throttle).toBeGreaterThan(0);
    });

    it("steadies her on the target of a thumb that is steering, unless told not to", () => {
      const target = pilotedShip({ id: 2, team: 1, pos: { x: 60, y: 6, z: 0 } });
      const chase = world("live", { targetId: 2 });
      chase.ships.push(target);
      fly(chase, 1);
      finger("pointerdown", view, 1, 200, 400);
      finger("pointermove", view, 1, 240, 400);
      controls.setSettings({ ...SETTINGS, aimHelp: false });
      fly(chase);
      const own = last().turn;
      controls.setSettings(SETTINGS);
      fly(chase);
      expect(Math.abs(last().turn)).toBeLessThan(Math.abs(own) / 2);
      expect(last().pitchStick).toBeGreaterThan(0);
    });

    it("fires the guns by itself on a locked target, never the missiles", () => {
      fly(world("live"));
      expect(last().triggers).toBe(0);
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(GUNS);
      controls.setSettings({ ...SETTINGS, autoFire: false });
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(0);
      // FIRE still shoots at whatever is ahead.
      finger("pointerdown", button("fire"), 2);
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
    });

    it("draws itself for whichever the player reaches for", () => {
      fly(world("live"));
      expect(root.dataset["input"]).toBe("touch");
      setInputMode("mouse");
      fly(world("live"), 1);
      expect(root.dataset["input"]).toBe("mouse");
      expect(button("fire").querySelector(".key")!.textContent).toBe("CLICK");
    });
  });

  describe("the afterburner", () => {
    const withEngine = (patch: Partial<ModuleSnapshot>, rest?: Partial<Snapshot>): Snapshot =>
      world("live", { modules: [...fullFit().filter((m) => m.hardpointIndex !== 6), fitted(6, "module.engine", patch)] }, rest);
    const cold = withEngine({});
    const lit = withEngine({ state: "active" });

    it("burns for as long as it is held, asking the module once each way", () => {
      fly(cold, 1);
      key("keydown", "ShiftLeft");
      fly(cold, 6); // the answer takes a few frames to come back
      expect(orders.filter((o) => o.kind === "moduleToggle")).toEqual([{ kind: "moduleToggle", hardpointIndex: 6 }]);
      fly(lit);
      expect(toggles()).toBe(1);
      expect(last().boost).toBe(true);
      key("keyup", "ShiftLeft");
      fly(lit, 1);
      expect(toggles()).toBe(2);
      fly(cold);
      expect(toggles()).toBe(2);
      expect(last().boost).toBe(false);
    });

    it("asks again when nothing came of it", () => {
      key("keydown", "KeyW");
      fly(cold, 60);
      expect(toggles()).toBeGreaterThan(1);
    });

    it("stays out once the tank runs dry, until the next press", () => {
      key("keydown", "ShiftLeft");
      fly(cold, 1);
      fly(lit);
      const asked = toggles();
      fly(cold); // it went out by itself, and has recovered a little
      expect(toggles()).toBe(asked);
      key("keyup", "ShiftLeft");
      fly(cold, 1);
      key("keydown", "ShiftLeft");
      fly(cold, 1);
      expect(toggles()).toBe(asked + 1);
    });

    it("does not ask for what the sim would refuse: an empty tank, or a flag aboard", () => {
      key("keydown", "ShiftLeft");
      fly(withEngine({ energy: 5 }));
      expect(toggles()).toBe(0);
      const carrying = withEngine({}, { flags: [{ carrierId: 1, team: 1, state: "carried", pos: { x: 0, y: 0, z: 0 }, home: { x: 0, y: 0, z: 0 } }] } as unknown as Partial<Snapshot>);
      fly(carrying);
      expect(toggles()).toBe(0);
      expect(button("boost").classList).toContain("disabled");
    });
  });

  /**
   * Orders are LEVEL-triggered: the sim flies the last one it kept. These cover the
   * moments when it has kept none, and the pilot has not touched anything that would
   * make the controls send another.
   */
  describe("handing over", () => {
    beforeEach(() => {
      setInputMode("touch");
      fly(world("live"), 1);
      view.dispatchEvent(pointer("pointerdown", { pointerType: "touch", clientX: 200, clientY: 400 }));
      fly(world("live"), 1);
      window.dispatchEvent(pointer("pointerup", { pointerType: "touch" }));
      fly(world("live"));
    });

    it("tells a new hull what the last one was told", () => {
      expect(last().throttle).toBe(1);
      fly(world("live", null)); // dead
      const before = flights().length;
      fly(world("live"));
      expect(flights()).toHaveLength(before + 1);
      expect(last().throttle).toBe(1);
    });

    it("says it again when the launch run ends, for the sim dropped it meanwhile", () => {
      fly(world("live", { launchLocked: true }));
      const before = flights().length;
      fly(world("live"));
      expect(flights()).toHaveLength(before + 1);
      expect(last().throttle).toBe(1);
    });

    it("says it again when the session lost it", () => {
      const before = flights().length;
      session.onFlightInputLost?.();
      fly(world("live"));
      expect(flights()).toHaveLength(before + 1);
    });

    it("never leaves a gun firing or a key down behind a lost window", () => {
      key("keydown", "Space");
      key("keydown", "KeyD");
      fly(world("live"));
      expect([last().triggers, last().turn]).toEqual([GUNS, TURN_SIGN_FOR_SCREEN_RIGHT]);
      window.dispatchEvent(new Event("blur"));
      fly(world("live"));
      expect([last().triggers, last().turn]).toEqual([0, 0]);
    });
  });
});
