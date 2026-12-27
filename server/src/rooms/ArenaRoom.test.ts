import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Server } from "@colyseus/core";
import { Client as ColyseusClient, type SeatReservation } from "colyseus.js";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { boot, ColyseusTestServer } from "@colyseus/testing";
import {
  type ArenaSimulation,
  FlagTrailAccumulator,
  MAPS_FROM_ROOM,
  SIM_TICK_RATE,
  arenaChoicesOf,
  decodeCenti,
  decodeDecoys,
  decodeFlags,
  decodePitch,
  decodeTeamScores,
  loadoutFittingId,
  setGlobalLogLevel,
  type ArenaConfig,
  type BotprofileConfig,
  type ConfigService,
  type GamemodeConfig,
  type ShipConfig,
  type TuningConfig,
} from "@space-arena/shared";
import { loadContent, setConfigService } from "../configService.js";
import { getDb, openDatabase, setDb } from "../db/index.js";
import { getMetrics } from "../telemetry/metrics.js";
import { seedNewUser } from "../db/seed.js";
import {
  fittingsRepo,
  ownedCosmeticsRepo,
  ownedModulesRepo,
  profilesRepo,
  selectedCosmeticsRepo,
  usersRepo,
} from "../db/repos.js";
import { signAccessToken } from "../auth/tokens.js";
import { defineArenaRoom } from "./defineArenaRoom.js";
import { internalArenaCreateOptions } from "./ArenaRoom.js";
import type { ArenaState } from "./state/ArenaState.js";
import { MatchmakingQueue } from "../matchmaking/MatchmakingQueue.js";
import { reserveArenaPair } from "../matchmaking/roomReservations.js";

setGlobalLogLevel("error");

/** The shipped duel, over with the first kill. */
const SUDDEN_DEATH = "gamemode.sudden-death";

let colyseus: ColyseusTestServer;
let configs: ConfigService;

/**
 * Advance the server room's fixed sim by AT LEAST `n` ticks. Tick-counted, not
 * fire-counted: the room's fixed-timestep accumulator may run 0 or 2 sim steps
 * on any single timer fire (the fire cadence is wall time, the tick cadence is
 * exact), so fires are awaited until `n` ticks have actually executed.
 */
async function advance(room: { waitForNextSimulationTick(): Promise<void> }, n: number): Promise<void> {
  // The @colyseus/testing wrapper types rooms as the base Room; the tick probe
  // lives on ArenaRoom, which is what every room in this suite actually is.
  const probe = room as unknown as { totalSimTicks: number };
  const target = probe.totalSimTicks + n;
  while (probe.totalSimTicks < target) await room.waitForNextSimulationTick();
}

beforeAll(async () => {
  // Existing tests rely on anonymous joins; onAuth now fails closed, so opt in
  // explicitly (non-production + DEV_ALLOW_ANON=1).
  process.env.DEV_ALLOW_ANON = "1";
  configs = await loadContent();
  // The shipped pack opens every match with a 3 s frozen countdown
  // (ArenaSimulation). These tests advance a fixed, small number of simulation
  // ticks to observe flight, locks and order budgets, none of which is the
  // countdown — so this suite runs on a pack that starts instantly. 0 is a legal
  // authored value and goes through the normal schema validation in `replace`.
  {
    const tuning = configs.getAll<TuningConfig>("tuning")[0]!;
    const replaced = configs.replace({ ...tuning, matchCountdownSec: 0 });
    if (!replaced.ok) throw new Error("failed to zero matchCountdownSec for tests");
  }
  {
    const duel = configs.get<GamemodeConfig>("gamemode", "gamemode.duel-1v1")!;
    const sudden = configs.replace({ ...duel, id: SUDDEN_DEATH, winCondition: { type: "fragLimit", count: 1 }, eliminationEndsMatch: true, respawn: { enabled: false, delay: 0 } });
    if (!sudden.ok) throw new Error("failed to add the one-point duel");
  }
  setConfigService(configs);
  setDb(openDatabase(":memory:"));
  const server = new Server({ transport: new WebSocketTransport() });
  defineArenaRoom(server);
  colyseus = await boot(server);
  // Direct room construction in this suite is an internal server operation.
  // Route its compact timing/seed knobs through the unforgeable internal seam;
  // browser matchmaking calls below still exercise the public trust boundary.
  const createRoom = colyseus.createRoom.bind(colyseus);
  colyseus.createRoom = ((roomName: string, options: Record<string, unknown> = {}) =>
    createRoom(roomName, {
      ...internalArenaCreateOptions(String(options["gamemode"]), options),
      ...(typeof options["arena"] === "string" ? { arena: options["arena"] } : {}),
    })) as typeof colyseus.createRoom;
});

afterAll(async () => {
  await colyseus.shutdown();
});

afterEach(async () => {
  await colyseus.cleanup();
});

describe("ArenaRoom", () => {
  describe("which map it plays on", () => {
    type Seat = { room: { roomId: string; metadata?: { arenaId?: string } } };
    const reserve = async (gamemode: string, options: Record<string, unknown> = {}): Promise<Seat> => {
      const { data } = await colyseus.sdk.http.post<Seat>("matchmake/joinOrCreate/arena", {
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ gamemode, ...options }),
      });
      return data;
    };
    const playedOn = ({ room }: Seat): string =>
      (colyseus.getRoomById(room.roomId) as unknown as { sim: { world: { arena: { id: string } } } }).sim.world.arena.id;

    it("picks one of the mode's maps for clients that ask it, and tells each of them which", async () => {
      const choices = arenaChoicesOf(configs.get<GamemodeConfig>("gamemode", "gamemode.practice-ctf-5v5"));
      const seen = new Set<string>();
      for (let i = 0; i < 40 && seen.size < choices.length; i++) {
        const seat = await reserve("gamemode.practice-ctf-5v5", { maps: MAPS_FROM_ROOM });
        expect(playedOn(seat)).toBe(seat.room.metadata?.arenaId);
        seen.add(playedOn(seat));
        if (i === 0) {
          const next = await reserve("gamemode.practice-ctf-5v5", { maps: MAPS_FROM_ROOM });
          expect([next.room.roomId, next.room.metadata]).toEqual([seat.room.roomId, seat.room.metadata]);
        }
        await colyseus.getRoomById(seat.room.roomId).disconnect();
      }
      expect([...seen].sort()).toEqual([...choices].sort());
    });

    it("stays on the mode's own map for a client that does not, and keeps the two apart", async () => {
      const asks = await reserve("gamemode.practice-ctf-5v5", { maps: MAPS_FROM_ROOM });
      const assumes = await reserve("gamemode.practice-ctf-5v5");
      expect(playedOn(assumes)).toBe("arena.lunar-rift");
      expect(assumes.room.roomId).not.toBe(asks.room.roomId);
    });
  });

  it("lands two queued identities in the same reserved duel room", async () => {
    for (const [id, token, name] of [
      ["queue-user-a", "queue-token-a", "Crimson Vector"],
      ["queue-user-b", "queue-token-b", "Silent Quasar"],
    ] as const) {
      usersRepo.create({ id, email: null, pass_hash: null, guest_token: token });
      seedNewUser(configs, id, name);
    }

    const queue = new MatchmakingQueue(reserveArenaPair);
    await queue.enqueue({ playerKey: "queue-user-a", displayName: "Crimson Vector", elo: 1000, mode: "duel-1v1" });
    const second = await queue.enqueue({
      playerKey: "queue-user-b",
      displayName: "Silent Quasar",
      elo: 1000,
      mode: "duel-1v1",
    });
    const first = await queue.heartbeat("queue-user-a");
    expect(first.state).toBe("found");
    expect(second.state).toBe("found");
    if (first.state !== "found" || second.state !== "found") throw new Error("queue did not pair");
    expect(first.reservation.room.roomId).toBe(second.reservation.room.roomId);

    const port = (colyseus.server as unknown as { port: number }).port;
    const sdk = new ColyseusClient(`ws://127.0.0.1:${port}`);
    const [c1, c2] = await Promise.all([
      sdk.consumeSeatReservation(first.reservation as SeatReservation),
      sdk.consumeSeatReservation(second.reservation as SeatReservation),
    ]);
    expect(c1.roomId).toBe(c2.roomId);
    const room = colyseus.getRoomById<ArenaState>(c1.roomId);
    // Names are static PlayerState fields populated before the first simulation
    // tick, so the initial schema snapshot already carries both identities.
    expect([...room.state.players.values()].map((player) => player.displayName).sort()).toEqual([
      "Crimson Vector",
      "Silent Quasar",
    ]);
    await advance(room, 1);
    expect(room.clients).toHaveLength(2);
    expect(room.state.matchPhase).toBe("live");
    await c1.leave();
    await c2.leave();
  });

  it("seats a client that asks for an enemy's hull in a player's one", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 2 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.gunship" });
    expect(room.state.players.get(c1.sessionId)!.shipId).toBe("ship.interceptor");
    await c1.leave();
  });

  it("flies ships, acks valid orders, rejects invalid ones, and reflects module toggles", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 2 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    const c2 = await colyseus.connectTo(room);

    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    const p1 = room.state.players.get(c1.sessionId)!;
    const startX = p1.x;
    const startZ = p1.z;

    // Valid flight order → accepted ack.
    c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0, boost: false, fire: true } });
    const ack1 = await c1.waitForMessage("orderAck");
    expect(ack1).toMatchObject({ seq: 1, accepted: true });

    await advance(room, 20);
    // Server-authoritative position changed.
    expect(p1.x !== startX || p1.z !== startZ).toBe(true);

    // Out-of-range flight axis → rejected by the wire schema.
    c1.send("order", { seq: 2, order: { kind: "flight", throttle: 5, turn: 0, boost: false, fire: true } });
    const ack2 = await c1.waitForMessage("orderAck");
    expect(ack2).toMatchObject({ seq: 2, accepted: false, reason: "malformed" });

    // Malformed order → rejected.
    c1.send("order", { seq: 3, order: { kind: "bogus" } });
    const ack3 = await c1.waitForMessage("orderAck");
    expect(ack3).toMatchObject({ accepted: false, reason: "malformed" });

    // A weapon is limited by its own cycle time and nothing else (heat deleted
    // 2026-08-20), so twenty ticks in it is still ONLINE (2) — and the cycle
    // timer the HUD's cooldown ring reads is replicated.
    expect(p1.modules[0]!.state).toBe(2);
    expect(p1.modules[0]!.cycleTimer).toBeGreaterThan(0);
    expect(p1.modules[0]!.energyCapacity).toBe(0); // a weapon costs no energy
    // The engine bay replicates as RETRACTED (0), not online: every mark of the
    // Earth Engine line carries an afterburner (owner 2026-08-22), and a
    // boost-capable engine spawns down until the pilot presses BOOST. The
    // hull still flies on the engine's passives — state gates the afterburner,
    // not the drive.
    expect(p1.modules[2]!.state).toBe(0); // engine bay: boost armed, not lit
    // The continuous-channel flag rides the same per-module state; a `held`
    // laser must never set it.
    expect(p1.modules[0]!.channeling).toBe(false);

    // A toggle addressed at a WEAPON is accepted at the trust boundary (it is a
    // well-formed order for a hardpoint the ship really has) and then ignored by
    // the sim: weapons have no toggle since 2026-08-21, so the rack stays
    // active (2) rather than retracting.
    c1.send("order", { seq: 4, order: { kind: "moduleToggle", hardpointIndex: 1 } });
    const ack4 = await c1.waitForMessage("orderAck");
    expect(ack4).toMatchObject({ seq: 4, accepted: true });
    await advance(room, 2);
    expect(p1.modules[1]!.state).toBe(2);

    // A per-weapon trigger rides the flight order, and the server accepts it.
    c1.send("order", {
      seq: 5,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: false, triggers: 1 },
    });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 5, accepted: true });
    // …and a mask outside the 16-hardpoint ceiling is malformed, like any axis.
    c1.send("order", {
      seq: 6,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: false, triggers: 1e9 },
    });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 6, accepted: false, reason: "malformed" });

    await c1.leave();
    await c2.leave();
  });

  it("accepts a wire jettisonCountermeasure order and replicates the dropped decoy", async () => {
    // Regression: the sim has handled `jettisonCountermeasure` since 2026-07-31, and
    // `validateOrder` accepts it — but the wire `orderSchema` listed only
    // flight/moduleToggle, so the HUD's JETTISON button worked offline and was
    // acked "malformed" online. This drives the full online path: client wire
    // order → schema → validateOrder → sim → decoy replication.
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    // The stock interceptor fits `module.countermeasure-flare`, which authors a
    // `jettison` block, so the drop lands on the shipped fitting as-is.
    expect(room.state.decoys.size).toBe(0);
    c1.send("order", { seq: 1, order: { kind: "jettisonCountermeasure" } });
    // The accepted ack is the regression assertion: before the schema carried
    // this kind, the very same send came back `{ accepted: false, "malformed" }`.
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 1, accepted: true });

    await advance(room, 2);
    expect(room.state.decoys.size).toBe(1);
    const decoy = [...room.state.decoys.values()][0]!;
    expect(decoy.team).toBe(0); // the dropper's own team — a lure for the enemy
    expect(decoy.lifeFraction).toBeGreaterThan(0);

    await c1.leave();
  });

  it("broadcasts a beam fireEvent and ends the match on elimination", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: SUDDEN_DEATH, minPlayers: 1 });
    const c1 = await colyseus.connectTo(room);
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    // Direct sim access to set up a point-blank, low-hull enemy (task-sanctioned).
    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: {
        world: {
          transforms: Map<number, { pos: { x: number; y: number; z: number }; heading: number }>;
          shipCores: Map<number, { hull: number }>;
        };
        spawnPlayerAt: (shipId: string, fitting: string[], team: number, pos: { x: number; y: number; z: number }, heading: number) => number;
      };
    };
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const playerEntity = room.state.players.get(c1.sessionId)!.entityId;
    const pTf = serverRoom.sim.world.transforms.get(playerEntity)!;
    // Straight down the player's nose: weapons need a sensor LOCK (FLIGHT.md §2),
    // which only accrues while the enemy sits inside the heading-relative cone —
    // dropping it beside the ship would leave the laser cold no matter how long
    // the loop runs.
    const enemyId = serverRoom.sim.spawnPlayerAt(
      "ship.interceptor",
      ship.defaultFitting,
      1,
      { x: pTf.pos.x + Math.cos(pTf.heading) * 10, y: pTf.pos.y, z: pTf.pos.z + Math.sin(pTf.heading) * 10 },
      Math.PI,
    );
    serverRoom.sim.world.shipCores.get(enemyId)!.hull = 8;

    const fireEvents: unknown[] = [];
    const simEvents: Array<{ type: string }> = [];
    c1.onMessage("fireEvent", (m) => fireEvents.push(m));
    c1.onMessage("simEvent", (m) => simEvents.push(m as { type: string }));

    // Focus the enemy and pull the trigger — the laser spawns ONLINE (2026-07-31),
    // so no moduleToggle is needed (one would retract it).
    c1.send("order", { seq: 1, order: { kind: "target", targetId: enemyId } });
    c1.send("order", {
      seq: 2,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: true },
    });

    // Enough ticks for the lock + a few laser cycles to kill 8 hull.
    for (let i = 0; i < 200 && room.state.matchPhase !== "ended"; i++) {
      await advance(room, 1);
    }

    // Let the final broadcast (matchEnded) flush to the client after state sync.
    await new Promise((r) => setTimeout(r, 200));

    expect(fireEvents.length).toBeGreaterThan(0);
    expect(fireEvents.some((e) => (e as { type: string }).type === "beam")).toBe(true);
    expect(room.state.matchPhase).toBe("ended");
    expect(room.state.winnerTeam).toBe(0);
    expect(simEvents.some((e) => e.type === "matchEnded")).toBe(true);

    await c1.leave();
  });

  it("lets go of a dropped pilot's controls, and gives them the same ship back on rejoin", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    const entityId = room.state.players.get(c1.sessionId)!.entityId;
    c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 1, boost: false, fire: true, triggers: 1 } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ accepted: true });
    await advance(room, 3);
    const flight = () =>
      (room as unknown as { sim: ArenaSimulation }).sim.world.flightStates.get(entityId)!;
    expect(flight()).toMatchObject({ throttle: 1, turn: 1, fire: true });

    const { sessionId, reconnectionToken } = c1;
    await c1.leave(false); // the link breaks; nobody chose to leave
    await advance(room, 3);
    // `flight` is level-triggered: without the release this ship would circle at
    // full throttle, firing, for the whole reconnection window.
    expect(flight()).toMatchObject({ throttle: 0, turn: 0, fire: false, triggers: 0 });
    expect(room.state.players.has(sessionId)).toBe(true);

    const port = (colyseus.server as unknown as { port: number }).port;
    const back = await new ColyseusClient(`ws://127.0.0.1:${port}`).reconnect(reconnectionToken);
    const stats = new Promise<unknown>((resolve) => back.onMessage("matchStats", resolve));
    const acks: unknown[] = [];
    back.onMessage("orderAck", (m) => acks.push(m));
    expect(back.sessionId).toBe(sessionId);
    expect(await stats).toHaveProperty("lines");
    expect(room.state.players.get(sessionId)!.entityId).toBe(entityId);

    back.send("order", { seq: 2, order: { kind: "flight", throttle: 0.5, turn: 0, boost: false, fire: false } });
    await vi.waitFor(() => expect(acks).toContainEqual({ seq: 2, accepted: true }));
    await advance(room, 2);
    expect(flight().throttle).toBe(0.5);
    await back.leave();
  });

  it("holds no seat for a client kicked for order spam", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    const { sessionId } = c1;
    const closed = new Promise<number>((resolve) => c1.onLeave(resolve));
    for (let seq = 0; seq < 400; seq++) c1.send("order", { seq, order: { kind: "bogus" } });
    expect(await closed).toBe(4290);
    await vi.waitFor(() => expect(room.state.players.has(sessionId)).toBe(false));
  });

  // -------------------------------------------------------------------------
  // Flight netcode (FLIGHT.md §5)
  // -------------------------------------------------------------------------

  it("flies a ship from wire flight orders and replicates the throttle it is holding", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    const p1 = room.state.players.get(c1.sessionId)!;
    const startX = p1.x;
    const startZ = p1.z;
    const startHeading = p1.heading;
    expect(p1.throttle).toBe(0); // no FlightState yet

    c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0.5, boost: false, fire: true } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 1, accepted: true });

    await advance(room, 30);
    // Level-triggered: ONE order, integrated every tick — position and heading
    // both moved, and the held throttle is replicated (encodeUnit(1) === 255).
    expect(p1.x !== startX || p1.z !== startZ).toBe(true);
    expect(p1.heading).not.toBe(startHeading);
    expect(p1.throttle).toBe(255);

    // Cutting the throttle is another single order; the ship decelerates.
    c1.send("order", { seq: 2, order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: true } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 2, accepted: true });
    await advance(room, 5);
    expect(p1.throttle).toBe(0);

    await c1.leave();
  });

  it("replicates sensor lock progress, locked and targetId to the client", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: {
        world: { transforms: Map<number, { pos: { x: number; y: number; z: number }; heading: number }> };
        spawnPlayerAt: (shipId: string, fitting: (string | null)[], team: number, pos: { x: number; y: number; z: number }, heading: number) => number;
      };
    };
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const p1 = room.state.players.get(c1.sessionId)!;
    expect(p1.locked).toBe(false);
    expect(p1.lockProgress).toBe(0);
    expect(p1.targetId).toBe(-1);

    // Park an enemy straight down the player's nose — inside the heading-relative
    // sensor cone, which is the only thing that fills lockProgress (FLIGHT.md §2).
    const pTf = serverRoom.sim.world.transforms.get(p1.entityId)!;
    const enemyId = serverRoom.sim.spawnPlayerAt(
      "ship.interceptor",
      [...ship.defaultFitting],
      1,
      { x: pTf.pos.x + Math.cos(pTf.heading) * 10, y: pTf.pos.y, z: pTf.pos.z + Math.sin(pTf.heading) * 10 },
      Math.PI,
    );

    for (let i = 0; i < 4 * SIM_TICK_RATE && !p1.locked; i++) await advance(room, 1);
    expect(p1.locked).toBe(true);
    expect(p1.lockProgress).toBe(255); // encodeUnit(1) — a completed lock
    expect(p1.targetId).toBe(enemyId);

    await c1.leave();
  });

  it("rejects malformed flight orders as malformed without disturbing a legitimate client", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 2 });
    const cheat = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    const honest = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    const cheatState = room.state.players.get(cheat.sessionId)!;
    const before = { x: cheatState.x, z: cheatState.z, heading: cheatState.heading };

    // Non-finite and out-of-range axes are refused at the trust boundary
    // (orderSchema) — the sim never sees them, so no heading/position poisoning.
    const bad = [
      { throttle: Number.NaN, turn: 0, boost: false, fire: true },
      { throttle: 0.5, turn: Number.POSITIVE_INFINITY, boost: false, fire: true },
      { throttle: Number.NEGATIVE_INFINITY, turn: 0, boost: false, fire: true },
      { throttle: 5, turn: 0, boost: false, fire: true },
      { throttle: -0.5, turn: 0, boost: false, fire: true },
      { throttle: 0.5, turn: -3, boost: false, fire: true },
      { throttle: 0.5, turn: 1.5, boost: false, fire: true },
    ];
    for (let i = 0; i < bad.length; i++) {
      cheat.send("order", { seq: i + 1, order: { kind: "flight", ...bad[i] } });
      expect(await cheat.waitForMessage("orderAck"), JSON.stringify(bad[i])).toMatchObject({
        seq: i + 1,
        accepted: false,
        reason: "malformed",
      });
    }

    await advance(room, 10);
    // Nothing was applied: the ship never acquired a FlightState.
    expect(cheatState.throttle).toBe(0);
    expect(Number.isFinite(cheatState.x)).toBe(true);
    expect(cheatState.x).toBe(before.x);
    expect(cheatState.z).toBe(before.z);
    expect(cheatState.heading).toBe(before.heading);

    // The other client is untouched and still flies.
    const honestState = room.state.players.get(honest.sessionId)!;
    honest.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0, boost: false, fire: true } });
    expect(await honest.waitForMessage("orderAck")).toMatchObject({ seq: 1, accepted: true });
    await advance(room, 20);
    expect(honestState.throttle).toBe(255);
    expect(honestState.x !== before.x || honestState.z !== before.z).toBe(true);

    await cheat.leave();
    await honest.leave();
  });

  it("requires a boolean fire flag on human wire orders", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const client = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    client.send("order", { seq: 1, order: { kind: "flight", throttle: 0, turn: 0, boost: false } });
    expect(await client.waitForMessage("orderAck")).toMatchObject({
      seq: 1,
      accepted: false,
      reason: "malformed",
    });

    client.send("order", {
      seq: 2,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: "yes" },
    });
    expect(await client.waitForMessage("orderAck")).toMatchObject({
      seq: 2,
      accepted: false,
      reason: "malformed",
    });

    await client.leave();
  });

  it("charges one trigger-bearing flight order as one budget slot", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const client = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    const internal = colyseus.getRoomById(room.roomId) as unknown as {
      orderRates: Map<string, { count: number }>;
    };
    const before = internal.orderRates.get(client.sessionId)?.count ?? 0;

    client.send("order", {
      seq: 1,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: true },
    });
    expect(await client.waitForMessage("orderAck")).toMatchObject({ seq: 1, accepted: true });
    expect(internal.orderRates.get(client.sessionId)?.count).toBe(before + 1);

    await client.leave();
  });

  // -------------------------------------------------------------------------
  // Bubble netcode (BUBBLE.md §B) — the third axis on the wire
  // -------------------------------------------------------------------------

  it("flies a wire pitch order off the ground plane and replicates y and pitch", async () => {
    // Pin the arena: the spawn altitude asserted below is ring-nebula's authored
    // value, and the gamemode's defaultArena is editable content.
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", arena: "arena.ring-nebula", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    const p1 = room.state.players.get(c1.sessionId)!;
    // The authored spawn altitude is replicated before any order; the level nose
    // keeps the following climb attributable to the pitch input.
    const startY = decodeCenti(p1.y);
    // ring-nebula's first team-0 pad, and deliberately BELOW the plane: a spawn
    // altitude of 0 would let a broken y codec pass this test.
    expect(startY).toBe(-15);
    expect(p1.pitch).toBe(0);

    c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0, pitchStick: 1, boost: false, fire: true } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 1, accepted: true });

    // ~0.85 s of climb — enough to clear the +1 unit asserted below at any rate.
    await advance(room, Math.round(0.85 * SIM_TICK_RATE));

    // The SIM moved off-plane (the point of the stage), and the two new fields
    // carry it: y through the same centi codec as x/z, pitch through the signed
    // int16 pair. Cross-check against the server's own transform so a codec that
    // silently clamped or wrapped could not pass.
    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: { world: { transforms: Map<number, { pos: { x: number; y: number; z: number }; pitch: number }> } };
    };
    const tf = serverRoom.sim.world.transforms.get(p1.entityId)!;
    expect(tf.pos.y).toBeGreaterThan(startY + 1);
    expect(tf.pitch).toBeGreaterThan(0);
    // Deci-unit wire precision since the CTF arena doubled (2026-08-05).
    expect(decodeCenti(p1.y)).toBeCloseTo(tf.pos.y, 1);
    expect(decodePitch(p1.pitch)).toBeCloseTo(tf.pitch, 3);

    // Nose back down: pitch is HELD state, so the ship keeps climbing until an
    // order says otherwise — and the replicated pitch must go NEGATIVE, which is
    // precisely what routing it through the heading codec would have destroyed.
    c1.send("order", { seq: 2, order: { kind: "flight", throttle: 1, turn: 0, pitchStick: -1, boost: false, fire: true } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 2, accepted: true });
    await advance(room, Math.round(1.0 * SIM_TICK_RATE)); // ~1 s nose-down
    expect(tf.pitch).toBeLessThan(0);
    expect(p1.pitch).toBeLessThan(0);
    expect(decodePitch(p1.pitch)).toBeCloseTo(tf.pitch, 3);

    await c1.leave();
  });

  it("rejects a malformed pitchStick as malformed, without kicking the client or touching its attitude", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    const p1 = room.state.players.get(c1.sessionId)!;
    const spawnY = p1.y;
    let left = false;
    c1.onLeave(() => (left = true));

    // A bad pitch axis is a bad order, exactly like a bad turn axis: refused at
    // the trust boundary so the sim never stores it. Sending a handful of them
    // is a validation failure, not abuse — the client stays connected.
    const bad: unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2, -1.5, "up", null];
    for (let i = 0; i < bad.length; i++) {
      c1.send("order", { seq: i + 1, order: { kind: "flight", throttle: 0.5, turn: 0, pitchStick: bad[i], boost: false, fire: true } });
      expect(await c1.waitForMessage("orderAck"), String(bad[i])).toMatchObject({
        seq: i + 1,
        accepted: false,
        reason: "malformed",
      });
    }

    await advance(room, 10);
    expect(left).toBe(false);
    expect(p1.throttle).toBe(0); // no FlightState was ever stored
    expect(p1.y).toBe(spawnY);
    expect(p1.pitch).toBe(0);

    // Omitting the axis entirely is legal (pitch is held state — absent means
    // "unchanged", the same as a centred stick), and the client still flies.
    c1.send("order", { seq: 99, order: { kind: "flight", throttle: 1, turn: 0, boost: false, fire: true } });
    expect(await c1.waitForMessage("orderAck")).toMatchObject({ seq: 99, accepted: true });
    await advance(room, 10);
    expect(p1.throttle).toBe(255);
    expect(p1.pitch).toBe(0); // still level: no pitch order was ever accepted

    await c1.leave();
  });

  it("kicks a client that floods flight orders past the rate limit", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    const acks: Array<{ accepted: boolean; reason?: string }> = [];
    c1.onMessage("orderAck", (m) => acks.push(m as { accepted: boolean; reason?: string }));
    const closed = new Promise<number>((resolve) => c1.onLeave((code) => resolve(code)));

    // maxOrdersPerSec (20) + ABUSE_KICK_THRESHOLD (40) rate-limited orders, all
    // inside one window: every order here is individually VALID, so this is the
    // rate limiter doing the work, not validation.
    for (let i = 0; i < 150; i++) {
      c1.send("order", { seq: i + 1, order: { kind: "flight", throttle: 0.5, turn: 0, boost: false, fire: true } });
    }

    const code = await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 4000))]);
    expect(code).toBe(4290); // custom close code: rate-limit kick
    expect(acks.some((a) => !a.accepted && a.reason === "rate-limited")).toBe(true);
  });

  it("forgives burst abuse after clean windows while sustained flooding still kicks", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      minPlayers: 1,
    });
    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      maxOrdersPerSec: number;
      orderRates: Map<string, { windowStart: number; count: number; abuse: number }>;
      rateLimited(client: { sessionId: string; leave(code: number): void }): boolean;
    };
    const leave = vi.fn();
    const client = { sessionId: "burst-test", leave };
    serverRoom.orderRates.set(client.sessionId, {
      windowStart: Date.now(),
      count: 0,
      abuse: 0,
    });

    // One brief burst creates abuse debt.
    for (let i = 0; i < serverRoom.maxOrdersPerSec + 5; i++) {
      serverRoom.rateLimited(client);
    }
    const rate = serverRoom.orderRates.get(client.sessionId)!;
    expect(rate.abuse).toBe(5);

    // First rollover ends the abusive window; the next sparse window is clean.
    rate.windowStart -= 1000;
    expect(serverRoom.rateLimited(client)).toBe(false);
    expect(rate.abuse).toBe(5);
    // Rolling that clean window clears the old burst instead of accumulating it
    // toward a kick for the rest of the match.
    rate.windowStart -= 1000;
    expect(serverRoom.rateLimited(client)).toBe(false);
    expect(rate.abuse).toBe(0);
    expect(leave).not.toHaveBeenCalled();

    // Consecutive flooding never supplies a clean window and still reaches the
    // same sustained-abuse kick path covered by the socket-level flood test.
    for (let i = 0; i < serverRoom.maxOrdersPerSec + 40; i++) {
      serverRoom.rateLimited(client);
    }
    expect(leave).toHaveBeenCalledWith(4290);
  });

  it("counts MALFORMED order messages against the rate limit and kicks the flooder (review Finding 1)", async () => {
    // The limiter used to run AFTER Zod parsing, so an unparseable message was
    // answered with a `malformed` ack and never charged to the budget: an
    // authenticated client could hold the server in an unbounded parse-and-reply
    // loop forever, never incrementing the abuse counter, never being kicked.
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    const acks: Array<{ accepted: boolean; reason?: string }> = [];
    c1.onMessage("orderAck", (m) => acks.push(m as { accepted: boolean; reason?: string }));
    const closed = new Promise<number>((resolve) => c1.onLeave((code) => resolve(code)));

    // Every message here is structurally invalid (unknown discriminant, bogus
    // axis types) — the exact traffic the old ordering served for free.
    for (let i = 0; i < 150; i++) {
      c1.send("order", { seq: i + 1, order: { kind: "warp", axis: "sideways" } });
    }

    const code = await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 4000))]);
    expect(code).toBe(4290); // same rate-limit kick a valid-order flood earns
    expect(acks.some((a) => !a.accepted && a.reason === "rate-limited")).toBe(true);
  });

  /**
   * The start countdown (ArenaSimulation) is server-authoritative so both clients
   * count the SAME numbers off the SAME clock. This suite otherwise runs with the
   * countdown zeroed, so these tests install the shipped 3 s locally.
   */
  describe("match-start countdown", () => {
    const COUNTDOWN = 3;
    /** With the duel's opening film (`introSec`) ahead of it. */
    const LEAD_IN = COUNTDOWN + 4.5;

    /** Swap the pinned pack's countdown for the duration of one test. */
    async function withCountdown(seconds: number, body: () => Promise<void>): Promise<void> {
      const tuning = configs.getAll<TuningConfig>("tuning")[0]!;
      expect(configs.replace({ ...tuning, matchCountdownSec: seconds }).ok).toBe(true);
      try {
        await body();
      } finally {
        expect(configs.replace({ ...tuning, matchCountdownSec: 0 }).ok).toBe(true);
      }
    }

    it("replicates the sim's countdown and holds the ship still until GO", async () => {
      await withCountdown(COUNTDOWN, async () => {
        const room = await colyseus.createRoom<ArenaState>("arena", {
          gamemode: "gamemode.duel-1v1",
          minPlayers: 1,
        });
        const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
        await advance(room, 1);

        // The room is live (its lifecycle), while the SIM is counting down.
        expect(room.state.matchPhase).toBe("live");
        expect(room.state.countdownRemaining).toBeGreaterThan(0);
        expect(room.state.countdownRemaining).toBeLessThanOrEqual(LEAD_IN);

        const p1 = room.state.players.get(c1.sessionId)!;
        const startX = p1.x;
        const startZ = p1.z;

        // Full throttle held through the countdown. The order is ACCEPTED (the
        // sim stores it without integrating), so no "not-live" rejection.
        const acks: Array<{ accepted: boolean; reason?: string }> = [];
        c1.onMessage("orderAck", (m) => acks.push(m as { accepted: boolean; reason?: string }));
        c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0, boost: false, fire: true } });
        await advance(room, 20);

        expect(acks.some((a) => a.accepted)).toBe(true);
        expect(acks.some((a) => a.reason === "not-live")).toBe(false);
        expect(p1.x).toBe(startX);
        expect(p1.z).toBe(startZ);
        expect(p1.throttle).toBe(255); // encodeUnit(1) — the held state IS replicated
        expect(room.state.matchTimer).toBe(0);

        // Run the clock out: the held throttle bites immediately at GO. Budget
        // derived from the tick rate: the countdown is COUNTDOWN seconds of
        // sim time, plus one spare second.
        for (let i = 0; i < (LEAD_IN + 1) * SIM_TICK_RATE && room.state.countdownRemaining > 0; i++) await advance(room, 1);
        expect(room.state.countdownRemaining).toBe(0);
        await advance(room, 10);
        expect(p1.x === startX && p1.z === startZ).toBe(false);
        expect(room.state.matchTimer).toBeGreaterThan(0);

        await c1.leave();
      });
    });

    it("broadcasts the 3-2-1-GO beats so both clients cue on the same tick", async () => {
      await withCountdown(COUNTDOWN, async () => {
        const room = await colyseus.createRoom<ArenaState>("arena", {
          gamemode: "gamemode.duel-1v1",
          minPlayers: 2,
        });
        const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
        const c2 = await colyseus.connectTo(room);
        const beats1: number[] = [];
        const beats2: number[] = [];
        let started = 0;
        for (const [client, beats] of [
          [c1, beats1],
          [c2, beats2],
        ] as const) {
          client.onMessage("simEvent", (m) => {
            const ev = m as { type: string; remaining?: number };
            if (ev.type === "countdownTick") beats.push(ev.remaining!);
            if (ev.type === "matchStarted" && client === c1) started++;
          });
        }

        for (let i = 0; i < (LEAD_IN + 2) * SIM_TICK_RATE && room.state.countdownRemaining > 0; i++) await advance(room, 1);
        await new Promise((r) => setTimeout(r, 250)); // let the broadcasts flush

        expect(beats1).toEqual([3, 2, 1]);
        // Both clients got the identical sequence — the whole point of putting the
        // countdown in the sim rather than in each client.
        expect(beats2).toEqual(beats1);
        expect(started).toBe(1);

        await c1.leave();
        await c2.leave();
      });
    });

    it("starts instantly when the pack authors 0", async () => {
      await withCountdown(0, async () => {
        const room = await colyseus.createRoom<ArenaState>("arena", {
          gamemode: "gamemode.duel-1v1",
          minPlayers: 1,
        });
        const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
        await advance(room, 2);
        expect(room.state.countdownRemaining).toBe(0);
        expect(room.state.matchTimer).toBeGreaterThan(0);
        await c1.leave();
      });
    });
  });

  it("relays lockAcquired over the wire so online clients get the lock cue (review Finding 7)", async () => {
    // `toSimEventMessage` dropped both lock events, so the reticle's audio and
    // haptic cue (soundIds.ts / Haptics.ts) only ever fired in practice mode.
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 1);

    const simEvents: Array<{ type: string; entityId?: number; targetId?: number }> = [];
    c1.onMessage("simEvent", (m) => simEvents.push(m as { type: string; entityId?: number; targetId?: number }));

    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: {
        world: { transforms: Map<number, { pos: { x: number; y: number; z: number }; heading: number }> };
        spawnPlayerAt: (shipId: string, fitting: (string | null)[], team: number, pos: { x: number; y: number; z: number }, heading: number) => number;
      };
    };
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const p1 = room.state.players.get(c1.sessionId)!;
    // Straight down the nose, inside the sensor cone — the only thing that fills
    // lock progress (FLIGHT.md §2).
    const pTf = serverRoom.sim.world.transforms.get(p1.entityId)!;
    const enemyId = serverRoom.sim.spawnPlayerAt(
      "ship.interceptor",
      [...ship.defaultFitting],
      1,
      { x: pTf.pos.x + Math.cos(pTf.heading) * 10, y: pTf.pos.y, z: pTf.pos.z + Math.sin(pTf.heading) * 10 },
      Math.PI,
    );

    for (let i = 0; i < 4 * SIM_TICK_RATE && !p1.locked; i++) await advance(room, 1);
    expect(p1.locked).toBe(true);
    await new Promise((r) => setTimeout(r, 200)); // let the broadcast flush

    const acquired = simEvents.find((e) => e.type === "lockAcquired");
    expect(acquired).toBeDefined();
    expect(acquired).toMatchObject({ entityId: p1.entityId, targetId: enemyId });

    await c1.leave();
  });

  it("rejects orders sent before the match goes live", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 2 });
    const c1 = await colyseus.connectTo(room);
    // Only one human joined → still waiting.
    expect(room.state.matchPhase).toBe("waiting");
    c1.send("order", { seq: 1, order: { kind: "flight", throttle: 1, turn: 0, boost: false, fire: true } });
    const ack = await c1.waitForMessage("orderAck");
    expect(ack).toMatchObject({ seq: 1, accepted: false, reason: "not-live" });
    await c1.leave();
  });

  it("rejects anon join when DEV_ALLOW_ANON=0 and accepts a valid token", async () => {
    const prev = process.env.DEV_ALLOW_ANON;
    process.env.DEV_ALLOW_ANON = "0";
    try {
      // Seed a user + default fitting; join with its token + fittingId.
      usersRepo.create({ id: "u-join", email: null, pass_hash: null, guest_token: "gt-join" });
      seedNewUser(configs, "u-join", "Ace");
      const fitting = fittingsRepo.byUser("u-join")[0]!;
      const token = signAccessToken("u-join");

      const roomA = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
      const c = await colyseus.connectTo(roomA, { token, fittingId: fitting.id });
      await advance(roomA, 1);
      const ps = roomA.state.players.get(c.sessionId)!;
      expect(ps.displayName).toBe("Ace");
      expect(ps.shipId).toBe(fitting.ship_id);

      // A separate room: an anonymous (tokenless) join is rejected.
      const roomB = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
      await expect(colyseus.connectTo(roomB)).rejects.toBeDefined();

      await c.leave();
    } finally {
      process.env.DEV_ALLOW_ANON = prev;
    }
  });

  it("grants match rewards to an authenticated participant on match end", async () => {
    usersRepo.create({ id: "u-win", email: null, pass_hash: null, guest_token: "gt-win" });
    seedNewUser(configs, "u-win", "Winner");
    const before = profilesRepo.byUser("u-win")!;
    const token = signAccessToken("u-win");

    // No minPlayers override → rewardsEligible room. Two real
    // clients: c1 (authed, team 0) vs c2 (anon, team 1).
    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: SUDDEN_DEATH });
    const c1 = await colyseus.connectTo(room, { token });
    const c2 = await colyseus.connectTo(room);
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: {
        world: {
          shipCores: Map<number, { hull: number }>;
          transforms: Map<number, { pos: { x: number; y: number; z: number }; heading: number }>;
        };
      };
    };
    // Force the enemy (c2) to near-death and park it point-blank ahead of c1 —
    // inside the sensor cone, or the lock never completes and nothing fires
    // (FLIGHT.md §2). ALL THREE axes: deep-field's authored pads sit at
    // different altitudes, and leaving y at the spawn's own value silently
    // relied on the old spawn selector pairing pads only 2.8u apart in y. The
    // occupancy-aware selector pairs sp-a1 (y=7) with sp-b1 (y=-7), and a 14u
    // vertical offset over an 8u planar one is ~60° off the nose — outside any
    // sensor cone, so the lock never formed and the match never ended.
    const playerId = room.state.players.get(c1.sessionId)!.entityId;
    const enemyId = room.state.players.get(c2.sessionId)!.entityId;
    const pTf = serverRoom.sim.world.transforms.get(playerId)!;
    const ePos = serverRoom.sim.world.transforms.get(enemyId)!.pos;
    ePos.x = pTf.pos.x + Math.cos(pTf.heading) * 8;
    ePos.y = pTf.pos.y;
    ePos.z = pTf.pos.z + Math.sin(pTf.heading) * 8;
    serverRoom.sim.world.shipCores.get(enemyId)!.hull = 8;

    const rewards: Array<{ type: string; credits: number; xp: number }> = [];
    c1.onMessage("simEvent", (m) => rewards.push(m as { type: string; credits: number; xp: number }));

    // The enemy is parked dead ahead inside the sensor cone, so automatic
    // targeting (FLIGHT.md §2) locks it; the laser spawns ONLINE (2026-07-31),
    // so pulling the trigger is all it takes.
    c1.send("order", {
      seq: 1,
      order: { kind: "flight", throttle: 0, turn: 0, boost: false, fire: true },
    });

    for (let i = 0; i < 15 * SIM_TICK_RATE && room.state.matchPhase !== "ended"; i++) await advance(room, 1);
    await new Promise((r) => setTimeout(r, 200));

    expect(room.state.matchPhase).toBe("ended");
    const after = profilesRepo.byUser("u-win")!;
    // Won (win reward) + at least one frag (perKill) → credits + xp increased.
    expect(after.credits).toBeGreaterThan(before.credits);
    expect(after.xp).toBeGreaterThan(before.xp);
    expect(rewards.some((r) => r.type === "matchRewards" && r.credits > 0)).toBe(true);

    await c1.leave();
    await c2.leave();
  });

  it("rejects a second join from a userId already in the room (3b)", async () => {
    usersRepo.create({ id: "u-dupe", email: null, pass_hash: null, guest_token: "gt-dupe" });
    seedNewUser(configs, "u-dupe", "Dupe");
    const token = signAccessToken("u-dupe");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1" });
    const c1 = await colyseus.connectTo(room, { token });
    await advance(room, 1);
    // Same token/userId a second time → join rejected.
    await expect(colyseus.connectTo(room, { token })).rejects.toBeDefined();
    await c1.leave();
  });

  it("preserves hardpoint positions: sparse fit toggles the right module (9)", async () => {
    // Seed a user whose fitting leaves slots 1 and 2 empty: {0:laser, 3:generator}.
    // Slot 3 is the light hull's generator bay since the internal bay landed.
    usersRepo.create({ id: "u-sparse", email: null, pass_hash: null, guest_token: "gt-sparse" });
    seedNewUser(configs, "u-sparse", "Sparse");
    // Own the shield so the fit is legal, then save the sparse fitting.
    ownedModulesRepo.grant("u-sparse", "module.generator-earth-eng1", 1);
    const fit = fittingsRepo.create({
      id: "fit-sparse",
      user_id: "u-sparse",
      ship_id: "ship.interceptor",
      name: "Sparse",
      hardpointMap: { "0": "module.laser-mk1", "3": "module.generator-earth-eng1" },
    });
    const token = signAccessToken("u-sparse");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, fittingId: fit.id });
    await advance(room, 1);

    const ps = room.state.players.get(c.sessionId)!;
    // Two fitted modules; the generator answers slot index 3 (not compacted 1).
    expect(ps.modules.length).toBe(2);
    const generatorModule = [...ps.modules].find((m) => m.hardpointIndex === 3)!;
    expect(generatorModule).toBeDefined();

    // Toggling slot index 1 (empty) is rejected.
    c.send("order", { seq: 1, order: { kind: "moduleToggle", hardpointIndex: 1 } });
    const badAck = await c.waitForMessage("orderAck");
    expect(badAck).toMatchObject({ seq: 1, accepted: false, reason: "bad-hardpoint" });

    // Toggling slot index 3 addresses the generator, proving the index survived
    // the sparse fit rather than being compacted.
    c.send("order", { seq: 2, order: { kind: "moduleToggle", hardpointIndex: 3 } });
    const okAck = await c.waitForMessage("orderAck");
    expect(okAck).toMatchObject({ seq: 2, accepted: true });
    await advance(room, 2);
    // The generator is an always-on internal, so the toggle RETRACTS it (0).
    const generatorAfter = [...ps.modules].find((m) => m.hardpointIndex === 3)!;
    expect(generatorAfter.state).toBe(0);

    await c.leave();
  });

  it("fires a support pulse from a client's tap and replicates what it did (owner 2026-08-22)", async () => {
    // The whole ONLINE path for the 2026-08-22 modules in one test: the client
    // sends the same `moduleToggle` a shield uses, the room validates and
    // applies it, the server-authoritative sim spends the pulse, and the result
    // comes back down the wire. Nothing here is new netcode — that is the point.
    usersRepo.create({ id: "u-ray", email: null, pass_hash: null, guest_token: "gt-ray" });
    seedNewUser(configs, "u-ray", "Ray");
    ownedModulesRepo.grant("u-ray", "module.ray-slow-mk1", 1);
    // The ray is a level-3 module; the fitting validator enforces that.
    profilesRepo.setProgress("u-ray", 5, 0, 0);
    const fit = fittingsRepo.create({
      id: "fit-ray",
      user_id: "u-ray",
      ship_id: "ship.interceptor",
      name: "Ray",
      hardpointMap: { "0": "module.laser-mk1", "1": "module.ray-slow-mk1" },
    });
    const token = signAccessToken("u-ray");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 2 });
    const shooter = await colyseus.connectTo(room, { token, fittingId: fit.id });
    const victim = await colyseus.connectTo(room, {});
    await advance(room, 2);

    const shooterId = room.state.players.get(shooter.sessionId)!.entityId;
    const victimId = room.state.players.get(victim.sessionId)!.entityId;
    // Park the two hulls in each other's faces and hand the shooter its lock,
    // so the pulse has something to reach for without flying a whole approach.
    // (`room` is the test harness's typed façade; the live sim is not on it —
    // same cast the LoS/kill tests above use.)
    const world = (room as unknown as { sim: ArenaSimulation }).sim.world;
    world.transforms.get(victimId)!.pos = { x: 20, y: 0, z: 0 };
    world.transforms.get(shooterId)!.pos = { x: 0, y: 0, z: 0 };
    const ref = world.targets.get(shooterId)!;
    ref.targetId = victimId;
    ref.lockProgress = world.shipCores.get(shooterId)!.sensors.lockTimeSec;
    ref.locked = true;

    shooter.send("order", { seq: 1, order: { kind: "moduleToggle", hardpointIndex: 1 } });
    const ack = await shooter.waitForMessage("orderAck");
    expect(ack).toMatchObject({ seq: 1, accepted: true });
    await advance(room, 30);

    // The victim is slowed in the sim AND on the wire, where both clients read it.
    expect(world.slows.get(victimId)?.factor).toBeGreaterThan(0);
    expect(room.state.players.get(victim.sessionId)!.slowFactor).toBeGreaterThan(0);
    // And the emitter is cold, on the `cycleTimer` the HUD already draws.
    const rayState = [...room.state.players.get(shooter.sessionId)!.modules].find((m) => m.hardpointIndex === 1)!;
    expect(rayState.cycleTimer).toBeGreaterThan(0);

    await shooter.leave();
    await victim.leave();
  });

  /**
   * Owner 2026-08-22: one loadout per hull, and the client stops sending a
   * fitting id entirely — it has none to send. The room looks the row up from
   * the authenticated user plus the hull in the join options, which is also what
   * makes the id unforgeable: the user half is not the client's to choose.
   */
  it("flies the pilot's ONE loadout for the requested hull, with no fittingId on the wire", async () => {
    usersRepo.create({ id: "u-implicit", email: null, pass_hash: null, guest_token: "gt-implicit" });
    seedNewUser(configs, "u-implicit", "Implicit");
    fittingsRepo.upsert({
      id: loadoutFittingId("u-implicit", "ship.interceptor"),
      user_id: "u-implicit",
      ship_id: "ship.interceptor",
      hardpointMap: { "0": "module.laser-mk1" },
    });
    const token = signAccessToken("u-implicit");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, shipId: "ship.interceptor" });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    expect(ps.shipId).toBe("ship.interceptor");
    expect([...ps.modules].map((m) => m.moduleId)).toEqual(["module.laser-mk1"]);
    await c.leave();
  });

  it("falls back to the hull's stock fit for a pilot with no loadout for it", async () => {
    usersRepo.create({ id: "u-noload", email: null, pass_hash: null, guest_token: "gt-noload" });
    seedNewUser(configs, "u-noload", "No loadout");
    // Nothing stored for this hull at all — an account that predates it, or one
    // whose migration has yet to run. It must still get into the match.
    fittingsRepo.delete(loadoutFittingId("u-noload", "ship.interceptor"));
    const token = signAccessToken("u-noload");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, shipId: "ship.interceptor" });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    expect(ps.shipId).toBe("ship.interceptor");
    expect([...ps.modules].length).toBeGreaterThan(0);
    await c.leave();
  });

  it("flies a STORED fitting that no longer matches the hull's sockets, minus the stale slots", async () => {
    // The 2026-08-22 hardpoint pass cut and re-ordered every hull's mounts under
    // fittings already sitting in this table. Rejecting those would have locked
    // every player who ever saved a loadout out of the game, so the room prunes
    // the slots the hull no longer has and flies the rest.
    usersRepo.create({ id: "u-stale", email: null, pass_hash: null, guest_token: "gt-stale" });
    seedNewUser(configs, "u-stale", "Stale");
    const fit = fittingsRepo.create({
      id: "fit-stale",
      user_id: "u-stale",
      ship_id: "ship.interceptor",
      name: "Stale",
      hardpointMap: {
        "0": "module.laser-mk1",
        // Index 7 no longer exists on the light hull (7 fittable slots, 0..6),
        // and a passive utility is no longer accepted on any hardpoint anyway.
        "7": "module.utility-armor-plating",
      },
    });
    const token = signAccessToken("u-stale");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, fittingId: fit.id });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    // The surviving slot flew; the stale one is simply absent.
    expect([...ps.modules].map((m) => m.hardpointIndex)).toEqual([0]);
    expect([...ps.modules][0]!.moduleId).toBe("module.laser-mk1");
    await c.leave();
  });

  it("falls back to the stock loadout when NOTHING of a stored fitting survives the pack", async () => {
    usersRepo.create({ id: "u-gone", email: null, pass_hash: null, guest_token: "gt-gone" });
    seedNewUser(configs, "u-gone", "Gone");
    const fit = fittingsRepo.create({
      id: "fit-gone",
      user_id: "u-gone",
      ship_id: "ship.interceptor",
      name: "Gone",
      // Every entry addresses a slot this hull no longer has.
      hardpointMap: { "7": "module.laser-mk1", "9": "module.missile-mk1" },
    });
    const token = signAccessToken("u-gone");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, fittingId: fit.id });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    // The HULL the player chose, on its stock fitting — an empty hull is not a
    // loadout, and swapping their ship as well would be a second surprise.
    expect(ps.shipId).toBe("ship.interceptor");
    const stock = configs.get<ShipConfig>("ship", "ship.interceptor")!.defaultFitting.filter((m) => m !== null);
    expect(ps.modules.length).toBe(stock.length);
    await c.leave();
  });

  it("flies a fitting full of DELETED module ids rather than rejecting the join (2026-08-22)", async () => {
    // The internal rework deleted twenty-five module ids outright — the whole
    // transformer family, and every old engine, generator and sensor — and
    // renamed the `in-transformer` socket to `in-hull`. Every fitting saved
    // before it therefore names modules the pack no longer ships, in a bay that
    // now accepts a different family.
    //
    // That is the pack changing under a database row, not a player misbehaving,
    // so it prunes exactly like a vanished socket. Before this, `unknown-module`
    // came back out of `validateFitting` and the join was REFUSED, which would
    // have locked out every stored loadout in existence.
    usersRepo.create({ id: "u-dead", email: null, pass_hash: null, guest_token: "gt-dead" });
    seedNewUser(configs, "u-dead", "Dead ids");
    const fit = fittingsRepo.create({
      id: "fit-dead",
      user_id: "u-dead",
      ship_id: "ship.interceptor",
      name: "Pre-rework",
      hardpointMap: {
        "0": "module.laser-mk1",
        "2": "module.engine-civ", // deleted with the old engine line
        "3": "module.generator-compact", // deleted with the old generators
        "4": "module.transformer-stock", // family retired; the bay is `hull` now
        "6": "module.sensors-basic", // deleted with the old sensor line
      },
    });
    const token = signAccessToken("u-dead");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, fittingId: fit.id });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    // The one still-shipped module flew; the four dead ids are simply absent,
    // and nothing threw on the way in.
    expect([...ps.modules].map((m) => m.hardpointIndex)).toEqual([0]);
    expect([...ps.modules][0]!.moduleId).toBe("module.laser-mk1");
    await c.leave();
  });

  it("falls all the way back to stock when EVERY id in a stored fitting was deleted", async () => {
    usersRepo.create({ id: "u-allde", email: null, pass_hash: null, guest_token: "gt-allde" });
    seedNewUser(configs, "u-allde", "All dead");
    const fit = fittingsRepo.create({
      id: "fit-allde",
      user_id: "u-allde",
      ship_id: "ship.interceptor",
      name: "All pre-rework internals",
      hardpointMap: {
        "2": "module.engine-racing",
        "3": "module.generator-siege",
        "4": "module.transformer-cryo",
        "6": "module.sensors-precision",
      },
    });
    const token = signAccessToken("u-allde");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, fittingId: fit.id });
    await advance(room, 1);
    const ps = room.state.players.get(c.sessionId)!;
    expect(ps.shipId).toBe("ship.interceptor");
    // The hull's stock loadout — which is now the four baseline internals plus
    // the two stock racks, all of them free and level 1, so a fresh user owns
    // every one of them and the fall-back cannot itself fail ownership.
    const stock = configs.get<ShipConfig>("ship", "ship.interceptor")!.defaultFitting.filter((m) => m !== null);
    expect([...ps.modules].map((m) => m.moduleId)).toEqual(stock);
    await c.leave();
  });

  it("rejects a join whose fitting references an unowned module (Finding 1)", async () => {
    usersRepo.create({ id: "u-cheat", email: null, pass_hash: null, guest_token: "gt-cheat" });
    seedNewUser(configs, "u-cheat", "Cheater");
    // Craft an illegal fitting directly in the repo: shield-mk2 is a priced module
    // the fresh user does not own (family-legal for hardpoint 1).
    const fit = fittingsRepo.create({
      id: "fit-cheat",
      user_id: "u-cheat",
      ship_id: "ship.interceptor",
      name: "Cheat",
      hardpointMap: { "0": "module.laser-mk1", "1": "module.shield-mk2" },
    });
    const token = signAccessToken("u-cheat");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    // resolveFitting validates the loadout in onJoin → join rejected.
    await expect(colyseus.connectTo(room, { token, fittingId: fit.id })).rejects.toBeDefined();
  });

  describe("cosmetics (protocol 5)", () => {
    it("replicates an owned, applicable paint and falls back to the DB selection", async () => {
      usersRepo.create({ id: "u-paint", email: null, pass_hash: null, guest_token: "gt-paint" });
      seedNewUser(configs, "u-paint", "Painter");
      ownedCosmeticsRepo.grant("u-paint", "cosmetic.paint-interceptor-red");
      const token = signAccessToken("u-paint");

      const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
      const c = await colyseus.connectTo(room, { token, shipId: "ship.interceptor", cosmeticId: "cosmetic.paint-interceptor-red" });
      await advance(room, 1);
      expect(room.state.players.get(c.sessionId)!.cosmeticId).toBe("cosmetic.paint-interceptor-red");
      await c.leave();

      // No join-option paint: the account's saved selection is what flies.
      selectedCosmeticsRepo.set("u-paint", "ship.interceptor", "cosmetic.paint-interceptor-red");
      const room2 = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
      const c2 = await colyseus.connectTo(room2, { token, shipId: "ship.interceptor" });
      await advance(room2, 1);
      expect(room2.state.players.get(c2.sessionId)!.cosmeticId).toBe("cosmetic.paint-interceptor-red");
      await c2.leave();
    });

    it("sanitizes an unowned, unknown or wrong-hull paint to standard instead of refusing the join", async () => {
      usersRepo.create({ id: "u-nopaint", email: null, pass_hash: null, guest_token: "gt-nopaint" });
      seedNewUser(configs, "u-nopaint", "Bare");
      // Owned but authored for ship.brawler only.
      ownedCosmeticsRepo.grant("u-nopaint", "cosmetic.paint-brawler-red");
      const token = signAccessToken("u-nopaint");

      for (const cosmeticId of ["cosmetic.paint-violet", "cosmetic.paint-nonexistent", "cosmetic.paint-brawler-red"]) {
        const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
        const c = await colyseus.connectTo(room, { token, shipId: "ship.interceptor", cosmeticId });
        await advance(room, 1);
        expect(room.state.players.get(c.sessionId)!.cosmeticId, cosmeticId).toBe("cosmetic.paint-interceptor-standard");
        await c.leave();
      }
    });

    it("gives an anonymous join no paint at all — it owns nothing to wear", async () => {
      const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
      const c = await colyseus.connectTo(room, { shipId: "ship.interceptor", cosmeticId: "cosmetic.paint-interceptor-red" });
      await advance(room, 1);
      expect(room.state.players.get(c.sessionId)!.cosmeticId).toBe("");
      await c.leave();
    });

    it("dresses backfilled bots in a target-ship paint, identically for the same seed", async () => {
      const paints: string[] = [];
      for (let run = 0; run < 2; run++) {
        const room = await colyseus.createRoom<ArenaState>("arena", {
          gamemode: "gamemode.duel-1v1",
          minPlayers: 2,
          botBackfillMs: 0,
          seed: 42,
        });
        const c = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
        await new Promise((resolve) => setTimeout(resolve, 60));
        await advance(room, 2);
        const botKey = [...room.state.players.keys()].find((k) => k.startsWith("bot-"))!;
        paints.push(room.state.players.get(botKey)!.cosmeticId);
        await c.leave();
      }
      expect(paints[0]).toMatch(/^cosmetic\.paint-/);
      expect(paints[1]).toBe(paints[0]);
    });
  });

  it("backfills empty slots with bots and starts the match (5.1)", async () => {
    // botBackfillMs: 0 → backfill as soon as the (single) human is in and the
    // room is still short of `minPlayers`.
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      minPlayers: 2,
      botBackfillMs: 0,
      botProfile: "bot.aggressive",
    });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });

    // Wait for the backfill timer, then let the sim run.
    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 40);

    expect(room.state.matchPhase).toBe("live");
    const botKeys = [...room.state.players.keys()].filter((k) => k.startsWith("bot-"));
    expect(botKeys.length).toBe(1); // 1v1: one empty slot filled
    const bot = room.state.players.get(botKeys[0]!)!;
    expect(room.state.players.get(c1.sessionId)!.isBot).toBe(false);
    expect(bot.isBot).toBe(true);
    expect(bot.team).not.toBe(room.state.players.get(c1.sessionId)!.team);
    // Bots wear player-like handles rather than their profile id (2026-07-31):
    // "Aggressive" reads as furniture on a scoreboard. The exact name is a
    // seeded roll, so assert the SHAPE — a non-empty, whitespace-free handle
    // that is not simply the profile's name.
    expect(bot.displayName).not.toBe("Aggressive");
    expect(bot.displayName).toMatch(/^\S{3,24}$/);

    // The bot drives itself through the normal order pipeline: it moves and
    // brings modules online.
    await advance(room, 60);
    const movedOrArmed = bot.x !== 0 || bot.z !== 0 || bot.modules.some((m) => m.state > 0);
    expect(movedOrArmed).toBe(true);

    await c1.leave();
  });

  it("rejects missing and non-boolean bot fire flags with the human validation rule", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      minPlayers: 2,
      botBackfillMs: 0,
      botProfile: "bot.aggressive",
    });
    const client = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await advance(room, 2);
    const bot = [...room.state.players.entries()].find(([key]) => key.startsWith("bot-"))?.[1];
    expect(bot).toBeDefined();
    const internal = colyseus.getRoomById(room.roomId) as unknown as {
      validateOrder(entityId: number, order: unknown): string | null;
    };

    expect(
      internal.validateOrder(bot!.entityId, { kind: "flight", throttle: 0, turn: 0, boost: false }),
    ).toBe("malformed");
    expect(
      internal.validateOrder(bot!.entityId, {
        kind: "flight",
        throttle: 0,
        turn: 0,
        boost: false,
        fire: 1,
      }),
    ).toBe("malformed");
    expect(
      internal.validateOrder(bot!.entityId, {
        kind: "flight",
        throttle: 0,
        turn: 0,
        boost: false,
        fire: true,
      }),
    ).toBeNull();

    await client.leave();
  });

  it("bot-backfills a matchmade room when a reservation is never consumed", async () => {
    // Identical setup to the backfill test above, but created the way the
    // matchmaking queue creates rooms (matchmaking: true). A slow-connecting
    // opponent must find their chair empty, not occupied by a bot.
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      minPlayers: 2,
      botBackfillMs: 0,
      botProfile: "bot.aggressive",
      matchmaking: true,
    });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });

    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 40);

    const botKeys = [...room.state.players.keys()].filter((k) => k.startsWith("bot-"));
    expect(botKeys.length).toBe(1);
    expect(room.state.matchPhase).toBe("live");

    await c1.leave();
  });

  it("fills every empty seat on both 5v5 teams when the lobby timer fires", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.practice-bots-5v5",
      botBackfillMs: 0,
    });
    const human = await colyseus.connectTo(room);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 1);

    const players = [...room.state.players.values()];
    expect(players).toHaveLength(10);
    expect(players.filter((player) => player.isBot)).toHaveLength(9);
    expect(players.filter((player) => player.team === 0)).toHaveLength(5);
    expect(players.filter((player) => player.team === 1)).toHaveLength(5);
    expect(room.state.matchPhase).toBe("live");
    await human.leave();
  });

  it("marks a destroyed CTF player dead in the persistent roster, then alive on respawn", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.practice-ctf-5v5",
      botBackfillMs: 0,
    });
    const human = await colyseus.connectTo(room);
    const simEvents: Array<{ type: string; entityId?: number; pos?: { x: number; y: number; z: number } }> = [];
    human.onMessage("simEvent", (event) => simEvents.push(event));
    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 1);

    const player = room.state.players.get(human.sessionId)!;
    const internal = colyseus.getRoomById(room.roomId) as unknown as {
      sim: { releaseLaunchSequences(): void; world: { shipCores: Map<number, { hull: number }>; transforms: Map<number, { pos: { x: number; y: number; z: number } }> } };
    };
    // Skip the spawnLaunch hold: the boundary kill below teleports the ship
    // out of bounds, which the launch sequence's protection would ignore.
    internal.sim.releaseLaunchSequences();
    internal.sim.world.shipCores.get(player.entityId)!.hull = 0.01;
    internal.sim.world.transforms.get(player.entityId)!.pos.x = 30_000;
    await advance(room, 1);
    expect(player.alive).toBe(false);
    for (let attempt = 0; attempt < 20 && !simEvents.some((event) => event.type === "entityDestroyed"); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(simEvents.find((event) => event.type === "entityDestroyed" && event.entityId === player.entityId)?.pos)
      .toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number), z: expect.any(Number) }));

    // Budget in seconds of sim time (the CTF respawn delay is 5 s), not ticks.
    for (let tick = 0; tick < 6 * SIM_TICK_RATE && !player.alive; tick++) await advance(room, 1);
    expect(player.alive).toBe(true);
    await human.leave();
  });

  /**
   * CTF objectives, end to end: a real room ticks a real sim, the room's
   * replication writes the schema, and the CLIENT's own decoders read
   * `room.state` back out.
   *
   * This suite used to have effectively zero flag/decoy/score coverage — one
   * unrelated grep hit for the word "flags" — even though objectives are the
   * whole of the CTF mode. The value of running the client decoders here (rather
   * than reading schema fields directly, as every other test in this file does)
   * is that it is the only place the encode and decode halves of the objective
   * protocol meet across a genuine room lifecycle: `replicate.test.ts` proves
   * the same pairing against a bare simulation, and this proves the room
   * actually drives it.
   *
   * Positions are teleported rather than flown. A capture flown honestly across
   * a 510-unit arena is ~20 seconds of wall clock per leg and is at the mercy of
   * bot pathing; the objective RULES are the sim's business and are tested there.
   * What is under test here is that each state the flag passes through reaches a
   * client intact.
   */
  interface CtfInternals {
    sim: {
      applyOrder(entityId: number, order: unknown): void;
      releaseLaunchSequences(): void;
      world: {
        transforms: Map<number, { pos: { x: number; y: number; z: number } }>;
        shipCores: Map<number, { hull: number }>;
        modules: Map<number, { modules: Array<{ moduleId: string; cycleTimer: number }> }>;
      };
    };
  }

  /** Boot a live 5v5 CTF room with one human and a full bot backfill. */
  async function bootCtfRoom() {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.practice-ctf-5v5",
      botBackfillMs: 0,
    });
    const human = await colyseus.connectTo(room);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");
    const internal = colyseus.getRoomById(room.roomId) as unknown as CtfInternals;
    // lunar-rift is a `spawnLaunch` arena: every pad spawn opens with a pinned,
    // damage-protected hold + launch run. These tests TELEPORT ships around, so
    // the sequence's pose pinning would silently undo the setup — skip it.
    internal.sim.releaseLaunchSequences();
    const arena = configs.get<ArenaConfig>("arena", "arena.lunar-rift")!;
    return { room, human, internal, arena };
  }

  it("replicates the whole CTF flag lifecycle, and a capture, to the client's decoders", async () => {
    const { room, human, internal, arena } = await bootCtfRoom();
    const trails = new FlagTrailAccumulator();
    const readFlags = (): ReturnType<typeof decodeFlags> =>
      decodeFlags(room.state.flags, arena, trails, 100);

    // 1. HOME. One flag per authored base, each sitting on its own stand.
    expect(room.state.flags.size).toBe(2);
    const atHome = readFlags();
    expect(atHome).toHaveLength(2);
    for (const flag of atHome) {
      expect(flag.state).toBe("home");
      expect(flag.carrierId).toBeNull();
      expect(flag.baseRadius).toBeGreaterThan(0);
      // Base data never travels; the client joins it from the arena config.
      expect(flag.pos.z).toBeCloseTo(flag.home.z, 1);
    }

    const player = room.state.players.get(human.sessionId)!;
    const enemyTeam = player.team === 0 ? 1 : 0;
    const enemyFlagKey = [...room.state.flags.entries()].find(([, f]) => f.team === enemyTeam)![0];
    const enemyFlagId = Number(enemyFlagKey);

    // 2. TAKEN. Fly (teleport) the human through the enemy flag.
    const flagPos = internal.sim.world.transforms.get(enemyFlagId)!.pos;
    const shipTf = internal.sim.world.transforms.get(player.entityId)!;
    shipTf.pos = { ...flagPos };
    await advance(room, 1);
    const carried = readFlags().find((f) => f.id === enemyFlagId)!;
    expect(carried.state).toBe("carried");
    expect(carried.carrierId).toBe(player.entityId);
    expect(room.state.flags.get(enemyFlagKey)!.carrierEntityId).toBe(player.entityId);

    // 3. DROPPED. Killing the carrier leaves the flag where it died, counting
    //    down. `dropRemaining` is the field a rename would silently zero.
    internal.sim.world.shipCores.get(player.entityId)!.hull = 0;
    await advance(room, 2);
    const dropped = readFlags().find((f) => f.id === enemyFlagId)!;
    expect(dropped.state).toBe("dropped");
    expect(dropped.carrierId).toBeNull();
    expect(dropped.dropRemaining).toBeGreaterThan(0);
    // A flag off its stand leaves a wake the client accumulates locally.
    expect(dropped.trail.length).toBeGreaterThan(0);

    // 4. RETURNED. A defender of the flag's OWN team sends it straight home.
    const defender = [...room.state.players.values()].find((p) => p.isBot && p.team === enemyTeam)!;
    const loosePos = internal.sim.world.transforms.get(enemyFlagId)!.pos;
    internal.sim.world.transforms.get(defender.entityId)!.pos = { ...loosePos };
    await advance(room, 1);
    const returned = readFlags().find((f) => f.id === enemyFlagId)!;
    expect(returned.state).toBe("home");
    expect(returned.trail).toEqual([]);

    // 5. CAPTURED. A runner of the human's team carries the enemy flag into its
    //    own base while its own flag is home — the mode's actual win condition.
    const runner = [...room.state.players.values()].find((p) => p.isBot && p.team === player.team)!;
    const runnerTf = internal.sim.world.transforms.get(runner.entityId)!;
    runnerTf.pos = { ...internal.sim.world.transforms.get(enemyFlagId)!.pos };
    await advance(room, 1);
    expect(readFlags().find((f) => f.id === enemyFlagId)!.carrierId).toBe(runner.entityId);

    const ownBase = arena.flagBases!.find((base) => base.team === player.team)!;
    runnerTf.pos = { x: ownBase.position.x, y: ownBase.position.y ?? 0, z: ownBase.position.z };
    await advance(room, 1);

    const scores = decodeTeamScores(room.state.teamScores);
    expect(scores.find((s) => s.team === player.team)?.captures).toBe(1);
    expect(scores.find((s) => s.team === enemyTeam)?.captures ?? 0).toBe(0);
    // A captured flag goes straight back on its stand.
    expect(readFlags().find((f) => f.id === enemyFlagId)!.state).toBe("home");

    await human.leave();
  });

  it("replicates a jettisoned countermeasure decoy to the client's decoder", async () => {
    const { room, human, internal } = await bootCtfRoom();
    expect(decodeDecoys(room.state.decoys)).toEqual([]);

    const player = room.state.players.get(human.sessionId)!;
    const pod = internal.sim.world.modules.get(player.entityId)!.modules.find((m) =>
      m.moduleId.startsWith("module.countermeasure"),
    )!;
    expect(pod, "the stock fitting must carry a launchable pod").toBeDefined();
    pod.cycleTimer = 0;
    const shipPos = { ...internal.sim.world.transforms.get(player.entityId)!.pos };
    internal.sim.applyOrder(player.entityId, { kind: "jettisonCountermeasure" });
    await advance(room, 1);

    expect(room.state.decoys.size).toBe(1);
    const decoys = decodeDecoys(room.state.decoys);
    expect(decoys).toHaveLength(1);
    const decoy = decoys[0]!;
    expect(decoy.team).toBe(player.team);
    expect(decoy.radius).toBeGreaterThan(0);
    expect(decoy.lifeFraction).toBeGreaterThan(0);
    expect(decoy.lifeFraction).toBeLessThanOrEqual(1);
    // Dropped at rest where the hull was, within the wire's 0.1-unit precision.
    expect(Math.abs(decoy.pos.x - shipPos.x)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(decoy.pos.y - shipPos.y)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(decoy.pos.z - shipPos.z)).toBeLessThanOrEqual(0.05);

    await human.leave();
  });

  it("starts immediately when humans fill the room, without backfill", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      botBackfillMs: 500,
    });
    const first = await colyseus.connectTo(room);
    expect(room.state.matchPhase).toBe("waiting");
    const second = await colyseus.connectTo(room);
    expect(room.state.matchPhase).toBe("live");
    expect([...room.state.players.values()].some((player) => player.isBot)).toBe(false);
    await first.leave();
    await second.leave();
  });

  it("does not reset the lobby deadline when a human joins mid-wait", async () => {
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.practice-bots",
      botBackfillMs: 120,
    });
    const first = await colyseus.connectTo(room);
    const internal = colyseus.getRoomById(room.roomId) as unknown as { lobbyDeadlineMs: number };
    const deadline = internal.lobbyDeadlineMs;
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = await colyseus.connectTo(room);
    expect(internal.lobbyDeadlineMs).toBe(deadline);
    await new Promise((resolve) => setTimeout(resolve, 130));
    await advance(room, 1);
    expect(room.state.players.size).toBe(4);
    expect([...room.state.players.values()].filter((player) => player.isBot)).toHaveLength(2);
    await first.leave();
    await second.leave();
  });

  it("ignores public room-creation overrides for wait, profile, seed, and minimum humans", async () => {
    const client = await colyseus.sdk.joinOrCreate<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      botBackfillMs: 0,
      botProfile: "bot.aggressive",
      seed: 42,
      minPlayers: 1,
    });
    const room = colyseus.getRoomById(client.roomId) as unknown as {
      state: ArenaState;
      botBackfillMs: number;
      botProfileOverride?: string;
      seed: number;
      humanStartThreshold: number;
    };
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(room.state.matchPhase).toBe("waiting");
    expect([...room.state.players.values()].some((player) => player.isBot)).toBe(false);
    expect(room.botBackfillMs).toBe(10_000);
    expect(room.botProfileOverride).toBeUndefined();
    expect(room.seed).not.toBe(42);
    expect(room.humanStartThreshold).toBe(2);
    await client.leave();
  });

  it("holds a content-edited hot-rod bot to the same order budget as a human (review Finding 3)", async () => {
    // `driveBots` validated bot orders but never charged them to the rate
    // budget, on the grounds that the shipped profiles are slow. The schema
    // permits a 16 ms decision interval, though, and one decision can emit a
    // flight order plus a toggle per hardpoint — so a Behavior Editor tweak
    // alone could put a bot far above the cap a player is held to.
    const base = configs.get<BotprofileConfig>("botprofile", "bot.aggressive")!;
    const hotRod = {
      ...base,
      id: "bot.hotrod-test",
      name: "Hot Rod",
      decisionIntervalMs: 16, // one sim tick: the fastest the schema allows
      orderJitterMs: 0,
      // Re-send on the tiniest stick change, defeating the driver's own gate.
      flight: { ...base.flight, turnEpsilon: 0, throttleEpsilon: 0 },
    };
    expect(configs.replace(hotRod).ok).toBe(true);

    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: "gamemode.duel-1v1",
      minPlayers: 2,
      botBackfillMs: 0,
      botProfile: "bot.hotrod-test",
    });
    const c1 = await colyseus.connectTo(room, { shipId: "ship.interceptor" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    // Count what actually reaches the sim. The human client sends nothing, so
    // every applied order is the bot's.
    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: { applyOrder: (id: number, order: unknown) => void };
    };
    const appliedAt: number[] = [];
    const original = serverRoom.sim.applyOrder.bind(serverRoom.sim);
    serverRoom.sim.applyOrder = (id: number, order: unknown): void => {
      appliedAt.push(Date.now());
      original(id, order);
    };

    const startedAt = Date.now();
    await advance(room, 3 * SIM_TICK_RATE); // ~3 s of sim
    serverRoom.sim.applyOrder = original;
    const elapsedS = (Date.now() - startedAt) / 1000;

    // The bot was genuinely trying to flood: a 16 ms cadence with zero epsilons
    // wants a flight order on nearly every decision, ~62/s.
    expect(appliedAt.length).toBeGreaterThan(10);
    expect(elapsedS).toBeGreaterThan(1);

    // The budget is the human one — a fixed one-second window, so the honest
    // bound is the same one a human client gets: at most `cap` per window, with
    // a window's worth of slack for the partial windows at each end.
    const cap = configs.getAll<TuningConfig>("tuning")[0]?.maxOrdersPerSec ?? 20;
    expect(appliedAt.length).toBeLessThanOrEqual(Math.ceil(elapsedS) * cap + cap);
    // ...and far below what the profile asked for, which is the actual point.
    expect(appliedAt.length / elapsedS).toBeLessThan(1000 / 16);

    await c1.leave();
  });

  it("reflects a player's hull module in the replicated maxima (Finding 3)", async () => {
    usersRepo.create({ id: "u-upg", email: null, pass_hash: null, guest_token: "gt-upg" });
    seedNewUser(configs, "u-upg", "Upgraded");
    // Fit the heaviest alloy → resolved hullMax = base × 1.5. The base is read
    // from content so a hull retune doesn't break this.
    profilesRepo.setProgress("u-upg", 5, 0, 0);
    ownedModulesRepo.grant("u-upg", "module.alloy-martian-p4");
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const fit = ship.defaultFitting.map((id) => (id === "module.alloy-earth-p1" ? "module.alloy-martian-p4" : id));
    fittingsRepo.upsert({ id: loadoutFittingId("u-upg", ship.id), user_id: "u-upg", ship_id: ship.id, hardpointMap: Object.fromEntries(fit.map((id, i) => [String(i), id])) });
    const upgradedHull = ship.core.hull.base * 1.5;
    const token = signAccessToken("u-upg");

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room, { token, shipId: "ship.interceptor" });
    await advance(room, 1);

    const ps = room.state.players.get(c.sessionId)!;
    expect(ps.hullMax).toBeCloseTo(upgradedHull, 3);
    expect(ps.hull).toBeCloseTo(upgradedHull, 3); // spawns at full resolved hull
    // Energy is PER MODULE since 2026-08-07: the replicated maxima a client
    // needs are the module stores, not a ship-wide pair. A weapon carries no
    // tank at all, so its pair is the honest zero.
    const laser = ps.modules[0]!;
    expect(laser.energyCapacity).toBe(0);
    expect(laser.energy).toBe(0);

    await c.leave();
  });

  it("records a match_results row with room id, player and bot counts (6.8)", async () => {
    const db = getDb();
    const before = (db.prepare("SELECT COUNT(*) AS n FROM match_results").get() as { n: number }).n;

    // One human + one backfilled bot: player_count 1, bot_count 1.
    const room = await colyseus.createRoom<ArenaState>("arena", {
      gamemode: SUDDEN_DEATH,
      botBackfillMs: 0,
    });
    const c1 = await colyseus.connectTo(room);
    for (let i = 0; i < 40 && room.state.matchPhase !== "live"; i++) await advance(room, 1);
    expect(room.state.matchPhase).toBe("live");

    // Kill the bot outright so the match ends by elimination.
    const serverRoom = colyseus.getRoomById(room.roomId) as unknown as {
      sim: { world: { shipCores: Map<number, { hull: number }> } };
    };
    const playerEntity = room.state.players.get(c1.sessionId)!.entityId;
    for (const [key, ps] of room.state.players) {
      if (key === c1.sessionId) continue;
      serverRoom.sim.world.shipCores.get(ps.entityId)!.hull = 0;
    }

    for (let i = 0; i < 15 * SIM_TICK_RATE && room.state.matchPhase !== "ended"; i++) await advance(room, 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(room.state.matchPhase).toBe("ended");

    const rows = db
      .prepare("SELECT * FROM match_results ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .all() as Array<{ mode: string; room_id: string | null; player_count: number; bot_count: number; duration_s: number }>;
    expect((db.prepare("SELECT COUNT(*) AS n FROM match_results").get() as { n: number }).n).toBe(before + 1);
    const row = rows[0]!;
    expect(row.mode).toBe(SUDDEN_DEATH);
    expect(row.room_id).toBe(room.roomId);
    expect(row.player_count).toBe(1);
    expect(row.bot_count).toBe(1);
    expect(row.duration_s).toBeGreaterThan(0);
    expect(playerEntity).toBeGreaterThanOrEqual(0);

    await c1.leave();
  });

  it("registers itself in the metrics registry and unregisters on dispose (6.6)", async () => {
    const metrics = getMetrics();
    const roomsBefore = metrics.snapshot().roomCount;

    const room = await colyseus.createRoom<ArenaState>("arena", { gamemode: "gamemode.duel-1v1", minPlayers: 1 });
    const c = await colyseus.connectTo(room);
    await advance(room, 5);

    const during = metrics.snapshot();
    expect(during.roomCount).toBe(roomsBefore + 1);
    const entry = during.rooms.find((r) => r.roomId === room.roomId)!;
    expect(entry.gamemode).toBe("gamemode.duel-1v1");
    expect(entry.clients).toBe(1);
    // The fixed step was timed, and the patch broadcast was measured in bytes.
    expect(entry.tick.count).toBeGreaterThan(0);
    expect(entry.tick.maxMs).toBeGreaterThan(0);
    expect(during.patchBytes).toBeGreaterThan(0);
    expect(during.patches).toBeGreaterThan(0);

    await c.leave();
    await room.disconnect();
    await new Promise((r) => setTimeout(r, 200));

    const after = metrics.snapshot();
    expect(after.rooms.some((r) => r.roomId === room.roomId)).toBe(false);
    // Lifetime tick counters survive the room they came from (6.6 windowing).
    expect(after.tick.count).toBeGreaterThanOrEqual(during.tick.count);
  });
});
