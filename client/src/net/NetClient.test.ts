import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "colyseus.js";
import { NetClient, type ConnectionState } from "./NetClient.js";

/**
 * The client half of match teardown. The page outlives the match (main.ts), so
 * a room that is still wired when the player is back on the menu keeps decoding
 * patches into a session nobody owns — the "match still running in the
 * background" report — and a non-consented exit leaves the SERVER holding a
 * reconnection window with a ghost ship in the arena.
 */

interface FakeRoom {
  removedAllListeners: number;
  leaveCalls: (boolean | undefined)[];
  removeAllListeners(): void;
  leave(consented?: boolean): Promise<number>;
}

function fakeRoom(overrides: Partial<FakeRoom> = {}): FakeRoom {
  const room: FakeRoom = {
    removedAllListeners: 0,
    leaveCalls: [],
    removeAllListeners() {
      room.removedAllListeners++;
    },
    leave(consented?: boolean) {
      room.leaveCalls.push(consented);
      return Promise.resolve(4000);
    },
    ...overrides,
  };
  return room;
}

function attach(client: NetClient, room: FakeRoom): void {
  (client as unknown as { room: unknown }).room = room;
  client.connected = true;
  client.onOrderAck = () => {};
  client.onFireEvent = () => {};
  client.onSimEvent = () => {};
  client.onMatchStats = () => {};
  client.onState = () => {};
  client.onConnection = () => {};
}

describe("NetClient.dispose", () => {
  it("detaches every listener and callback, then leaves the room CONSENTED", () => {
    const client = new NetClient();
    const room = fakeRoom();
    attach(client, room);

    client.dispose();

    expect(room.removedAllListeners).toBe(1);
    expect(room.leaveCalls).toEqual([true]); // consented — no server-side ghost ship
    expect(client.room).toBeNull();
    expect(client.connected).toBe(false);
    expect(client.onOrderAck).toBeNull();
    expect(client.onFireEvent).toBeNull();
    expect(client.onSimEvent).toBeNull();
    expect(client.onMatchStats).toBeNull();
    expect(client.onState).toBeNull();
    expect(client.onConnection).toBeNull();
  });

  it("is idempotent — a second dispose leaves the room alone", () => {
    const client = new NetClient();
    const room = fakeRoom();
    attach(client, room);

    client.dispose();
    client.dispose();

    expect(room.leaveCalls).toEqual([true]);
  });

  it("says nothing to a room whose socket has closed, or is closing", () => {
    const closed = fakeRoom();
    const client = new NetClient();
    attach(client, closed);
    client.connected = false;
    client.dispose();
    expect(closed.leaveCalls).toEqual([]);
    expect(closed.removedAllListeners).toBe(1);

    const closing = Object.assign(fakeRoom(), { connection: { isOpen: false } });
    const second = new NetClient();
    attach(second, closing);
    expect(second.canSend).toBe(false);
    second.dispose();
    expect(closing.leaveCalls).toEqual([]);
  });

  it("never throws into the teardown sequence when the socket misbehaves", async () => {
    const client = new NetClient();
    const throwing = fakeRoom({
      removeAllListeners() {
        throw new Error("socket already gone");
      },
    });
    attach(client, throwing);
    expect(() => client.dispose()).not.toThrow();
    expect(client.room).toBeNull();

    const rejecting = fakeRoom({ leave: () => Promise.reject(new Error("closed")) });
    const second = new NetClient();
    attach(second, rejecting);
    expect(() => second.dispose()).not.toThrow();
    // A rejected leave must not surface as an unhandled rejection.
    await Promise.resolve();
    expect(second.connected).toBe(false);
  });

  it("does nothing when there was never a room (offline / failed join)", () => {
    const client = new NetClient();
    expect(() => client.dispose()).not.toThrow();
    expect(client.room).toBeNull();
  });
});

/** A room that remembers its handlers, so a test can break the link itself. */
function liveRoom(token = "room1:seat") {
  const leave: ((code: number) => void)[] = [];
  const state: ((s: unknown) => void)[] = [];
  return {
    reconnectionToken: token,
    leaveCalls: 0,
    onMessage: () => {},
    onStateChange: (fn: (s: unknown) => void) => void state.push(fn),
    onLeave: (fn: (code: number) => void) => void leave.push(fn),
    removeAllListeners: () => {},
    leave() {
      this.leaveCalls++;
      return Promise.resolve(4000);
    },
    drop: (code: number) => leave.forEach((fn) => fn(code)),
    patch: (s: unknown) => state.forEach((fn) => fn(s)),
  };
}

describe("NetClient reconnection", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function joined(reconnect: (token: string) => Promise<unknown>) {
    const net = new NetClient();
    const seen: ConnectionState[] = [];
    net.onConnection = (s) => seen.push(s);
    const room = liveRoom();
    const internals = net as unknown as { client: unknown; adopt(room: unknown): void };
    internals.client = { reconnect };
    internals.adopt(room);
    return { net, room, seen };
  }

  it("takes the held seat back after a broken link and keeps feeding state", async () => {
    const back = liveRoom("room1:seat2");
    const tokens: string[] = [];
    const { net, room, seen } = joined((token) => {
      tokens.push(token);
      // The server has not noticed the drop yet on the first try.
      return tokens.length === 1 ? Promise.reject(Object.assign(new Error("expired"), { code: 4214 })) : Promise.resolve(back);
    });
    const states: unknown[] = [];
    net.onState = (s) => states.push(s);

    room.drop(1006);
    expect(net.connected).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(tokens).toEqual(["room1:seat", "room1:seat"]);
    expect(seen).toEqual(["connected", "reconnecting", "connected"]);
    expect(net.connected).toBe(true);
    back.patch("fresh");
    expect(states).toEqual(["fresh"]);
  });

  it("gives up when the window closes, and at once when the room is gone", async () => {
    const never = joined(() => Promise.reject(new Error("network")));
    never.room.drop(1006);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(never.seen).toEqual(["connected", "reconnecting", "closed"]);

    let tries = 0;
    const gone = joined(() => {
      tries++;
      return Promise.reject(Object.assign(new Error("disposed"), { code: 4212 }));
    });
    gone.room.drop(1006);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(gone.seen).toEqual(["connected", "reconnecting", "closed"]);
    expect(tries).toBe(1);
  });

  it("does not try to rejoin a room that closed on purpose, kicked us, or is over", async () => {
    for (const code of [4000, 4290]) {
      const { room, seen } = joined(() => Promise.reject(new Error("must not be called")));
      room.drop(code);
      expect(seen).toEqual(["connected", "closed"]);
    }
    const over = joined(() => Promise.reject(new Error("must not be called")));
    over.net.shouldReconnect = () => false;
    over.room.drop(1006);
    expect(over.seen).toEqual(["connected", "closed"]);
  });

  it("hands the seat back if the player quit while an attempt was in the air", async () => {
    const back = liveRoom();
    let resolve: (room: unknown) => void = () => {};
    const { net, room } = joined(() => new Promise((r) => (resolve = r)));
    room.drop(1006);
    await vi.advanceTimersByTimeAsync(300);
    net.dispose();
    resolve(back);
    await vi.advanceTimersByTimeAsync(0);
    expect(back.leaveCalls).toBe(1);
    expect(net.room).toBeNull();
  });
});

describe("NetClient.reserve", () => {
  const post = vi.spyOn(Object.getPrototypeOf(new Client("ws://game.test").http) as { post(path: string, options: unknown): Promise<unknown> }, "post");
  const answer = (data: unknown) => post.mockResolvedValueOnce({ data } as never);
  afterEach(() => post.mockReset());

  it("takes a seat and learns the room's map, without going in", async () => {
    answer({ sessionId: "s", room: { roomId: "r", metadata: { arenaId: "arena.valles-skies" } } });
    const seat = await NetClient.reserve({ gamemode: "gamemode.practice-bots" }, "ws://game.test");
    expect([seat.arenaId, seat.reservation.sessionId]).toEqual(["arena.valles-skies", "s"]);
    const [path, options] = post.mock.calls[0]!;
    expect(path).toBe("matchmake/joinOrCreate/arena");
    expect(JSON.parse(String((options as { body: string }).body))).toMatchObject({ gamemode: "gamemode.practice-bots", maps: 1 });
  });

  it("knows no map where the room names none, and passes on a refusal", async () => {
    answer({ sessionId: "s", room: { roomId: "r" } });
    expect((await NetClient.reserve({ gamemode: "gamemode.duel-1v1" }, "ws://game.test")).arenaId).toBeUndefined();
    answer({ error: "no seats" });
    await expect(NetClient.reserve({ gamemode: "gamemode.duel-1v1" }, "ws://game.test")).rejects.toThrow("no seats");
  });
});
