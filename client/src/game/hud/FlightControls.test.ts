import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConfigService, Order, RepairGateSnapshot, ShipSnapshot, Snapshot } from "@space-arena/shared";
import type { GameSession } from "../GameSession.js";
import { FlightControls, nearestRepairGate } from "./FlightControls.js";
import { resolveFlightHudLayout } from "./flightHudLayout.js";

const PLAYER = 1;
const LAYOUT = resolveFlightHudLayout(undefined, { width: 1280, height: 720 });
type FlightOrder = Extract<Order, { kind: "flight" }>;

function world(phase: Snapshot["phase"], ship: Partial<ShipSnapshot> | null): Snapshot {
  const base = {
    id: PLAYER, team: 0, modules: [], targetId: null, locked: false, lockProgress: 0,
    pos: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, throttle: 0, launchLocked: false,
  };
  return { phase, flags: [], elapsed: 0, ships: ship ? [{ ...base, ...ship }] : [] } as unknown as Snapshot;
}

function key(type: "keydown" | "keyup", k: string): void {
  window.dispatchEvent(new KeyboardEvent(type, { key: k }));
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

/**
 * Orders are LEVEL-triggered: the sim flies the last one it kept. These cover the
 * moments when it has kept none, and the pilot has not touched anything that
 * would make the HUD send another.
 */
describe("FlightControls — handing input over", () => {
  let root: HTMLDivElement;
  let orders: FlightOrder[];
  let session: GameSession;
  let controls: FlightControls;
  let now: number;

  /** One second of frames against an unchanging world. */
  function fly(snapshot: Snapshot, frames = 60): void {
    for (let i = 0; i < frames; i++) {
      now += 1000 / 60;
      controls.update(snapshot, snapshot, 1, 1000 / 60, now);
    }
  }
  const lever = (): string => root.querySelector(".hud-throttle-readout")!.textContent!;
  const last = (): FlightOrder => orders[orders.length - 1]!;

  beforeEach(() => {
    root = document.createElement("div");
    const surface = document.createElement("canvas");
    document.body.append(root, surface);
    orders = [];
    now = 1000;
    session = {
      order: (o: Order) => void (o.kind === "flight" && orders.push(o)),
      shipConfigIdFor: () => undefined,
      displayNameFor: () => undefined,
      onFlightInputLost: null,
    } as unknown as GameSession;
    controls = new FlightControls(
      root,
      { get: () => undefined, getAll: () => [] } as unknown as ConfigService,
      session,
      PLAYER,
      { inputSurface: surface, project: () => false, cameraView: () => {} },
      LAYOUT,
    );
  });
  afterEach(() => {
    controls.dispose();
    document.body.replaceChildren();
  });

  it("restates a lever nobody touched after a respawn — the new hull starts with no input", () => {
    key("keydown", "w");
    fly(world("live", {}), 240);
    key("keyup", "w");
    fly(world("live", {}));
    expect(last().throttle).toBe(1);

    fly(world("live", null)); // dead
    const before = orders.length;
    fly(world("live", {}));
    expect(orders.length).toBe(before + 1);
    expect(last().throttle).toBe(1);
  });

  it("inherits the launch run's speed on an idle lever, and tells the sim so", () => {
    fly(world("live", { launchLocked: true, throttle: 1 }));
    expect(lever()).toBe("0%");
    fly(world("live", { throttle: 1 }));
    expect(lever()).toBe("100%");
    expect(last().throttle).toBe(1);
  });

  it("keeps a lever the pilot set during the launch, and restates it at the hand-over", () => {
    const locked = world("live", { launchLocked: true, throttle: 1 });
    fly(locked, 5);
    key("keydown", "w");
    fly(locked, 20);
    key("keyup", "w");
    fly(locked);
    const chosen = lever();
    expect(chosen).not.toBe("0%");
    expect(chosen).not.toBe("100%");
    const before = orders.length; // everything up to here, the sim threw away
    fly(world("live", { throttle: 1 }));
    expect(lever()).toBe(chosen);
    expect(orders.length).toBe(before + 1);
    expect(`${Math.round(last().throttle * 100)}%`).toBe(chosen);
  });

  it("honours a throttle key held through the countdown, but never a held trigger", () => {
    fly(world("countdown", {}));
    key("keydown", "w");
    key("keydown", " ");
    fly(world("countdown", {}));
    expect(orders).toHaveLength(0);
    fly(world("live", {}));
    expect(last().throttle).toBeGreaterThan(0);
    expect(orders.every((o) => !o.fire)).toBe(true);
    key("keyup", "w");
    key("keyup", " ");
  });

  it("restates the input when the session says it was lost", () => {
    fly(world("live", {}));
    const before = orders.length;
    session.onFlightInputLost?.();
    fly(world("live", {}));
    expect(orders.length).toBe(before + 1);
  });
});
