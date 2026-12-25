import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pointer } from "../__fixtures__/pointerLockFake.js";
import { HUD_CONTROL_ATTR } from "../inputGuards.js";
import { TURN_SIGN_FOR_SCREEN_RIGHT } from "../chaseCamera.js";
import { resolveFlightHudLayout } from "./flightHudLayout.js";
import { SteerStick } from "./SteerStick.js";

/** The test window is 1024 × 768: the left half ends at 512. */
const LAYOUT = resolveFlightHudLayout(undefined, { width: 1024, height: 768 });
const { radiusPx } = LAYOUT.stick;

describe("SteerStick", () => {
  let root: HTMLDivElement;
  let view: HTMLCanvasElement;
  let stick: SteerStick;

  const finger = (type: string, clientX: number, clientY: number, pointerId = 1, on: Element = view): void =>
    void on.dispatchEvent(pointer(type, { clientX, clientY, pointerId, pointerType: "touch" }));
  const base = (): HTMLElement => root.querySelector<HTMLElement>(".hud-stick")!;

  beforeEach(() => {
    root = document.createElement("div");
    view = document.createElement("canvas");
    document.body.append(view, root);
    stick = new SteerStick(root, view, LAYOUT);
    stick.setEnabled(true);
  });
  afterEach(() => {
    stick.dispose();
    document.body.replaceChildren();
  });

  it("appears under the thumb, wherever it lands on the left half", () => {
    finger("pointerdown", 300, 400);
    expect(stick.held).toBe(true);
    expect([base().style.left, base().style.top]).toEqual(["300px", "400px"]);
    // Landing is not steering.
    expect([stick.turn, stick.pitch]).toEqual([0, 0]);
    finger("pointermove", 300 + radiusPx, 400);
    expect(stick.turn).toBeCloseTo(TURN_SIGN_FOR_SCREEN_RIGHT, 9);
    finger("pointermove", 300, 400 - radiusPx);
    expect(stick.pitch).toBeCloseTo(1, 9);
  });

  it("lets her fly straight the moment the thumb lifts, and goes back to its corner", () => {
    finger("pointerdown", 300, 400);
    finger("pointermove", 360, 400);
    finger("pointerup", 360, 400);
    expect([stick.held, stick.turn, stick.pitch]).toEqual([false, 0, 0]);
    expect(base().style.left).toBe("");
  });

  it("comes along when it is pushed past its rim, so turning back is one radius away", () => {
    finger("pointerdown", 200, 400);
    finger("pointermove", 400, 400);
    expect(base().style.left).toBe(`${400 - radiusPx}px`);
    finger("pointermove", 400 - 2 * radiusPx, 400);
    expect(stick.turn).toBeCloseTo(-TURN_SIGN_FOR_SCREEN_RIGHT, 9);
  });

  it("leaves room to push towards an edge the thumb landed on", () => {
    finger("pointerdown", 2, 766);
    expect(parseFloat(base().style.left)).toBeGreaterThan(radiusPx / 2);
    expect(parseFloat(base().style.top)).toBeLessThan(768 - radiusPx / 2);
  });

  it("only takes a thumb: not the right half, not a button, not a mouse, not a menu", () => {
    finger("pointerdown", 700, 400);
    const button = document.createElement("div");
    button.setAttribute(HUD_CONTROL_ATTR, "slower");
    root.append(button);
    finger("pointerdown", 300, 400, 1, button);
    const menu = document.createElement("button");
    document.body.append(menu);
    finger("pointerdown", 300, 400, 1, menu);
    view.dispatchEvent(pointer("pointerdown", { clientX: 300, clientY: 400 }));
    expect(stick.held).toBe(false);
  });

  it("follows the finger that took it, whatever the other hand does", () => {
    finger("pointerdown", 300, 400, 1);
    finger("pointermove", 340, 400, 1);
    const turning = stick.turn;
    finger("pointerdown", 200, 200, 2);
    finger("pointermove", 100, 200, 2);
    finger("pointerup", 100, 200, 2);
    expect(stick.held).toBe(true);
    expect(stick.turn).toBe(turning);
  });

  it("is let go of by whatever takes the controls away", () => {
    const takeAway: Array<() => void> = [
      () => window.dispatchEvent(new Event("blur")),
      () => finger("pointercancel", 340, 400),
      () => stick.setEnabled(false),
      () => stick.applyLayout(LAYOUT), // the phone was turned
    ];
    for (const act of takeAway) {
      stick.setEnabled(true);
      finger("pointerdown", 300, 400);
      finger("pointermove", 340, 400);
      expect(stick.turn).not.toBe(0);
      act();
      expect([stick.held, stick.turn]).toEqual([false, 0]);
    }
  });

  it("turns harder for the same push when it is more sensitive, never harder than she can", () => {
    const push = (dx: number): number => {
      finger("pointerdown", 300, 400);
      finger("pointermove", 300 + dx, 400);
      const { turn } = stick;
      finger("pointerup", 300, 400);
      return Math.abs(turn);
    };
    const [half, full] = [push(radiusPx / 2), push(radiusPx)];
    stick.setSensitivity(2);
    expect(push(radiusPx / 2)).toBeGreaterThan(half);
    expect(push(radiusPx)).toBeCloseTo(full, 9);
    expect(full).toBeCloseTo(1, 9);
  });

  it("inverts the climb when the pilot asks for it", () => {
    stick.setInverted(true);
    finger("pointerdown", 300, 400);
    finger("pointermove", 300, 400 - radiusPx);
    expect(stick.pitch).toBeCloseTo(-1, 9);
  });
});
