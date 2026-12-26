import { describe, expect, it, vi } from "vitest";
import type {
  ConfigService,
  ModuleConfig,
  ShipSnapshot,
  SimEvent,
  Snapshot,
  TutorialConfig,
  TutorialStep,
} from "@space-arena/shared";
import type { GameSession, ScriptedSpawn } from "../GameSession.js";
import {
  Route,
  TutorialDirector,
  type TutorialHost,
  type TutorialOutcome,
  type TutorialStepView,
} from "./TutorialDirector.js";

const PLAYER = 1 as const;
const PLANT = 50;

function tutorial(steps: TutorialStep[]): TutorialConfig {
  return {
    id: "tutorial.test",
    type: "tutorial",
    version: 1,
    gamemode: "gamemode.tutorial",
    instructor: "ARENA COMMAND",
    completeToast: "Done.",
    pilot: { ship: "ship.interceptor", fitting: ["module.laser-mk1"] },
    steps,
  } as TutorialConfig;
}

function step(patch: Partial<TutorialStep> & Pick<TutorialStep, "id" | "condition">): TutorialStep {
  return { stage: "flight", title: patch.id.toUpperCase(), text: "…", ...patch } as TutorialStep;
}

/** A config service that knows one module, for the family lookup. */
function configs(): Pick<ConfigService, "get"> {
  return {
    get: ((_type: string, id: string) =>
      id === "module.shield-mk1" ? ({ family: "shield" } as ModuleConfig) : undefined) as ConfigService["get"],
  };
}

interface Recorder {
  host: TutorialHost;
  views: (TutorialStepView | null)[];
  stages: string[];
  outcomes: TutorialOutcome[];
}

function recorder(): Recorder {
  const views: (TutorialStepView | null)[] = [];
  const stages: string[] = [];
  const outcomes: TutorialOutcome[] = [];
  return {
    views,
    stages,
    outcomes,
    host: {
      navigate: (stage) => stages.push(stage),
      present: (view) => views.push(view),
      finish: (outcome) => outcomes.push(outcome),
    },
  };
}

function ship(patch: Partial<ShipSnapshot> = {}): ShipSnapshot {
  return {
    id: PLAYER,
    team: 0,
    pos: { x: 0, y: 0, z: 0 },
    colliderRadius: 1,
    heading: 0,
    pitch: 0,
    up: { x: 0, y: 1, z: 0 },
    hull: 100,
    hullMax: 100,
    targetId: null,
    throttle: 0,
    velocity: { x: 0, y: 0, z: 0 },
    sensorRange: 100,
    lockProgress: 0,
    locked: false,
    modules: [],
    ...patch,
  } as ShipSnapshot;
}

function snapshot(ships: ShipSnapshot[]): Snapshot {
  return { ships, projectiles: [], asteroids: [], flags: [], teamScores: [], elapsed: 0, phase: "live" } as unknown as Snapshot;
}

/** A session stub: the director only ever asks it for an id and a spawn. */
function session(spawn: (s: ScriptedSpawn) => number | null = () => 7): GameSession {
  return { playerId: PLAYER, spawnScripted: vi.fn(spawn), spawnStructure: vi.fn(() => PLANT), scuttle: vi.fn() } as unknown as GameSession;
}

describe("TutorialDirector — walking the steps", () => {
  it("presents the first step and navigates to its stage on begin()", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([step({ id: "throttle", condition: { kind: "throttle-above", value: 0.5 } })]),
      configs(),
      rec.host,
    );
    director.begin();
    expect(rec.stages).toEqual(["flight"]);
    expect(rec.views[0]).toMatchObject({ stepId: "throttle", index: 1, total: 1, confirmable: false });
  });

  it("advances when the snapshot satisfies the condition, and not before", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "throttle", condition: { kind: "throttle-above", value: 0.5 } }),
        step({ id: "steer", condition: { kind: "heading-changed", radians: 1 } }),
      ]),
      configs(),
      rec.host,
    );
    director.attachMatch(session());
    director.begin();

    const idle = snapshot([ship({ throttle: 0.2 })]);
    director.update(33, idle, idle);
    expect(director.currentStep?.id).toBe("throttle");

    const moving = snapshot([ship({ throttle: 0.8 })]);
    director.update(33, moving, idle);
    expect(director.currentStep?.id).toBe("steer");
    // A new step is a new accumulator: the throttle it just saw must not also
    // satisfy the next lesson.
    expect(rec.views.at(-1)).toMatchObject({ stepId: "steer", index: 2 });
  });

  it("accumulates attitude change across frames rather than reading one heading", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([step({ id: "steer", condition: { kind: "heading-changed", radians: 1 } })]),
      configs(),
      rec.host,
    );
    director.attachMatch(session());
    director.begin();
    let previous = snapshot([ship({ heading: 0 })]);
    for (const heading of [0.4, 0.8, 1.2]) {
      const next = snapshot([ship({ heading })]);
      director.update(33, next, previous);
      previous = next;
    }
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("holds the beat for holdMs after the condition fires", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "beat", condition: { kind: "dwell", seconds: 0.1 }, holdMs: 500 }),
        step({ id: "next", condition: { kind: "acknowledged" } }),
      ]),
      configs(),
      rec.host,
    );
    director.begin();
    const snap = snapshot([]);
    director.update(200, snap, snap); // condition satisfied, hold starts
    expect(director.currentStep?.id).toBe("beat");
    director.update(200, snap, snap);
    expect(director.currentStep?.id).toBe("beat");
    director.update(400, snap, snap);
    expect(director.currentStep?.id).toBe("next");
  });

  it("navigates only when the stage actually changes", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "a", condition: { kind: "acknowledged" } }),
        step({ id: "b", condition: { kind: "acknowledged" } }),
        step({ id: "c", stage: "hangar", condition: { kind: "acknowledged" } }),
      ]),
      configs(),
      rec.host,
    );
    const snap = snapshot([]);
    director.begin();
    director.acknowledge();
    director.update(16, snap, snap);
    director.acknowledge();
    director.update(16, snap, snap);
    expect(rec.stages).toEqual(["flight", "hangar"]);
  });

  it("finishes after the last step and reports completion once", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([step({ id: "only", condition: { kind: "acknowledged" } })]),
      configs(),
      rec.host,
    );
    const snap = snapshot([]);
    director.begin();
    director.acknowledge();
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["completed"]);
    expect(rec.views.at(-1)).toBeNull();
    // Nothing further moves: a finished run is inert.
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["completed"]);
  });
});

describe("TutorialDirector — spawning its targets", () => {
  const flow = () =>
    tutorial([
      step({
        id: "lock",
        condition: { kind: "lock-acquired" },
        spawn: { role: "dummy", ship: "ship.support", aheadDistance: 48, hull: 22, team: 1, callsign: "DERELICT" },
      }),
      step({ id: "kill", condition: { kind: "kill", target: "dummy" } }),
    ]);

  it("asks the session for the step's actor, translated into a scripted spawn", () => {
    const rec = recorder();
    const s = session();
    const director = new TutorialDirector(flow(), configs(), rec.host);
    director.attachMatch(s);
    director.begin();
    expect(s.spawnScripted).toHaveBeenCalledWith({
      shipId: "ship.support",
      team: 1,
      aheadDistance: 48,
      hull: 22,
      displayName: "DERELICT",
    });
  });

  it("counts a kill only for the entity it actually spawned", () => {
    const rec = recorder();
    const director = new TutorialDirector(flow(), configs(), rec.host);
    director.attachMatch(session(() => 7));
    director.begin();
    const snap = snapshot([ship()]);
    director.consumeEvents([{ type: "lockAcquired", entityId: PLAYER, targetId: 7 }]);
    director.update(16, snap, snap);
    expect(director.currentStep?.id).toBe("kill");

    // Some other rock dying is not the lesson.
    director.consumeEvents([{ type: "entityDestroyed", entityId: 99, killerId: PLAYER, isAsteroid: true }]);
    director.update(16, snap, snap);
    expect(director.currentStep?.id).toBe("kill");

    director.consumeEvents([{ type: "entityDestroyed", entityId: 7, killerId: PLAYER, isAsteroid: false }]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("does not spawn when there is no live match to spawn into", () => {
    const rec = recorder();
    const director = new TutorialDirector(flow(), configs(), rec.host);
    director.begin();
    expect(rec.views[0]).toMatchObject({ stepId: "lock" });
  });
});

describe("TutorialDirector — signals off the world", () => {
  function driver(condition: TutorialStep["condition"]): { director: TutorialDirector; rec: Recorder } {
    const rec = recorder();
    const director = new TutorialDirector(tutorial([step({ id: "s", condition })]), configs(), rec.host);
    director.attachMatch(session());
    director.begin();
    return { director, rec };
  }

  it("counts only the PLAYER's shots", () => {
    const { director, rec } = driver({ kind: "fired", shots: 2 });
    const snap = snapshot([ship()]);
    const shot = (ownerId: number): SimEvent => ({
      type: "projectileFired",
      ownerId,
      hardpointIndex: 0,
      moduleId: "module.laser-mk1",
      kind: "beam",
      targetId: null,
    });
    director.consumeEvents([shot(99), shot(99)]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual([]);
    director.consumeEvents([shot(PLAYER), shot(PLAYER)]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("reads a module family off the config when one comes up", () => {
    const { director, rec } = driver({ kind: "module-toggled", family: "shield" });
    const snap = snapshot([ship()]);
    const toggle = (moduleId: string, to: string): SimEvent =>
      ({ type: "moduleStateChanged", entityId: PLAYER, hardpointIndex: 1, moduleId, from: "retracted", to }) as SimEvent;
    // A module going DOWN is the other half of the lesson, not the instruction.
    director.consumeEvents([toggle("module.shield-mk1", "retracting")]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual([]);
    director.consumeEvents([toggle("module.shield-mk1", "deploying")]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("ticks with NO snapshots at all — the menu lessons have no sim to read", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "to-hangar", stage: "lobby", condition: { kind: "screen-visited", screen: "hangar" } }),
        step({ id: "fit", stage: "hangar", condition: { kind: "loadout-changed" } }),
      ]),
      configs(),
      rec.host,
    );
    director.begin();
    director.update(16);
    expect(director.currentStep?.id).toBe("to-hangar");
    director.noteScreen("hangar");
    director.update(16);
    expect(director.currentStep?.id).toBe("fit");
    director.noteLoadoutChanged();
    director.update(16);
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("takes screen visits, loadout changes and purchases from the host", () => {
    const visited = driver({ kind: "screen-visited", screen: "hangar" });
    const snap = snapshot([ship()]);
    visited.director.noteScreen("shop");
    visited.director.update(16, snap, snap);
    expect(visited.rec.outcomes).toEqual([]);
    visited.director.noteScreen("hangar");
    visited.director.update(16, snap, snap);
    expect(visited.rec.outcomes).toEqual(["completed"]);

    const fitted = driver({ kind: "loadout-changed" });
    fitted.director.noteLoadoutChanged();
    fitted.director.update(16, snap, snap);
    expect(fitted.rec.outcomes).toEqual(["completed"]);

    const bought = driver({ kind: "purchase-made" });
    bought.director.notePurchase();
    bought.director.update(16, snap, snap);
    expect(bought.rec.outcomes).toEqual(["completed"]);
  });
});

describe("TutorialDirector — getting out", () => {
  it("skips from any step, clears the mark and reports it", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "a", condition: { kind: "throttle-above", value: 1 } }),
        step({ id: "b", condition: { kind: "acknowledged" } }),
      ]),
      configs(),
      rec.host,
    );
    director.begin();
    director.skip();
    expect(rec.outcomes).toEqual(["skipped"]);
    expect(rec.views.at(-1)).toBeNull();
    expect(director.isFinished).toBe(true);
    // A skipped run stops observing anything.
    const snap = snapshot([ship({ throttle: 1 })]);
    director.update(16, snap, snap);
    expect(rec.outcomes).toEqual(["skipped"]);
  });

  it("jumps to the wrap-up when the student is destroyed mid-flight", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([
        step({ id: "kill-bot", condition: { kind: "kill", target: "bot" } }),
        step({ id: "victory", condition: { kind: "dwell", seconds: 3 } }),
        step({ id: "shop", stage: "shop", condition: { kind: "acknowledged" } }),
      ]),
      configs(),
      rec.host,
    );
    director.attachMatch(session());
    director.begin();
    director.consumeEvents([{ type: "entityDestroyed", entityId: PLAYER, killerId: 7, isAsteroid: false }]);
    expect(director.currentStep?.id).toBe("shop");
    expect(rec.stages).toEqual(["flight", "shop"]);
  });

  it("dispose() clears the mark without telling the host the run ended", () => {
    const rec = recorder();
    const director = new TutorialDirector(
      tutorial([step({ id: "a", condition: { kind: "acknowledged" } })]),
      configs(),
      rec.host,
    );
    director.begin();
    director.dispose();
    expect(rec.views.at(-1)).toBeNull();
    expect(rec.outcomes).toEqual([]);
  });
});

describe("TutorialDirector — missions", () => {
  const at = { x: 0, y: 10, z: 0 };
  const shot = { from: at, lookAt: at };
  const raider = { role: "raider", ship: "ship.talon", aheadDistance: 48, team: 1 } as const;
  const dead = (entityId: number): SimEvent => ({ type: "entityDestroyed", entityId, killerId: null, isAsteroid: false });

  function mission(steps: TutorialStep[]): TutorialConfig {
    return {
      ...tutorial(steps),
      anchors: ["one", "two"].map((id, i) => ({ id, name: `Anchor ${id}`, position: { x: 100 * i, y: 4, z: 0 }, hull: 300, form: "stake" as const })),
      rift: { position: { x: 0, y: 50, z: 0 }, radius: 10, gloom: 0.78 },
      defend: { name: "Plant", position: at, radius: 8, hull: 500, lostTitle: "Lost", lostText: "Gone." },
    };
  }

  /** A director whose match is on, spawning entities 7, 8, 9… */
  function fly(steps: TutorialStep[], respawn = true) {
    const rec = recorder();
    const staged: [string, boolean][] = [];
    let id = 7;
    const match = session(() => id++);
    const lookup = { get: () => ({ respawn: { enabled: respawn, delay: 2 } }) } as unknown as Pick<ConfigService, "get">;
    const host = { ...rec.host, stage: (s: TutorialStep, cut: boolean) => void staged.push([s.id, cut]) };
    const director = new TutorialDirector(mission(steps), lookup, host);
    const snap = snapshot([ship()]);
    return { rec, staged, match, director, tick: (ms = 16) => director.update(ms, snap, snap) };
  }

  it("holds a shot until there is a match to film, then announces it again", () => {
    const { director, match, staged, rec, tick } = fly([
      step({ id: "quiet", shot, condition: { kind: "dwell", seconds: 1 } }),
      step({ id: "go", condition: { kind: "acknowledged" } }),
    ]);
    director.begin();
    tick(5000);
    expect(director.currentStep?.id).toBe("quiet");
    expect(staged).toEqual([]);
    director.attachMatch(match);
    expect(staged).toEqual([["quiet", false]]);
    expect(rec.views.map((view) => view?.cinematic)).toEqual([true, true]);
    tick(1100);
    expect(director.currentStep?.id).toBe("go");
    expect(rec.views.at(-1)?.cinematic).toBe(false);
  });

  describe("an opening above the Moon", () => {
    const orbit = { side: "near-side", from: { lon: 0, lat: 0, km: 3000 }, lookAt: { lon: 0, lat: 0, km: 0 }, up: "north", fov: 30, exposure: 1 } as const;
    const steps = [
      step({ id: "moon", orbit, title: "", speaker: "", condition: { kind: "dwell", seconds: 5 } }),
      step({ id: "yard", shot, speaker: "Yard crew", condition: { kind: "dwell", seconds: 1 } }),
      step({ id: "go", condition: { kind: "acknowledged" } }),
    ];

    it("is a film like any other, and says who is speaking", () => {
      const { director, match, rec, tick } = fly(steps);
      director.begin();
      director.attachMatch(match);
      expect(rec.views.at(-1)).toMatchObject({ cinematic: true, instructor: "" });
      tick(5100);
      expect(rec.views.at(-1)).toMatchObject({ cinematic: true, instructor: "Yard crew" });
      tick(1100);
      expect(rec.views.at(-1)?.instructor).toBe(tutorial([]).instructor);
    });

    it("is not sat through again on another try", () => {
      const { director } = fly(steps);
      director.begin(true);
      expect(director.currentStep?.id).toBe("yard");
    });

    it("gives way to the rest when it cannot be shown", () => {
      const { director } = fly(steps);
      director.begin();
      director.dropOpening();
      expect(director.currentStep?.id).toBe("yard");
      director.dropOpening();
      expect(director.currentStep?.id).toBe("yard");
    });
  });

  it("puts what is defended in the match, and fails when it is lost", () => {
    const { director, match, rec } = fly([step({ id: "go", condition: { kind: "acknowledged" } })]);
    director.begin();
    director.attachMatch(match);
    expect(match.spawnStructure).toHaveBeenCalledWith("Plant", at, 8, 500);
    expect(director.defendId).toBe(PLANT);
    director.consumeEvents([dead(PLANT)]);
    expect(rec.outcomes).toEqual(["failed"]);
  });

  it("brings a wave out of the rift, spread apart, and clears it on the last kill", () => {
    const { director, match, rec, tick } = fly([
      step({ id: "wave", wave: [raider, raider, { ...raider, at }], condition: { kind: "wave-cleared" } }),
    ]);
    director.begin();
    director.attachMatch(match);
    const [a, b, placed] = vi.mocked(match.spawnScripted).mock.calls.map(([spawn]) => spawn.at!);
    expect(Math.hypot(a!.x - b!.x, a!.y - b!.y, a!.z - b!.z)).toBeGreaterThan(4);
    for (const exit of [a!, b!]) expect(Math.hypot(exit.x, exit.y - 50, exit.z)).toBeLessThan(10);
    expect(placed).toMatchObject(at);

    director.consumeEvents([dead(7), dead(8)]);
    tick();
    expect(rec.outcomes).toEqual([]);
    director.consumeEvents([dead(9)]);
    tick();
    expect(rec.outcomes).toEqual(["completed"]);
    expect(director.kills).toBe(3);
  });

  it("does not strand a lesson whose target is already gone", () => {
    const { director, match, tick } = fly([
      step({ id: "wave", wave: [raider], condition: { kind: "kill", target: "any" } }),
      step({ id: "lock", condition: { kind: "lock-acquired" } }),
      step({ id: "end", condition: { kind: "acknowledged" } }),
    ]);
    director.begin();
    director.attachMatch(match);
    director.consumeEvents([dead(7)]);
    tick();
    tick();
    expect(director.currentStep?.id).toBe("end");
  });

  it("cuts to the next step that is flown, telling the stage what was skipped", () => {
    const dwell = { kind: "dwell", seconds: 9 } as const;
    const { director, match, staged } = fly([
      step({ id: "one", shot, condition: dwell }),
      step({ id: "two", shot, rift: "open", condition: dwell }),
      step({ id: "go", condition: { kind: "acknowledged" } }),
    ]);
    director.begin();
    director.attachMatch(match);
    director.skipShot();
    expect(staged).toEqual([["one", false], ["two", true], ["go", false]]);
    director.skipShot(); // not a shot: nothing to cut
    expect(director.currentStep?.id).toBe("go");
  });

  it("completes when the closing shot is skipped", () => {
    const { director, match, rec } = fly([step({ id: "end", shot, condition: { kind: "dwell", seconds: 9 } })]);
    director.begin();
    director.attachMatch(match);
    director.skipShot();
    expect(rec.outcomes).toEqual(["completed"]);
  });

  it("loses the mission with the pilot, unless the mode puts them back", () => {
    const steps = [step({ id: "go", condition: { kind: "acknowledged" } })];
    const again = fly(steps);
    again.director.begin();
    again.director.attachMatch(again.match);
    again.director.consumeEvents([dead(PLAYER)]);
    expect(again.rec.outcomes).toEqual([]);

    const once = fly(steps, false);
    once.director.begin();
    once.director.attachMatch(once.match);
    once.director.consumeEvents([dead(PLAYER)]);
    expect(once.rec.outcomes).toEqual(["failed"]);
    expect([again.director.downed, once.director.downed]).toEqual([false, true]);
  });

  describe("anchors", () => {
    const FIRST = 70;
    const SECOND = 71;
    const take = (anchor: string) => step({ id: `take-${anchor}`, condition: { kind: "anchor-destroyed", anchor } });
    const start = (steps: TutorialStep[]) => {
      const game = fly(steps);
      // The plant first, then each anchor as its turn comes.
      vi.mocked(game.match.spawnStructure).mockReturnValueOnce(PLANT).mockReturnValueOnce(FIRST).mockReturnValueOnce(SECOND);
      game.director.begin();
      game.director.attachMatch(game.match);
      return game;
    };
    const built = (match: GameSession) => vi.mocked(match.spawnStructure).mock.calls.map(([name]) => name);

    it("can each be shot at only once the pilot is sent there", () => {
      const { director, match, tick } = start([take("one"), take("two"), step({ id: "end", condition: { kind: "acknowledged" } })]);
      expect(built(match)).toEqual(["Plant", "Anchor one"]);
      expect(match.spawnStructure).toHaveBeenLastCalledWith("Anchor one", { x: 0, y: 4 + 17, z: 0 }, 9, 300, 1);
      expect([...director.anchors]).toEqual([[FIRST, "one"]]);
      tick();
      expect(director.currentStep?.id).toBe("take-one");
      director.consumeEvents([dead(FIRST)]);
      expect([...director.anchors]).toEqual([]);
      tick();
      expect(director.currentStep?.id).toBe("take-two");
      expect(built(match)).toEqual(["Plant", "Anchor one", "Anchor two"]);
      director.consumeEvents([dead(SECOND)]);
      tick();
      expect(director.currentStep?.id).toBe("end");
      expect(director.kills).toBe(0);
    });

    it("lets the last anchor and its guard go down in either order", () => {
      const steps = [
        step({ id: "both", wave: [{ ...raider, role: "boss" }], condition: { kind: "anchor-destroyed", anchor: "one" } }),
        step({ id: "guard", condition: { kind: "kill", target: "boss" } }),
        step({ id: "end", condition: { kind: "acknowledged" } }),
      ];
      const { director, tick } = start(steps);
      director.consumeEvents([dead(7)]);
      tick();
      expect(director.currentStep?.id).toBe("both");
      director.consumeEvents([dead(FIRST)]);
      tick();
      tick();
      expect(director.currentStep?.id).toBe("end");
    });
  });

  it("ends the fight with the boss: what is left goes down after it, one at a time", () => {
    const { director, match, rec, tick } = fly([
      step({ id: "boss", wave: [{ ...raider, role: "boss" }, raider, raider], condition: { kind: "kill", target: "boss" }, holdMs: 3000 }),
    ]);
    director.begin();
    director.attachMatch(match);
    expect(director.bossId).toBe(7);
    director.consumeEvents([dead(8)]);
    tick();
    expect(rec.outcomes).toEqual([]);
    expect(match.scuttle).not.toHaveBeenCalled();
    director.consumeEvents([dead(7)]);
    for (let t = 0; t < 2000; t += 100) tick(100);
    expect(vi.mocked(match.scuttle).mock.calls).toEqual([[9]]);
    for (let t = 0; t < 2000; t += 100) tick(100);
    expect(rec.outcomes).toEqual(["completed"]);
  });
});

describe("TutorialDirector — over the ice", () => {
  const go: TutorialStep = step({ id: "go", condition: { kind: "acknowledged" } });
  const gaze = { above: 15, graceSec: 4, damage: 22, everySec: 1.6, warning: "Get down!" };
  const clock = { name: "Ice", unit: "m", from: 1000, perSec: 50, lostTitle: "City lost", lostText: "Gone." };

  /** A director with its match on, and the pilot wherever `at` says. */
  function over(steps: TutorialStep[], patch: Partial<TutorialConfig> = {}, spawn?: () => number) {
    const rec = recorder();
    const match = Object.assign(session(spawn), { strike: vi.fn(), placePlayer: vi.fn(), sim: { hasShip: () => true }, curSnapshot: snapshot([ship()]) }) as unknown as GameSession;
    const director = new TutorialDirector({ ...tutorial(steps), ...patch }, configs(), rec.host);
    director.begin();
    director.attachMatch(match);
    const fly = (sec: number, at: { x: number; y: number; z: number }, dt = 0.1) => {
      const snap = snapshot([ship({ pos: at })]);
      for (let t = 0; t < sec - 1e-6; t += dt) director.update(dt * 1000, snap, snap);
    };
    return { rec, match, director, fly };
  }

  it("moves on once the pilot has been where the step sends them", () => {
    const { director, fly } = over([step({ id: "there", condition: { kind: "reach", at: { x: 100, y: -20, z: 0 }, radius: 10 } }), go]);
    fly(1, { x: 100, y: 0, z: 0 });
    expect(director.currentStep?.id).toBe("there");
    fly(0.2, { x: 94, y: -16, z: 0 });
    expect(director.currentStep?.id).toBe("go");
  });

  it("strikes a pilot who stays in sight, again and again, and forgets one who gets under cover in time", () => {
    const { director, match, fly } = over([step({ id: "low", watched: true, condition: { kind: "acknowledged" } })], { gaze });
    fly(3, { x: 0, y: 20, z: 0 });
    expect(match.strike).not.toHaveBeenCalled();
    fly(3, { x: 0, y: 10, z: 0 });
    expect(director.stare).toBe(0);
    fly(6, { x: 0, y: 20, z: 0 });
    expect(vi.mocked(match.strike).mock.calls).toEqual([[PLAYER, 22], [PLAYER, 22]]);
    expect(director.strikes).toBe(2);
  });

  it("does not look for the pilot during a step that is not watched", () => {
    const { director, match, fly } = over([go], { gaze });
    fly(10, { x: 0, y: 60, z: 0 });
    expect(director.stare).toBe(0);
    expect(match.strike).not.toHaveBeenCalled();
  });

  it("runs its clock down more slowly with every anchor that falls, and fails when it is out", () => {
    const anchors = ["one", "two"].map((id) => ({ id, name: id, position: { x: 0, y: 0, z: 0 }, hull: 100, form: "eye" as const }));
    const first = step({ id: "one", condition: { kind: "anchors-destroyed", anchors: ["one", "two"], count: 1 } });
    const { director, rec, match, fly } = over([first, go], { clock, anchors });
    vi.mocked(match.spawnStructure).mock.results.forEach(({ value }) => expect(value).toBe(PLANT));
    fly(4, { x: 0, y: 0, z: 0 });
    expect(director.clockLeft).toBeCloseTo(0.8);
    director.consumeEvents([{ type: "entityDestroyed", entityId: PLANT, killerId: PLAYER, isAsteroid: false }]);
    fly(4, { x: 0, y: 0, z: 0 });
    expect(director.clockLeft).toBeCloseTo(0.7);
    fly(40, { x: 0, y: 0, z: 0 });
    expect(rec.outcomes).toEqual(["failed"]);
    expect(director.loss).toEqual({ title: "City lost", text: "Gone." });
  });

  describe("chased", () => {
    const route = [{ x: 0, y: 0, z: 0 }, { x: 300, y: 0, z: 0 }, { x: 300, y: 0, z: 300 }];
    const run = step({
      id: "run",
      chase: { route, speed: 20, headStart: 50, leash: 80, lostTitle: "Caught", lostText: "Too slow." },
      condition: { kind: "acknowledged" },
    });

    it("gives the pilot time to find the stick, then comes on at its own speed", () => {
      const { director, fly } = over([run]);
      fly(2, { x: 0, y: 0, z: 0 });
      expect(director.chase!.gap).toBeGreaterThan(38);
      fly(2, { x: 0, y: 0, z: 0 });
      const { gap } = director.chase!;
      fly(0.3, { x: 0, y: 0, z: 0 });
      expect(gap - director.chase!.gap).toBeCloseTo(6);
    });

    it("never falls far behind a fast one", () => {
      const { director, fly } = over([run]);
      for (let x = 0; x <= 300; x += 5) fly(0.1, { x, y: 0, z: 0 });
      const { gap } = director.chase!;
      fly(1, { x: 300, y: 0, z: 0 });
      expect(gap - director.chase!.gap).toBeCloseTo(50, 0);
    });

    it("is the end of a pilot it catches", () => {
      const { director, match, fly } = over([run]);
      fly(12, { x: 0, y: 0, z: 0 });
      expect(match.scuttle).toHaveBeenCalledWith(PLAYER);
      expect(director.loss).toEqual({ title: "Caught", text: "Too slow." });
    });

    it("follows the bends of its route", () => {
      const line = new Route(route);
      expect(line.length).toBe(600);
      expect(line.project({ x: 290, y: 8, z: 120 })).toBeCloseTo(420);
      expect(line.point(450)).toEqual({ x: 300, y: 0, z: 150 });
      expect(line.point(700)).toEqual(route[2]);
    });
  });

  it("does not order a wave shot down that the pilot has already shot down on the way", () => {
    let id = 7;
    const raider = { role: "raider", ship: "ship.raider", aheadDistance: 48, team: 1, at: { x: 0, y: 0, z: 0 } } as const;
    const steps = [
      step({ id: "way", wave: [raider], condition: { kind: "reach", at: { x: 100, y: 0, z: 0 }, radius: 10 } }),
      step({ id: "fight", condition: { kind: "wave-cleared" } }),
      go,
    ];
    const there = { x: 100, y: 0, z: 0 };
    const late = over(steps, {}, () => id++);
    late.fly(0.1, there);
    expect(late.director.currentStep?.id).toBe("fight");
    id = 7;
    const early = over(steps, {}, () => id++);
    early.director.consumeEvents([{ type: "entityDestroyed", entityId: 7, killerId: PLAYER, isAsteroid: false }]);
    early.fly(0.1, there);
    expect(early.director.currentStep?.id).toBe("go");
  });

  it("puts the pilot where the escape begins and clears the sky, even if that film is skipped", () => {
    const place = { at: { x: 5, y: -20, z: 5 }, heading: 1 };
    const at = { x: 0, y: 0, z: 0 };
    const { director, match } = over([
      step({ id: "film", shot: { from: at, lookAt: at, fov: 40 }, condition: { kind: "dwell", seconds: 5 } } as never),
      step({ id: "film-2", place, shot: { from: at, lookAt: at, fov: 40 }, condition: { kind: "dwell", seconds: 5 } } as never),
      go,
    ]);
    director.skipShot();
    expect(match.placePlayer).toHaveBeenCalledWith(place.at, 1);
    expect(director.currentStep?.id).toBe("go");
  });
});
