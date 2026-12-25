import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakePointerLock, pointer } from "../__fixtures__/pointerLockFake.js";
import { setInputMode } from "./inputMode.js";
import { MouseAim, type CameraAxes } from "./MouseAim.js";

/** Looking along +X from behind, as the chase camera does for a ship heading there. */
const CAMERA: CameraAxes = {
  forward: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  right: { x: 0, y: 0, z: -1 },
  tanX: 1,
  tanY: 0.55,
};

describe("MouseAim", () => {
  let surface: HTMLCanvasElement;
  let lock: ReturnType<typeof fakePointerLock>;
  let mouse: MouseAim;
  let pulls: number;
  let notches: number[];

  /** How far right and up of the middle of the view the aim is, as tangents. */
  const aim = (): { right: number; up: number } => ({ right: -mouse.aim.z / mouse.aim.x, up: mouse.aim.y / mouse.aim.x });
  const move = (movementX: number, movementY: number, buttons = 0): void =>
    void window.dispatchEvent(pointer("pointermove", { movementX, movementY, buttons }));
  const click = (buttons = 1): void => {
    surface.dispatchEvent(pointer("pointerdown", { buttons }));
    window.dispatchEvent(pointer("pointerup", { buttons: 0 }));
  };

  beforeEach(() => {
    setInputMode("mouse");
    surface = document.createElement("canvas");
    document.body.append(surface);
    lock = fakePointerLock(surface);
    pulls = 0;
    notches = [];
    mouse = new MouseAim(surface, { guns: () => void pulls++, wheel: (n) => void notches.push(n) });
    mouse.setEnabled(true);
  });
  afterEach(() => {
    mouse.dispose();
    lock.restore();
    document.body.replaceChildren();
  });

  it("takes the mouse on the first click, and gives it back when asked", () => {
    expect(mouse.engaged).toBe(false);
    click();
    expect(mouse.engaged).toBe(true);
    expect(document.pointerLockElement).toBe(surface);
    mouse.release();
    expect(mouse.engaged).toBe(false);
    expect(document.pointerLockElement).toBeNull();
  });

  it("moves the aim with the mouse, in the camera's own directions", () => {
    click();
    move(100, 0);
    mouse.update(CAMERA);
    expect(aim().right).toBeCloseTo(0.28, 5);
    expect(aim().up).toBeCloseTo(0, 9);
    move(0, -50); // screen y grows downward
    mouse.update(CAMERA);
    expect(aim().up).toBeCloseTo(0.14, 5);
    // It stays where it was put: the ship comes to it.
    mouse.update(CAMERA);
    expect(aim().right).toBeCloseTo(0.28, 5);
    expect(Math.hypot(mouse.aim.x, mouse.aim.y, mouse.aim.z)).toBeCloseTo(1, 9);
  });

  it("follows the pilot's sensitivity and their inverted climb", () => {
    click();
    mouse.setSensitivity(2);
    mouse.setInverted(true);
    move(50, -50);
    mouse.update(CAMERA);
    expect(aim().right).toBeCloseTo(0.28, 5);
    expect(aim().up).toBeCloseTo(-0.28, 5);
  });

  it("keeps the mark in view however hard the mouse is thrown", () => {
    click();
    move(9000, 9000);
    mouse.update(CAMERA);
    expect(aim().right).toBeCloseTo(0.8, 5);
    expect(aim().up).toBeCloseTo(-0.473, 5);
    // On a very wide screen the side is 40°, not the edge.
    mouse.update({ ...CAMERA, tanX: 3 });
    move(9000, 0);
    mouse.update({ ...CAMERA, tanX: 3 });
    expect(aim().right).toBeCloseTo(Math.tan((40 * Math.PI) / 180), 5);
  });

  it("never makes the aim longer than one, though the camera's axes may be", () => {
    // The camera keeps them in 32 bits, and the server refuses an order that is out of range.
    mouse.update({ ...CAMERA, forward: { x: 1.0000000363, y: 0, z: 0 } });
    expect(mouse.aim).toEqual({ x: 1, y: 0, z: 0 });
  });

  it("starts again from the middle when the aim has ended up behind the view", () => {
    click();
    mouse.recentre({ x: -1, y: 0, z: 0 });
    mouse.update(CAMERA);
    expect(mouse.aim.x).toBeCloseTo(1, 9);
  });

  it("does not shoot with the click that takes the controls", () => {
    surface.dispatchEvent(pointer("pointerdown", { buttons: 1 }));
    expect(mouse.engaged).toBe(true);
    expect(mouse.guns).toBe(false);
    window.dispatchEvent(pointer("pointerup", { buttons: 0 }));
    surface.dispatchEvent(pointer("pointerdown", { buttons: 1 }));
    expect(mouse.guns).toBe(true);
    expect(mouse.missiles).toBe(false);
  });

  it("holds both buttons at once: the second press is only a move to the browser", () => {
    click();
    surface.dispatchEvent(pointer("pointerdown", { buttons: 1 }));
    move(0, 0, 3);
    expect([mouse.guns, mouse.missiles]).toEqual([true, true]);
    move(0, 0, 2);
    expect([mouse.guns, mouse.missiles]).toEqual([false, true]);
    window.dispatchEvent(pointer("pointerup", { buttons: 0 }));
    expect(mouse.missiles).toBe(false);
  });

  it("reports each pull of the trigger once, and never the click that takes the controls", () => {
    click();
    expect(pulls).toBe(0);
    click();
    expect(pulls).toBe(1);
    // With the right button already down it is only a move, and still a pull.
    surface.dispatchEvent(pointer("pointerdown", { buttons: 2 }));
    move(0, 0, 3);
    move(5, 0, 3);
    expect(pulls).toBe(2);
    window.dispatchEvent(pointer("pointerup", { buttons: 0 }));
    expect(pulls).toBe(2);
  });

  it("counts the wheel in notches, away from the player being up", () => {
    const turn = (deltaY: number, more: { deltaMode?: number; ctrlKey?: boolean } = {}): void => {
      const event = new WheelEvent("wheel", { deltaY, ...more });
      // The test browser leaves the modifier keys out of a wheel event.
      Object.defineProperty(event, "ctrlKey", { value: more.ctrlKey ?? false });
      surface.dispatchEvent(event);
    };
    turn(-100);
    expect(notches).toEqual([]); // nobody is flying yet
    click();
    turn(-100);
    turn(120); // some mice say more for one notch
    turn(-3, { deltaMode: WheelEvent.DOM_DELTA_LINE });
    turn(10); // a trackpad says less, many times over
    turn(-100, { ctrlKey: true }); // that is the browser's zoom
    expect(notches).toEqual([1, -1, 1, -0.1]);
  });

  it("ignores a press that began somewhere else, and fingers", () => {
    click();
    move(0, 0, 1); // dragged in from a menu
    expect(mouse.guns).toBe(false);
    surface.dispatchEvent(pointer("pointerdown", { buttons: 1, pointerType: "touch" }));
    expect(mouse.guns).toBe(false);
  });

  it("lets go of the trigger and the mouse with the window, or when it is switched off", () => {
    click();
    surface.dispatchEvent(pointer("pointerdown", { buttons: 1 }));
    window.dispatchEvent(new Event("blur"));
    expect([mouse.engaged, mouse.guns]).toEqual([false, false]);
    click();
    expect(mouse.engaged).toBe(true);
    mouse.setEnabled(false);
    expect(mouse.engaged).toBe(false);
    click();
    expect(mouse.engaged).toBe(false);
  });

  it("keeps the browser's own menu off the right button while it flies", () => {
    const menu = (): Event => new Event("contextmenu", { cancelable: true });
    const during = menu();
    surface.dispatchEvent(during);
    expect(during.defaultPrevented).toBe(true);
    mouse.setEnabled(false);
    const after = menu();
    surface.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("follows the cursor in a browser that will not capture the mouse", async () => {
    lock.refuse();
    surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 }) as DOMRect;
    click();
    await Promise.resolve();
    expect(mouse.engaged).toBe(true);
    window.dispatchEvent(pointer("pointermove", { clientX: 750, clientY: 250 }));
    mouse.update(CAMERA);
    expect(aim().right).toBeCloseTo(0.5, 5);
    expect(aim().up).toBeCloseTo(0, 5);
  });

  it("takes a refusal right after Escape for what it is: too soon, not never", async () => {
    click();
    mouse.release();
    lock.refuse();
    click();
    await Promise.resolve();
    expect(mouse.engaged).toBe(false);
  });
});
