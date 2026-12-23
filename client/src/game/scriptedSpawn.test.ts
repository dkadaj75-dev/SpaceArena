import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { applyDamageToShip, ConfigService, dist3, facingVec, setGlobalLogLevel, type ShipConfig, type SimEvent } from "@space-arena/shared";
import { GameSession, sanitizeFitting } from "./GameSession.js";

setGlobalLogLevel("error");

/**
 * `GameSession.spawnScripted` — the seam the tutorial's director uses to put a
 * hulk and then a drone in front of the player, one lesson at a time.
 *
 * Run against the SHIPPED pack rather than fixtures: the whole risk here is that
 * a real hull's sockets reject an authored fitting, or that a hull's resolved
 * stats make the target unkillable inside a lesson. Neither shows up against a
 * synthetic ship.
 */
function contentDir(): string {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(path.join(dir, "content", "manifest.json"))) return path.join(dir, "content");
    dir = path.dirname(dir);
  }
  throw new Error(`content/manifest.json not found above ${process.cwd()}`);
}

let configs: ConfigService;
beforeAll(async () => {
  const dir = contentDir();
  configs = new ConfigService((rel) => Promise.resolve(JSON.parse(readFileSync(path.join(dir, rel), "utf8"))));
  const result = await configs.load("manifest.json");
  expect(result.ok, JSON.stringify(result.errors)).toBe(true);
});

const DT = 1 / 30;

function tutorialSession(): GameSession {
  return new GameSession(configs, "arena.ring-nebula", "gamemode.tutorial", 1, {
    playerShipId: "ship.interceptor",
    playerFitting: ["module.laser-mk1", "module.shield-mk1"],
  });
}

/** Run the sim for `seconds`, returning everything it emitted. */
function run(session: GameSession, seconds: number): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < seconds / DT; i++) {
    session.tick(DT);
    events.push(...session.drainFrameEvents());
    session.clearFrameEvents();
  }
  return events;
}

describe("scripted spawn", () => {
  it("puts the actor on the player's nose at the authored distance", () => {
    const session = tutorialSession();
    const player = session.curSnapshot.ships.find((s) => s.id === session.playerId)!;
    const id = session.spawnScripted({ shipId: "ship.support", aheadDistance: 48 });
    expect(id).not.toBeNull();
    const actor = session.curSnapshot.ships.find((s) => s.id === id)!;
    expect(dist3(player.pos, actor.pos)).toBeCloseTo(48, 3);
    // …on the nose, not merely 48 units away in some direction.
    const nose = facingVec(player.heading, player.pitch, { x: 0, y: 0, z: 0 });
    expect(actor.pos.x - player.pos.x).toBeCloseTo(nose.x * 48, 3);
    expect(actor.pos.y - player.pos.y).toBeCloseTo(nose.y * 48, 3);
    expect(actor.pos.z - player.pos.z).toBeCloseTo(nose.z * 48, 3);
  });

  it("is visible in the snapshot immediately, without waiting a tick", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support" });
    expect(session.curSnapshot.ships.some((s) => s.id === id)).toBe(true);
  });

  it("starts on the authored hull without touching the hull the class resolves", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", hull: 10 });
    const actor = session.curSnapshot.ships.find((s) => s.id === id)!;
    expect(actor.hull).toBe(10);
    expect(actor.hullMax).toBeGreaterThan(10);
  });

  it("an actor with no profile is inert: no driver, no movement, no shots", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", hull: 40, team: 1 })!;
    expect(session.bots.has(id)).toBe(false);
    const before = session.curSnapshot.ships.find((s) => s.id === id)!.pos;
    const events = run(session, 6);
    const after = session.curSnapshot.ships.find((s) => s.id === id)!.pos;
    expect(dist3(before, after)).toBeCloseTo(0, 6);
    expect(events.some((e) => e.type === "projectileFired" && e.ownerId === id)).toBe(false);
  });

  it("an actor WITH a profile gets a driver and flies", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({
      shipId: "ship.interceptor",
      profile: "bot.tutorial",
      fitting: ["module.laser-mk1", null, "module.engine-earth-eng1"],
      team: 1,
      hull: 34,
    })!;
    expect(session.bots.has(id)).toBe(true);
    const before = { ...session.curSnapshot.ships.find((s) => s.id === id)!.pos };
    run(session, 8);
    const after = session.curSnapshot.ships.find((s) => s.id === id)!.pos;
    expect(dist3(before, after)).toBeGreaterThan(1);
  });

  it("names the actor for the reticle and the kill feed", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", displayName: "DERELICT" })!;
    expect(session.displayNameFor(id)).toBe("DERELICT");
  });

  it("refuses a hull this pack does not have, rather than throwing into a match", () => {
    const session = tutorialSession();
    expect(session.spawnScripted({ shipId: "ship.nope" })).toBeNull();
  });

  it("spawns inert even when the named profile is missing", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", profile: "bot.nope" })!;
    expect(id).not.toBeNull();
    expect(session.bots.has(id)).toBe(false);
  });

  it("the pre-wrecked hulk dies inside a lesson, not inside a duel", () => {
    // The tutorial's own numbers: a stock laser, a stationary target, and the
    // authored 22 hull. If a balance change makes this take longer than the
    // step it belongs to, this is where it shows up.
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", hull: 10, team: 1, aheadDistance: 30 })!;
    session.order({ kind: "flight", throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: true });
    const events = run(session, 12);
    const kill = events.find((e) => e.type === "entityDestroyed" && e.entityId === id);
    expect(kill, "the hulk must die under sustained fire inside 12 s — it is a step, not a duel").toBeDefined();
  });

  it("the tutorial match never ends itself — the director owns the ending", () => {
    const session = tutorialSession();
    const id = session.spawnScripted({ shipId: "ship.support", hull: 10, team: 1, aheadDistance: 30 })!;
    session.order({ kind: "flight", throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: true });
    run(session, 12);
    expect(session.curSnapshot.ships.some((s) => s.id === id)).toBe(false);
    // Elimination is off and the frag target is unreachable, so killing every
    // scripted target does NOT raise the results screen over the coach mark.
    expect(session.isEnded).toBe(false);
  });
});

/**
 * OFFLINE FITTING MIGRATION (owner 2026-08-22). The client's half of the same
 * problem the server solves with `pruneStaleFitting`: a loadout in this
 * browser's `localStorage`, saved against a pack whose module ids have since
 * been deleted.
 *
 * Run against the SHIPPED pack for the same reason the rest of this file is: the
 * whole risk is that a REAL hull's sockets reject a REAL stored id, and a
 * synthetic fixture cannot show that.
 */
describe("a stored fitting full of deleted module ids (2026-08-22)", () => {
  /** Exactly what a pre-rework localStorage loadout for the light hull held. */
  const PRE_REWORK = [
    "module.laser-mk1",
    "module.missile-mk1",
    "module.engine-civ", // the old engine line
    "module.generator-compact", // the old generators
    "module.transformer-stock", // family retired; the bay is `hull` now
    "module.countermeasure-flare", // …this one survived the rework
    "module.sensors-basic", // the old sensor line
  ];

  it("degrades the dead slots to empty rather than throwing at spawn", () => {
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const fitting = sanitizeFitting(configs, ship, PRE_REWORK);
    // `spawnShipFromConfig` treats an unknown module id as a programming error
    // and throws; an empty slot it simply skips. So the only safe rendering of a
    // deleted id is `null`, and the survivors must keep their INDEX — a
    // compacted array would put the countermeasure in the engine bay.
    expect(fitting).toEqual([
      "module.laser-mk1",
      "module.missile-mk1",
      null,
      null,
      null,
      "module.countermeasure-flare",
      null,
    ]);
  });

  it("still launches a playable session on it", () => {
    // The end-to-end claim: a returning player with a pre-rework loadout flies,
    // rather than meeting a crash or an empty hull. Their weapons survived, so
    // this is NOT the fall-back-to-stock path — it is the degraded fit itself.
    const session = new GameSession(configs, "arena.ring-nebula", "gamemode.tutorial", 1, {
      playerShipId: "ship.interceptor",
      playerFitting: PRE_REWORK,
    });
    const me = session.curSnapshot.ships.find((s) => s.id === session.playerId)!;
    expect(me).toBeDefined();
    expect(me.modules.map((m) => m.moduleId).sort()).toEqual([
      "module.countermeasure-flare",
      "module.laser-mk1",
      "module.missile-mk1",
    ]);
  });

  it("falls back to the hull's stock loadout when EVERY id is dead", () => {
    const session = new GameSession(configs, "arena.ring-nebula", "gamemode.tutorial", 1, {
      playerShipId: "ship.interceptor",
      playerFitting: ["module.transformer-mk3", "module.engine-racing"],
    });
    const ship = configs.get<ShipConfig>("ship", "ship.interceptor")!;
    const me = session.curSnapshot.ships.find((s) => s.id === session.playerId)!;
    expect(me.modules.map((m) => m.moduleId)).toEqual(ship.defaultFitting);
  });
});

describe("a mission's match", () => {
  const PLANT = { x: 0, y: 15, z: 0 };
  const PAD = "sp-blue-3";

  function missionSession(): GameSession {
    return new GameSession(configs, "arena.station-33", "gamemode.solo", 1, {
      playerShipId: "ship.interceptor",
      playerFitting: ["module.laser-mk1"],
      playerSpawnPoint: PAD,
    });
  }
  const find = (session: GameSession, id: number) => session.curSnapshot.ships.find((s) => s.id === id);
  const destroy = (session: GameSession, id: number) => applyDamageToShip(session.sim.world, id, null, 1e6, "kinetic");

  it("starts the player on the pad it named, once", () => {
    const session = missionSession();
    const pad = session.sim.world.arena.spawnPoints.find((sp) => sp.id === PAD)!.position;
    expect(find(session, session.playerId)!.pos).toMatchObject({ x: pad.x, z: pad.z });
    run(session, 12);
    expect(find(session, session.playerId)!.pos.z).not.toBeCloseTo(pad.z, 0);
    destroy(session, session.playerId);
    session.tick(DT);
    expect(find(session, session.playerId)).toBeUndefined();
    run(session, 6);
    expect(find(session, session.playerId)).toBeUndefined();
  });

  it("stands a target that nothing bumps into, and that attackers go for unprompted", () => {
    const session = missionSession();
    const plant = session.spawnStructure("Plant", PLANT, 18, 2400);
    expect(session.structures.has(plant)).toBe(true);
    expect(find(session, plant)).toMatchObject({ team: session.playerTeam, hull: 2400, hullMax: 2400, colliderRadius: 18 });
    session.spawnScripted({
      shipId: "ship.talon",
      profile: "bot.raider",
      fitting: ["module.laser-mk1", null, "module.engine-earth-eng1", "module.generator-earth-eng1"],
      at: { x: 34, y: 36, z: -26, heading: 2.5, pitch: -0.4 },
    });
    // One of theirs, inside it from the first tick: only a collision could hurt this one.
    const inside = session.spawnScripted({ shipId: "ship.talon", at: { x: 4, y: 20, z: 4, heading: 0, pitch: 0 } })!;
    const events = run(session, 25);
    expect(find(session, plant)!.pos).toMatchObject(PLANT);
    expect(find(session, plant)!.hull).toBeLessThan(2400);
    expect(events.some((e) => e.type === "damage" && e.targetId === inside && e.sourceId === null)).toBe(false);
  });

  it("brings back neither a raider nor the target once they are down", () => {
    const session = missionSession();
    const plant = session.spawnStructure("Plant", PLANT, 18, 2400);
    const raider = session.spawnScripted({ shipId: "ship.talon", at: { x: 30, y: 30, z: 0, heading: 0, pitch: 0 } })!;
    destroy(session, plant);
    destroy(session, raider);
    const down = run(session, 6).filter((e) => e.type === "entityDestroyed").map((e) => (e as { entityId: number }).entityId);
    expect(down.sort()).toEqual([plant, raider].sort());
    expect(session.curSnapshot.ships.map((s) => s.id)).toEqual([session.playerId]);
  });

  it("puts the big one's fire on what is defended, and lets it be scuttled without a killer", () => {
    const session = missionSession();
    const plant = session.spawnStructure("Plant", PLANT, 18, 2400);
    const boss = session.spawnScripted({ shipId: "ship.gunship", profile: "bot.gunship", fitting: configs.get<ShipConfig>("ship", "ship.gunship")!.defaultFitting, at: { x: 0, y: 64, z: -26, heading: Math.PI / 2, pitch: 0 } })!;
    const events = run(session, 25);
    const hits = events.filter((e) => e.type === "damage" && e.sourceId === boss) as { targetId: number }[];
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.filter((hit) => hit.targetId === plant).length).toBeGreaterThan(hits.length / 2);
    session.scuttle(boss);
    const down = run(session, 1).filter((e) => e.type === "entityDestroyed");
    expect(down).toMatchObject([{ entityId: boss, killerId: null }]);
  });

  it("retires the player's ship without a kill or a respawn", () => {
    const session = missionSession();
    session.retirePlayer();
    session.retirePlayer();
    expect(session.curSnapshot.ships).toEqual([]);
    expect(run(session, 5).some((e) => e.type === "entityDestroyed")).toBe(false);
    expect(session.curSnapshot.ships).toEqual([]);
  });
});
