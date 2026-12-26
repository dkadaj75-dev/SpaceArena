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
const SETTINGS: ControlSettings = {
  invertPitch: false,
  mouseSensitivity: 1,
  touchSensitivity: 1,
  aimHelp: true,
  fireMode: "hold",
  speedControl: "buttons",
  keepLevel: true,
};
/** Every life starts at this speed. */
const START = 0.75;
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
  const typed = (code: string): void => {
    key("keydown", code);
    key("keyup", code);
  };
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

  describe("the marker a cannon is aimed by", () => {
    /** An enemy 48 ahead, crossing toward +Z at 36 a second: a round at 60 meets it 36.9° off the nose. */
    const LEAD = Math.asin(36 / 60);
    const crossing = (me: Partial<ShipSnapshot> = {}, foe: Partial<ShipSnapshot> = {}): Snapshot => {
      const snapshot = world("live", { targetId: 2, locked: true, ...me });
      snapshot.ships.push(pilotedShip({ id: 2, team: 1, pos: { x: 48, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 36 }, ...foe }));
      return snapshot;
    };
    const zOf = (name: string): number => Number(/translate\((-?[\d.]+)px/.exec(mark(name).style.transform)![1]);

    it.each(["touch", "mouse"] as const)("is there with %s, where the rounds and the ship meet", (mode) => {
      setInputMode(mode);
      fly(crossing(), 1);
      expect(mark("lead").hidden).toBe(false);
      expect(zOf("lead")).toBeCloseTo(120 * Math.sin(LEAD), 0);
      expect(mark("lead").classList).not.toContain("on");
      // The cross comes to it as she turns that way.
      fly(crossing({ heading: LEAD }), 1);
      expect(zOf("nose")).toBeCloseTo(zOf("lead"), 0);
      expect(mark("lead").classList).toContain("on");
    });

    it("lights up as soon as locked rounds follow it, and dead on without a lock", () => {
      fly(crossing({ heading: LEAD * 0.6 }), 1);
      expect(mark("lead").classList).toContain("on");
      fly(crossing({ heading: LEAD * 0.6, locked: false }), 1);
      expect(mark("lead").classList).not.toContain("on");
      fly(crossing({ heading: LEAD, locked: false }), 1);
      expect(mark("lead").classList).toContain("on");
    });

    it("sits on a ship that is not moving, and lights up with the cross on her", () => {
      fly(crossing({}, { velocity: { x: 0, y: 0, z: 0 } }), 1);
      expect(zOf("lead")).toBeCloseTo(0, 6);
      expect(mark("lead").classList).toContain("on");
    });

    it("is gone when no cannon can use it", () => {
      const hidden = (snapshot: Snapshot): boolean => {
        fly(crossing(), 1);
        fly(snapshot, 1);
        return mark("lead").hidden;
      };
      expect(hidden(world("live"))).toBe(true); // nobody in sight
      expect(hidden(crossing({}, { pos: { x: 95, y: 0, z: 0 } }))).toBe(true); // out of reach
      expect(hidden(crossing({}, { velocity: { x: 70, y: 0, z: 0 } }))).toBe(true); // never caught
      expect(hidden(crossing({ modules: fullFit().slice(1) }))).toBe(true); // a laser and missiles
      expect(hidden(crossing({ modules: [fitted(0, "module.cannon", { state: "retracted" })] }))).toBe(true);
      expect(hidden(world("ended"))).toBe(true);
    });

    it("is where the aim help holds a thumb, once she is locked", () => {
      setInputMode("touch");
      const pushed = (locked: boolean): number => {
        fly(crossing({ locked }), 1);
        key("keydown", "ArrowUp");
        fly(crossing({ locked }), 10);
        key("keyup", "ArrowUp");
        return last().turn;
      };
      expect(pushed(false)).toBeCloseTo(0, 1);
      expect(pushed(true)).toBeGreaterThan(0.1);
    });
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
      expect(last().throttle).toBe(START);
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
      expect([last().throttle, last().turn, last().aim]).toEqual([START, 0, undefined]);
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

    it("goes a step faster with W and slower with S, and keeps what was set", () => {
      takeControls();
      typed("KeyS");
      fly(world("live"));
      expect(last().throttle).toBe(0.5);
      typed("KeyW");
      typed("KeyW");
      fly(world("live"));
      expect(last().throttle).toBe(1);
      // Held, it runs all the way down: that is how to stop her.
      key("keydown", "KeyS");
      fly(world("live"), 90);
      expect(last().throttle).toBe(0);
      key("keyup", "KeyS");
      fly(world("live"));
      expect(last().throttle).toBe(0);
    });

    it("sets it more finely with the wheel", () => {
      takeControls();
      view.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fly(world("live"));
      expect(last().throttle).toBeCloseTo(0.7, 6);
      expect(button("speed").textContent).toContain("70%");
    });

    it("never changes the speed by itself, however long and hard she turns", () => {
      takeControls();
      window.dispatchEvent(pointer("pointermove", { movementX: 150 }));
      fly(world("live"), 120);
      expect(last().throttle).toBe(START);
      key("keydown", "KeyD");
      fly(world("live"), 120);
      expect(last().throttle).toBe(START);
    });

    it("comes back to the set speed after Escape, and to three quarters after a death", () => {
      takeControls();
      typed("KeyS");
      key("keydown", "Escape");
      fly(world("live"));
      expect(last().throttle).toBe(0);
      press();
      release();
      fly(world("live"));
      expect(last().throttle).toBe(0.5);
      fly(world("live", null));
      fly(world("live"));
      expect(last().throttle).toBe(START);
    });

    it("only takes the controls with the press that takes them", () => {
      controls.setSettings({ ...SETTINGS, fireMode: "toggle" });
      fly(world("live"));
      typed("KeyW");
      fly(world("live"));
      expect(last().throttle).toBe(START);
      key("keydown", "Escape");
      fly(world("live"));
      typed("Space");
      fly(world("live"));
      expect([last().throttle, last().triggers]).toEqual([START, 0]);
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
      expect([last().throttle, last().triggers]).toEqual([START, 0]);
      press();
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
    });

    it("fires from one press to the next when asked to, with the button or with Space", () => {
      controls.setSettings({ ...SETTINGS, fireMode: "toggle" });
      takeControls();
      fly(world("live"));
      expect(last().triggers).toBe(0); // that click took the controls
      press();
      release();
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
      expect(button("fire").classList).toContain("firing");
      typed("Space");
      fly(world("live"));
      expect(last().triggers).toBe(0);
      // Missiles are few: those are still held.
      press(2);
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(RACK);
      release();
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(0);
    });

    it("stops guns that were switched on when the pilot is gone, or changes their mind", () => {
      const on = (): void => {
        controls.setSettings({ ...SETTINGS, fireMode: "toggle" });
        press();
        release();
        fly(world("live"));
        expect(last().triggers).toBe(GUNS);
      };
      takeControls();
      on();
      key("keydown", "Escape");
      fly(world("live"));
      expect(last().triggers).toBe(0);
      takeControls();
      fly(world("live"));
      expect(last().triggers).toBe(0);
      on();
      fly(world("live", null)); // dead
      fly(world("live"));
      expect(last().triggers).toBe(0);
      on();
      window.dispatchEvent(new Event("blur"));
      fly(world("live"));
      expect(last().triggers).toBe(0);
      takeControls();
      on();
      controls.ceaseFire(); // a scene plays
      fly(world("live"));
      expect(last().triggers).toBe(0);
      on();
      controls.setSettings(SETTINGS);
      fly(world("live"));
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
      expect(last().throttle).toBe(START);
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

    it("flies at three quarters from the start, whatever the steering thumb does", () => {
      fly(world("live"));
      expect(last().throttle).toBe(START);
      expect(mark("invite").hidden).toBe(true); // there is nothing to click
      finger("pointerdown", view, 1, 200, 400);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([START, 0]);
      finger("pointermove", view, 1, 260, 400);
      fly(world("live"));
      expect(last().turn).toBe(TURN_SIGN_FOR_SCREEN_RIGHT);
      expect(last().aim).toBeUndefined();
      finger("pointerup", view, 1);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([START, 0]);
    });

    it("changes speed with one thumb while the other goes on steering", () => {
      fly(world("live"), 1);
      finger("pointerdown", view, 1, 200, 400);
      finger("pointermove", view, 1, 260, 400);
      // A tap between two frames counts all the same.
      finger("pointerdown", button("slower"), 2);
      finger("pointerup", document, 2);
      fly(world("live"));
      expect([last().throttle, last().turn]).toEqual([0.5, TURN_SIGN_FOR_SCREEN_RIGHT]);
      finger("pointerdown", button("faster"), 2);
      fly(world("live"), 90);
      expect(last().throttle).toBe(1);
      expect(button("faster").classList).toContain("disabled");
      expect(button("slower").classList).not.toContain("disabled");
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

    it("leaves every shot to the pilot: FIRE held, or pressed on and off", () => {
      fly(world("live", { locked: true }));
      expect(last().triggers).toBe(0);
      finger("pointerdown", button("fire"), 2);
      fly(world("live"));
      expect(last().triggers).toBe(GUNS);
      finger("pointerup", document, 2);
      fly(world("live"));
      expect(last().triggers).toBe(0);
      controls.setSettings({ ...SETTINGS, fireMode: "toggle" });
      const tap = (): void => {
        finger("pointerdown", button("fire"), 2);
        finger("pointerup", document, 2);
        fly(world("live"));
      };
      tap();
      expect(last().triggers).toBe(GUNS);
      tap();
      expect(last().triggers).toBe(0);
    });

    it("sets the speed with a slider in place of the buttons, for whoever prefers it", () => {
      controls.setSettings({ ...SETTINGS, speedControl: "slider" });
      fly(world("live"), 1);
      const slider = button("speed").querySelector<HTMLElement>("[role=slider]")!;
      expect([button("slower").hidden, button("faster").hidden, slider.hidden]).toEqual([true, true, false]);
      slider.getBoundingClientRect = () => ({ left: 100, top: 0, width: 140, height: 40 }) as DOMRect;
      finger("pointerdown", slider, 2, 170, 20);
      fly(world("live"));
      expect(last().throttle).toBe(0.5);
      finger("pointermove", slider, 2, 400, 90);
      fly(world("live"));
      expect(last().throttle).toBe(1);
      controls.setSettings(SETTINGS);
      expect([button("slower").hidden, slider.hidden]).toEqual([false, true]);
      fly(world("live"));
      expect(last().throttle).toBe(1);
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

    it("burns at full throttle, then drops back to the speed that was set", () => {
      setInputMode("touch");
      fly(cold, 1);
      typed("KeyS");
      typed("KeyS");
      fly(cold);
      expect(last().throttle).toBe(0.25);
      key("keydown", "ShiftLeft");
      fly(cold, 6);
      fly(lit);
      expect([last().throttle, last().boost]).toEqual([1, true]);
      key("keyup", "ShiftLeft");
      fly(cold);
      expect([last().throttle, last().boost]).toEqual([0.25, false]);
    });

    it("asks again when nothing came of it", () => {
      key("keydown", "ShiftLeft");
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
      fly(world("live"));
    });

    it("tells a new hull what the last one was told", () => {
      expect(last().throttle).toBe(START);
      fly(world("live", null)); // dead
      const before = flights().length;
      fly(world("live"));
      expect(flights()).toHaveLength(before + 1);
      expect(last().throttle).toBe(START);
    });

    it("says it again when the launch run ends, for the sim dropped it meanwhile", () => {
      fly(world("live", { launchLocked: true }));
      const before = flights().length;
      fly(world("live"));
      expect(flights()).toHaveLength(before + 1);
      expect(last().throttle).toBe(START);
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
