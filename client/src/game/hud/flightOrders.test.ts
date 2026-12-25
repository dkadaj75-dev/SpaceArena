import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Order } from "@space-arena/shared";
import { fireMinIntervalMs, FlightOrderSender, type FlightOrderPolicy } from "./flightOrders.js";
import { FLIGHT_ORDER_BUDGET_SHARE } from "./flightHudLayout.js";
import type { FlightInputState } from "./flightInput.js";

const POLICY: FlightOrderPolicy = {
  throttleEpsilon: 0.02,
  turnEpsilon: 0.05,
  pitchEpsilon: 0.05,
  aimEpsilon: 0.01,
  heartbeatMs: 250,
  minIntervalMs: 120,
  maxOrdersPerSec: 20,
  budgetShare: FLIGHT_ORDER_BUDGET_SHARE,
};

/** A centred-stick flight order — the payload every assertion below starts from. */
const NEUTRAL = {
  kind: "flight", throttle: 0, turn: 0, pitchStick: 0, level: false, boost: false, fire: false, triggers: 0,
} as const;

interface Harness {
  sender: FlightOrderSender;
  orders: Order[];
  /** Feed the sender the current input state at the current (fake) wall clock. */
  feed(input: Partial<FlightInputState>): void;
  /** Advance the fake clock. */
  tick(ms: number): void;
}

function harness(policy: FlightOrderPolicy = POLICY): Harness {
  const orders: Order[] = [];
  const sender = new FlightOrderSender((o) => orders.push(o), policy);
  const state: FlightInputState = {
    throttle: 0, turn: 0, pitchStick: 0, aim: null, level: false, boost: false, triggers: 0,
  };
  return {
    sender,
    orders,
    feed(input) {
      Object.assign(state, input);
      sender.update(state, Date.now());
    },
    tick(ms) {
      vi.advanceTimersByTime(ms);
    },
  };
}

/**
 * FLIGHT.md §4 order debounce. Fake timers drive `Date.now()` so elapsed-time
 * behaviour (heartbeat, rate floor) is exercised for real but deterministically.
 */
describe("FlightOrderSender", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-25T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the very first order immediately — until it lands the ship is inert", () => {
    const h = harness();
    h.feed({});
    expect(h.orders).toEqual([NEUTRAL]);
  });

  it("stays silent while nothing changes, however many frames go by", () => {
    const h = harness();
    h.feed({});
    for (let i = 0; i < 120; i++) {
      h.tick(16);
      h.feed({});
    }
    expect(h.orders).toHaveLength(1);
  });

  it("sends on a throttle change past the epsilon, not on sub-epsilon drift", () => {
    const h = harness();
    h.feed({});
    h.tick(200);
    h.feed({ throttle: 0.01 }); // under throttleEpsilon
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    h.feed({ throttle: 0.4 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toEqual({ ...NEUTRAL, throttle: 0.4 });
  });

  it("sends on a turn change past the epsilon", () => {
    const h = harness();
    h.feed({});
    h.tick(200);
    h.feed({ turn: 0.04 });
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    h.feed({ turn: -0.6 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ turn: -0.6 });
  });

  it("carries the pitch axis on every order, centred or not (BUBBLE.md §C)", () => {
    const h = harness();
    h.feed({});
    // Always present: an omitted axis and a centred one mean the same thing to
    // the sim, but a client that HAS the axis states it rather than letting a
    // zero look like an old client.
    expect(h.orders[0]).toHaveProperty("pitchStick", 0);
    h.tick(200);
    h.feed({ pitchStick: -0.8 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toEqual({ ...NEUTRAL, pitchStick: -0.8 });
  });

  it("sends on a pitch change past the epsilon, not on sub-epsilon drift", () => {
    const h = harness();
    h.feed({});
    h.tick(200);
    h.feed({ pitchStick: 0.04 }); // under pitchEpsilon
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    h.feed({ pitchStick: 0.5 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ pitchStick: 0.5 });
  });

  it("lands a trailing pitch send: a slow stick return reaches the sim too", () => {
    const h = harness();
    h.feed({ pitchStick: 0.6 });
    h.tick(200);
    // Settling by 0.01 never crosses the epsilon...
    h.feed({ pitchStick: 0.59 });
    expect(h.orders).toHaveLength(1);
    // ...but the heartbeat guarantees the nose stops where the player let go,
    // which for HELD pitch state is the difference between level and a slow roll
    // into the boundary.
    h.tick(60);
    h.feed({ pitchStick: 0.59 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ pitchStick: 0.59 });
  });

  it("keeps the two stick axes independent", () => {
    const h = harness();
    h.feed({});
    h.tick(200);
    h.feed({ turn: 0.9 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ turn: 0.9, pitchStick: 0 });
    h.tick(200);
    h.feed({ pitchStick: -0.7 });
    expect(h.orders).toHaveLength(3);
    // The turn is still whatever the player is holding — a pitch order does not
    // silently re-centre the other axis.
    expect(h.orders[2]).toMatchObject({ turn: 0.9, pitchStick: -0.7 });
  });

  it("takes a re-resolved pitch epsilon (a theme that decouples the axes)", () => {
    const h = harness();
    h.feed({});
    h.sender.setPolicy({ ...POLICY, pitchEpsilon: 0.5 });
    h.tick(200);
    h.feed({ pitchStick: 0.2 }); // significant under the old epsilon, not the new one
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    h.feed({ pitchStick: 0.8 });
    expect(h.orders).toHaveLength(2);
  });

  it("sends on either boost edge with no epsilon at all", () => {
    const h = harness();
    h.feed({});
    h.tick(200);
    h.feed({ boost: true });
    expect(h.orders).toHaveLength(2);
    h.tick(200);
    h.feed({ boost: false });
    expect(h.orders).toHaveLength(3);
    expect(h.orders[2]).toMatchObject({ boost: false });
  });

  it("carries the aim in place of the stick, and only when there is one", () => {
    const h = harness();
    h.feed({});
    expect(h.orders[0]).not.toHaveProperty("aim");
    h.tick(200);
    h.feed({ aim: { x: 1, y: 0, z: 0 }, level: true });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toEqual({ ...NEUTRAL, aim: { x: 1, y: 0, z: 0 }, level: true });
    h.tick(200);
    h.feed({ aim: null });
    expect(h.orders).toHaveLength(3); // the mouse let go: she must stop turning
    expect(h.orders[2]).not.toHaveProperty("aim");
  });

  it("sends an aim that moved past its epsilon, and copies the one it is given", () => {
    const h = harness();
    // The controls move one object about; the sender must not compare it with itself.
    const aim = { x: 1, y: 0, z: 0 };
    h.feed({ aim });
    h.tick(200);
    aim.z = 0.005;
    h.feed({ aim });
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    aim.z = 0.2;
    h.feed({ aim });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ aim: { z: 0.2 } });
  });

  it("uses a sub-tick budget floor for trigger edges instead of the ordinary floor", () => {
    const h = harness();
    h.feed({});
    h.tick(1);
    h.feed({ triggers: 1 });
    expect(h.orders).toHaveLength(1);
    h.tick(fireMinIntervalMs(POLICY) - 1);
    h.feed({ triggers: 1 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ triggers: 1 });
    h.tick(1);
    h.feed({ triggers: 0 });
    expect(h.orders).toHaveLength(2);
    h.tick(fireMinIntervalMs(POLICY) - 1);
    h.feed({ triggers: 0 });
    expect(h.orders).toHaveLength(3);
    expect(h.orders[2]).toMatchObject({ triggers: 0 });
  });

  it("keeps 15 press/release pairs per second under the effective server cap", () => {
    const h = harness();
    h.feed({});
    const pairsPerSecond = 15;
    const edgeIntervalMs = 1000 / (pairsPerSecond * 2);
    for (let edge = 0; edge < pairsPerSecond * 2; edge++) {
      h.tick(edgeIntervalMs);
      h.feed({ triggers: edge % 2 === 0 ? 1 : 0 });
    }
    // Exclude the free initial state: sustained outbound traffic stays within
    // the cap even though the input source produces 30 edges per second.
    expect(h.orders.length - 1).toBeLessThanOrEqual(POLICY.maxOrdersPerSec);
    expect(h.orders.some((order) => order.kind === "flight" && order.triggers === 1)).toBe(true);
  });

  it("lands a trailing send: sub-epsilon drift still reaches the sim after the heartbeat", () => {
    const h = harness();
    h.feed({});
    // A stick settling by 0.01 never crosses an epsilon...
    h.tick(200);
    h.feed({ turn: 0.01 });
    expect(h.orders).toHaveLength(1);
    // ...but the heartbeat guarantees it is not lost.
    h.tick(60);
    h.feed({ turn: 0.01 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ turn: 0.01 });
    // And once it has landed, the sender goes quiet again.
    h.tick(2000);
    h.feed({ turn: 0.01 });
    expect(h.orders).toHaveLength(2);
  });

  it("delays a significant change caught by the rate floor instead of dropping it", () => {
    const h = harness();
    h.feed({});
    h.tick(20);
    h.feed({ throttle: 1 }); // significant, but only 20 ms since the last send
    expect(h.orders).toHaveLength(1);
    h.tick(50); // still inside minIntervalMs (120)
    h.feed({ throttle: 1 });
    expect(h.orders).toHaveLength(1);
    h.tick(60); // 130 ms total — the floor has expired
    h.feed({ throttle: 1 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ throttle: 1 });
  });

  it("stays inside the rate floor under a continuously swept stick", () => {
    const h = harness();
    // ~2 s of a 60 Hz frame loop with the stick moving every single frame.
    const FRAMES = 120;
    const FRAME_MS = 17;
    for (let frame = 0; frame < FRAMES; frame++) {
      h.feed({ turn: Math.sin(frame / 10) });
      h.tick(FRAME_MS);
    }
    // The floor caps the rate no matter how fast the thumb moves; the first send
    // is free, hence the +1. Well under tuning.maxOrdersPerSec by construction.
    const cap = Math.ceil((FRAMES * FRAME_MS) / POLICY.minIntervalMs) + 1;
    expect(h.sender.sentCount).toBeLessThanOrEqual(cap);
    expect(h.sender.sentCount).toBeGreaterThan(1);
  });

  it("adopts a re-resolved policy (theme hot-reload / rotation)", () => {
    const h = harness();
    h.feed({});
    h.sender.setPolicy({ ...POLICY, turnEpsilon: 0.5 });
    h.tick(200);
    h.feed({ turn: 0.2 }); // would have been significant under the old epsilon
    expect(h.orders).toHaveLength(1);
    h.tick(200);
    h.feed({ turn: 0.8 });
    expect(h.orders).toHaveLength(2);
  });

  it("reports the last state it handed to the sim", () => {
    const h = harness();
    h.feed({ throttle: 0.7, turn: -0.3, pitchStick: 0.45, boost: true });
    expect(h.sender.lastSent).toEqual({
      throttle: 0.7,
      turn: -0.3,
      pitchStick: 0.45,
      aim: null,
      level: false,
      boost: true,
      triggers: 0,
    });
  });
});

/**
 * PER-WEAPON TRIGGERS (2026-08-21). The mask rides the flight order, so holding
 * one costs no extra orders — and a tap must never be swallowed by the debounce.
 */
describe("FlightOrderSender — weapon triggers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("carries the mask, and treats a change to it as a trigger edge", () => {
    const h = harness();
    h.feed({});
    expect(h.orders).toHaveLength(1);
    h.tick(fireMinIntervalMs(POLICY) + 1);
    h.feed({ triggers: 0b101 });
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ ...NEUTRAL, triggers: 0b101 });
  });

  it("NEVER swallows a tap shorter than the send interval", () => {
    // The failure this exists to prevent: press and release inside one debounce
    // window, the deferred order finally goes out carrying 0, and the shot the
    // player made never reaches the sim.
    const h = harness();
    h.feed({});
    h.tick(1);
    h.feed({ triggers: 0b1 }); // suppressed by the floor
    h.feed({ triggers: 0 }); // …and already released
    expect(h.orders).toHaveLength(1);

    h.tick(POLICY.minIntervalMs + 1);
    h.feed({ triggers: 0 });
    // The rising edge is held until it has actually been transmitted.
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toMatchObject({ triggers: 0b1 });

    // …and the release follows on the next order, so the trigger does not stick.
    h.tick(POLICY.minIntervalMs + 1);
    h.feed({ triggers: 0 });
    expect(h.orders).toHaveLength(3);
    expect(h.orders[2]).toMatchObject({ triggers: 0 });
  });

  it("holding a trigger costs exactly one order", () => {
    const h = harness();
    h.feed({});
    h.tick(fireMinIntervalMs(POLICY) + 1);
    h.feed({ triggers: 0b1 });
    expect(h.orders).toHaveLength(2);
    // Sixty frames of an unchanged held trigger: nothing new to say until the
    // heartbeat, which is what makes a held button free.
    for (let i = 0; i < 60; i++) {
      h.tick(1);
      h.feed({ triggers: 0b1 });
    }
    expect(h.orders).toHaveLength(2);
  });

  it("restates an unchanged input once after a resync, still behind the rate floor", () => {
    const h = harness();
    h.feed({ throttle: 0.8 });
    h.sender.resync();
    h.tick(10);
    h.feed({}); // inside minIntervalMs: due, not immediate
    expect(h.orders).toHaveLength(1);
    h.tick(POLICY.minIntervalMs);
    h.feed({});
    expect(h.orders).toHaveLength(2);
    expect(h.orders[1]).toEqual({ ...NEUTRAL, throttle: 0.8 });
    for (let i = 0; i < 60; i++) {
      h.tick(16);
      h.feed({});
    }
    expect(h.orders).toHaveLength(2); // once
  });
});
