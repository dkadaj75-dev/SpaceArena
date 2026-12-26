import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HemisphericLight, MeshBuilder, NullEngine, Quaternion, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { ConfigService, setGlobalLogLevel, type ArenaConfig, type SimEvent, type TutorialConfig } from "@space-arena/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSession } from "../GameSession.js";
import type { ProjectedPoint } from "../hud/flightHudLayout.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import { Route } from "../tutorial/TutorialDirector.js";
import { MissionStage } from "./MissionStage.js";
import type { OrbitView } from "./OrbitView.js";

setGlobalLogLevel("error");

function contentDir(): string {
  let dir = process.cwd();
  while (!existsSync(path.join(dir, "content", "manifest.json"))) dir = path.dirname(dir);
  return path.join(dir, "content");
}

let engine: NullEngine;
let scene: Scene;
let sun: HemisphericLight;
let missionId = "tutorial.solo";
let mission: TutorialConfig;
let session: GameSession;
let plant: number;
let stage: MissionStage;
let shots: (Vector3 | null)[];
let lens: number | undefined;
/** The pilot's ship on screen. */
let ship: TransformNode;
const glideBack = vi.fn();
const audio = { play: vi.fn(), playLoop: vi.fn(), stopLoop: vi.fn(), preload: vi.fn() };
const screen = { onSkip: vi.fn(), onAgain: vi.fn(), onMenu: vi.fn() };
const globe = { show: vi.fn(), hide: vi.fn(), dispose: vi.fn() };
const onOpening = vi.fn();
/** Everything is in the middle of the picture, and in front of the camera. */
const project = vi.fn((_x: number, _y: number, _z: number, out: ProjectedPoint) => (Object.assign(out, { x: 200, y: 150, behind: false }), true));

beforeEach(async () => {
  vi.clearAllMocks();
  engine = new NullEngine();
  scene = new Scene(engine);
  sun = new HemisphericLight("sun", Vector3.Up(), scene);
  const dir = contentDir();
  const configs = new ConfigService((rel) => Promise.resolve(JSON.parse(readFileSync(path.join(dir, rel), "utf8"))));
  await configs.load("manifest.json");
  mission = configs.get<TutorialConfig>("tutorial", missionId)!;
  session = new GameSession(configs, mission.arena, mission.gamemode, 1, {
    playerShipId: mission.pilot.ship,
    playerFitting: mission.pilot.fitting,
  });
  if (mission.defend) {
    const { name, position, radius, hull } = mission.defend;
    plant = session.spawnStructure(name, position, radius, hull);
  }
  shots = [];
  const camera = {
    camera: { globalPosition: new Vector3(0, 8, -300) },
    setCinematicShot: (eye: Vector3 | null, _target?: Vector3, fov?: number) => {
      shots.push(eye?.clone() ?? null);
      lens = fov;
    },
    glideBack,
  } as unknown as TacticalCamera;
  ship = new TransformNode("pilot", scene);
  ship.rotationQuaternion = Quaternion.Identity();
  const model = MeshBuilder.CreateBox("pilot.hull", {}, scene);
  stage = new MissionStage(mission, {
    scene,
    configs,
    camera,
    audio,
    arena: configs.get<ArenaConfig>("arena", mission.arena!)!,
    particles: { enabled: false, budgetMultiplier: 0 } as never,
    view: { drawn: () => ({ node: ship, hull: model }), staged: null },
    screen,
    globe: globe as unknown as OrbitView,
    project,
    onOpening,
  });
});
afterEach(() => {
  stage.dispose();
  engine.dispose();
});

/** Which anchors can be shot at, by their targets. */
const anchors = new Map<number, string>();
const targets = () => ({ defendId: plant, bossId: null as number | null, anchors });
const stepOf = (id: string) => mission.steps.find((step) => step.id === id)!;
const run = (seconds: number, boss: number | null = null) => {
  for (let t = 0; t < seconds; t += 0.1) stage.update(100, session, { ...targets(), bossId: boss });
};
/** The frame loop: the sim as fast as the film lets it, the ship where it then is, and the film. */
const fly = (seconds: number, until: () => boolean = () => false) => {
  for (let t = 0; t < seconds && !until(); t += 1 / 30) {
    if (stage.pace > 0) session.tick(1 / 30);
    const { x, y, z } = pilot().pos;
    ship.position.set(x, y, z);
    stage.update(1000 / 30, session, targets());
  }
};
const pilot = () => session.curSnapshot.ships.find(({ id }) => id === session.playerId)!;
const arriving = () => scene.meshes.filter((mesh) => mesh.name.startsWith("mission.arrival"));
const destroyed = (entityId: number): SimEvent => ({ type: "entityDestroyed", entityId, killerId: null, isAsteroid: false });
const veil = () => Number(document.querySelector<HTMLElement>(".sa-mission-veil")!.style.opacity);

describe("MissionStage", () => {
  it("holds the sim and the camera while the opening plays, and hands both over at launch", () => {
    expect(veil()).toBe(1);
    stage.enter(stepOf("night-shift"), false);
    expect([stage.filming, stage.pace]).toEqual([true, 0]);
    run(3);
    expect(veil()).toBe(0);
    expect(shots.at(-1)).not.toBeNull();
    stage.enter(stepOf("intercept"), false);
    expect([stage.filming, stage.pace]).toEqual([false, 1]);
    expect(shots.at(-1)).toBeNull();
  });

  it("plays the film above the Moon with its own music, through black between shots, and gives the arena back", () => {
    const worlds = stepOf("three-worlds");
    stage.enter(stepOf("earthrise"), false);
    expect(onOpening.mock.calls).toEqual([[true]]);
    run(4);
    expect(globe.show).toHaveBeenLastCalledWith(stepOf("earthrise").orbit, expect.closeTo(4, 0), 9.5, expect.any(Number));
    expect(veil()).toBe(0);
    run(5.4);
    expect(veil()).toBeGreaterThan(0.9);
    stage.enter(worlds, false);
    expect(document.querySelectorAll(".sa-mission-fact")).toHaveLength(3);
    run(worlds.more![0]!.atSec + 0.2);
    expect(document.querySelector(".sa-mission-line")!.textContent).toBe(worlds.more![0]!.text);
    expect(stage.pace).toBe(0);
    expect(shots).toEqual([]);
    stage.enter(stepOf("night-shift"), false);
    expect(globe.hide).toHaveBeenCalled();
    expect(onOpening.mock.calls).toEqual([[true], [false]]);
    run(0.1);
    expect(veil()).toBeGreaterThan(0.9);
  });

  it("stops the fight to film the big one coming, and gives the pilot the same ship back", () => {
    stage.enter(stepOf("intercept"), false);
    run(0.2);
    stage.enter(stepOf("the-big-one"), false);
    expect([stage.filming, stage.pace]).toEqual([true, 0]);
    run(4);
    expect(arriving().every((mesh) => mesh.isEnabled())).toBe(true);
    stage.enter(stepOf("the-gunship"), false);
    expect([stage.filming, stage.pace]).toEqual([false, 1]);
    run(0.1);
    expect(veil()).toBeGreaterThan(0.5);
    run(1);
    expect(veil()).toBeLessThan(0.1);
    expect(session.sim.hasShip(session.playerId)).toBe(true);
  });

  it.each(["face-to-face", "the-eye"])("flies alongside for the close-up %s, on a long lens", (id) => {
    stage.enter(stepOf("the-rift"), true);
    stage.enter(stepOf(id), false);
    const { shot, condition } = stepOf(id);
    const { from, to, fovTo } = shot!;
    const near = Math.min(...[from, to!].map(({ x, y = 0, z }) => Math.hypot(x, y, z)));
    const far = Math.max(...[from, to!].map(({ x, y = 0, z }) => Math.hypot(x, y, z)));
    const places: Vector3[] = [];
    for (let k = 0; k < 4; k++) {
      run(1);
      const ship = arriving()[0]!;
      expect(ship.isEnabled()).toBe(true);
      const gap = Vector3.Distance(ship.position, shots.at(-1)!);
      expect(gap).toBeGreaterThan(near * 0.6);
      expect(gap).toBeLessThan(far + 0.5);
      places.push(ship.position.clone());
    }
    expect(Vector3.Distance(places[0]!, places[3]!)).toBeGreaterThan(3);
    if (condition.kind === "dwell") run(condition.seconds - places.length);
    expect(lens! * 180 / Math.PI).toBeCloseTo(fovTo!, 0);
  });

  it("films the ship standing, lifting off as the match counts down, and leaving", () => {
    const pad = { ...pilot().pos };
    stage.enter(stepOf("scramble"), false);
    fly(5);
    const standing = ship.position.y;
    expect(standing).toBeLessThan(pad.y - 1.5);
    stage.enter(stepOf("wheels-up"), false);
    fly(4);
    expect(ship.position.y).toBeGreaterThan(standing + 0.5);
    expect(session.curSnapshot.phase).toBe("countdown");
    stage.enter(stepOf("lift-off"), false);
    fly(0.5);
    expect(stage.pace).toBe(0);
    fly(3.4);
    expect(stage.pace).toBe(1);
    expect(session.curSnapshot.countdownRemaining).toBeLessThan(0.3);
    stage.enter(stepOf("launch"), false);
    const held = shots.at(-1)!;
    expect(document.querySelector<HTMLElement>(".sa-mission")!.dataset["shot"]).toBe("last");
    fly(1, () => session.curSnapshot.phase === "live");
    expect(ship.position.y).toBeCloseTo(pad.y, 1);
    expect(audio.play).toHaveBeenCalledWith("launch_thrust");
    expect(Vector3.Distance(shots.at(-1)!, held)).toBeLessThan(0.3);
    expect(veil()).toBe(0);

    fly(1);
    expect(glideBack).toHaveBeenCalledTimes(1);
    expect([stage.filming, stage.pace]).toEqual([true, 1]);
    fly(2, () => !pilot().launchLocked);
    expect(pilot().pos.z).toBeGreaterThan(pad.z + 10);
    stage.enter(stepOf("intercept"), false);
    expect(stage.filming).toBe(false);
    fly(0.1);
    expect(veil()).toBe(0);
    expect(shots.every((eye) => eye !== null)).toBe(true);
  });

  it("fits the lift-off into the countdown for whoever skipped the film", () => {
    const pad = { ...pilot().pos };
    stage.enter(stepOf("face-to-face"), false);
    run(1);
    for (const id of ["scramble", "wheels-up", "lift-off"]) stage.enter(stepOf(id), true);
    stage.enter(stepOf("launch"), false);
    expect([stage.filming, stage.pace]).toEqual([true, 1]);
    fly(0.2);
    expect(ship.position.y).toBeLessThan(pad.y - 0.5);
    fly(4, () => session.curSnapshot.phase === "live");
    expect(ship.position.y).toBeCloseTo(pad.y, 1);
    fly(3, () => !pilot().launchLocked);
    stage.enter(stepOf("intercept"), false);
    expect(stage.filming).toBe(false);
  });

  it("shows what is left of the big one, and slows down for its end", () => {
    stage.enter(stepOf("intercept"), false);
    const boss = session.spawnScripted({ shipId: "ship.gunship", displayName: "UNKNOWN 33", at: { x: 0, y: 60, z: 0, heading: 0, pitch: 0 } })!;
    run(0.1, boss);
    const bar = document.querySelector<HTMLElement>(".sa-mission-gauge.boss")!;
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toBe("UNKNOWN 33");
    stage.consumeEvents([destroyed(boss)], plant);
    expect(stage.pace).toBeLessThan(0.5);
    run(3);
    expect(stage.pace).toBe(1);
    expect(bar.hidden).toBe(true);
  });

  it("puts the sun out as the rift opens, and gives it back when it is gone", () => {
    const full = sun.intensity;
    stage.enter(stepOf("the-rift"), false);
    run(8);
    expect(sun.intensity).toBeLessThan(full * 0.3);
    expect(audio.playLoop).toHaveBeenCalled();
    stage.enter(stepOf("intercept"), false);
    stage.enter(stepOf("collapse"), false);
    run(8);
    expect(sun.intensity).toBeCloseTo(full, 2);
    expect(audio.stopLoop).toHaveBeenCalled();
  });

  it("sets up a rift whose opening was skipped", () => {
    stage.enter(stepOf("rising-dust"), true);
    stage.enter(stepOf("the-rift"), true);
    expect(audio.play).not.toHaveBeenCalled();
    stage.enter(stepOf("intercept"), false);
    run(0.2);
    expect(sun.intensity).toBeLessThan(0.3);
  });

  it("draws the arrivals only for their shot", () => {
    stage.enter(stepOf("the-rift"), true);
    stage.enter(stepOf("arrivals"), false);
    expect(arriving()).toHaveLength(2);
    expect(arriving().some((mesh) => mesh.isEnabled())).toBe(false);
    run(2.5);
    expect(arriving().every((mesh) => mesh.isEnabled())).toBe(true);
    stage.enter(stepOf("scramble"), false);
    expect(arriving()).toHaveLength(0);
  });

  it("lets the world run under the closing shots, without the pilot's ship in it", () => {
    stage.enter(stepOf("intercept"), false);
    run(0.2);
    expect(session.sim.hasShip(session.playerId)).toBe(true);
    stage.enter(stepOf("collapse"), false);
    expect([stage.filming, stage.pace]).toEqual([true, 1]);
    run(0.2);
    expect(session.sim.hasShip(session.playerId)).toBe(false);
  });

  it("goes dark on a loss, films what is left, and says so", () => {
    stage.enter(stepOf("intercept"), false);
    stage.consumeEvents([destroyed(plant)], plant);
    session.sim.removeShip(plant);
    session.tick(1 / 30);
    stage.conclude("failed", { kills: 1, seconds: 40 });
    for (let t = 0; t < 4; t += 0.1) stage.update(100, session, null);
    expect(stage.filming).toBe(true);
    expect(veil()).toBeGreaterThan(0.3);
    expect(document.querySelector("[data-mission-result]")!.textContent).toContain(mission.defend!.lostText);
  });

  it("stays with the wreck when it is the pilot who is lost", () => {
    stage.enter(stepOf("intercept"), false);
    run(0.2);
    session.sim.removeShip(session.playerId);
    session.tick(1 / 30);
    stage.conclude("failed", { kills: 1, seconds: 40 }, { x: 30, y: 12, z: -180 });
    run(2);
    const eye = shots.at(-1)!; // backing away from where the camera last saw the ship whole
    expect(Math.hypot(eye.x - 30, eye.z + 180)).toBeLessThan(12);
    expect(eye.y).toBeGreaterThan(12);
    expect(veil()).toBeLessThan(0.1);
    const card = document.querySelector("[data-mission-result]")!;
    expect(card.textContent).toContain("Shot down");
    expect(card.textContent).toContain(mission.pilot.lostText);
  });

  it("puts the scene back as it found it", () => {
    const full = sun.intensity;
    stage.enter(stepOf("the-rift"), false);
    run(6);
    stage.dispose();
    expect(sun.intensity).toBe(full);
    expect(scene.lights).toEqual([sun]);
    expect(shots.at(-1)).toBeNull();
    expect(scene.meshes.filter((mesh) => mesh.name.startsWith("mission") || mesh.name.startsWith("wormhole"))).toEqual([]);
  });
});

describe("MissionStage on Mars", () => {
  beforeAll(() => void (missionId = "tutorial.solo-mars"));
  afterAll(() => void (missionId = "tutorial.solo"));
  beforeEach(() => anchors.clear());

  const bar = () => document.querySelector<HTMLElement>(".sa-mission-gauge.boss")!;
  const goal = () => document.querySelector<HTMLElement>(".sa-mission-goal")!;
  const marked = () => project.mock.lastCall!.slice(0, 3);
  /** Gives the director's part: the anchor is a target now. */
  const wake = (id: string) => {
    const { name, position, hull } = mission.anchors!.find((anchor) => anchor.id === id)!;
    const entity = session.spawnStructure(name, position, 9, hull, 1);
    anchors.set(entity, id);
    return entity;
  };

  it("has the rift open from the start, in daylight", () => {
    const full = sun.intensity;
    stage.enter(stepOf("morning"), false);
    run(1);
    expect(sun.intensity).toBeCloseTo(full * (1 - mission.rift!.gloom), 1);
    expect(audio.play).not.toHaveBeenCalled();
    expect(scene.meshes.some((mesh) => mesh.name.startsWith("wormhole") && mesh.isEnabled())).toBe(true);
  });

  it("flies the pilot's ship in, close behind it on film, and lets go of it once it has arrived", () => {
    const { deps } = stage as unknown as { deps: { view: { staged: { behind?: number } | null } } };
    const behind = () => deps.view.staged?.behind ?? null;
    stage.enter(stepOf("the-pilot"), false);
    const seen: number[] = [];
    for (let k = 0; k < 5; k++) {
      run(1);
      seen.push(behind()!);
    }
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
    expect(seen[0]).toBeLessThan(250);
    stage.enter(stepOf("the-order"), false);
    fly(4.9); // the match counts down under the end of it
    expect(behind()!).toBeLessThan(30);
    stage.enter(stepOf("over-to-you"), false);
    fly(9);
    // The camera leaves its place beside the ship at the ship's own pace.
    expect(glideBack.mock.calls).toEqual([[expect.any(Number), { x: expect.any(Number), y: 0, z: expect.any(Number) }]]);
    expect(Math.hypot(glideBack.mock.calls[0]![1].x, glideBack.mock.calls[0]![1].z)).toBeGreaterThan(5);
    stage.enter(stepOf("first-anchor"), false);
    fly(0.1);
    expect(behind()).toBeNull();
    expect(stage.filming).toBe(false);
  });

  it("points at the anchor the pilot is sent to, shows what is left of it, and brings it down with its target", () => {
    const entity = wake("west");
    stage.enter(stepOf("first-anchor"), false);
    run(0.2);
    expect([bar().hidden, bar().textContent, goal().hidden]).toEqual([false, "First anchor", false]);
    const { x, z } = mission.anchors![0]!.position;
    expect(marked()).toEqual([x, expect.any(Number), z]);
    session.sim.removeShip(entity);
    anchors.delete(entity);
    session.tick(1 / 30);
    run(0.2);
    expect(audio.play).toHaveBeenCalledWith("sounds/sfx/anchor_fall.mp3");
    expect([bar().hidden, goal().hidden]).toEqual([true, true]);
  });

  it("points at the plant while that is what needs the pilot, and at nothing during a film", () => {
    stage.enter(stepOf("town-attack"), false);
    run(0.2);
    expect(goal().hidden).toBe(false);
    const { x, z } = mission.defend!.position;
    expect(marked()).toEqual([x, expect.any(Number), z]);
    stage.enter(stepOf("wider"), false);
    run(0.2);
    expect(goal().hidden).toBe(true);
  });

  it("fills the bar of a warship that came with less than a whole hull", () => {
    stage.enter(stepOf("the-warship"), false);
    const boss = session.spawnScripted({ shipId: "ship.gunship", displayName: "UNKNOWN WARSHIP", hull: 480, at: { x: 0, y: 60, z: 0, heading: 0, pitch: 0 } })!;
    session.tick(1 / 30);
    run(0.2, boss);
    expect(bar().querySelector<HTMLElement>(".sa-mission-gauge-fill")!.style.transform).toBe("scaleX(1.000)");
  });

  it("goes on to the next mission from the end card only if there is one, and only after a win", () => {
    const buttons = () => [...document.querySelectorAll("[data-mission-result] button")].map((each) => each.textContent);
    stage.conclude("completed", { kills: 1, seconds: 40 });
    expect(buttons()).toEqual(["Fly it again", "Main menu"]);
    expect(document.querySelector("[data-mission-result]")!.textContent).toContain("Air plant");
  });
});

describe("MissionStage on Europa", () => {
  beforeAll(() => void (missionId = "tutorial.solo-europa"));
  afterAll(() => void (missionId = "tutorial.solo"));
  beforeEach(() => anchors.clear());

  const NOBODY = { defendId: null, bossId: null, anchors };
  const on = (seconds: number, more: Partial<Parameters<MissionStage["update"]>[2]> = {}) => {
    for (let t = 0; t < seconds; t += 0.1) stage.update(100, session, { ...NOBODY, ...more });
  };
  const played = (sound: string) => audio.play.mock.calls.filter(([id]) => String(id).includes(sound)).length;
  const named = (name: string) => scene.meshes.filter((mesh) => mesh.name === name && mesh.isEnabled());
  const gauge = () => document.querySelector<HTMLElement>(".sa-mission-gauge:not(.boss)")!;
  const warning = () => document.querySelector<HTMLElement>(".sa-mission-warning")!;
  const chase = (gap: number, front = 100) => ({ route: new Route(stepOf("get-out").chase!.route), front, gap });

  it("shows how much ice is left over the city, in metres", () => {
    stage.enter(stepOf("into-the-crack"), false);
    on(0.3, { clockLeft: 0.7314 });
    expect(gauge().textContent).toContain("Ice over the city");
    expect(gauge().textContent).toContain("732 m");
  });

  it("tells a pilot who is seen to get down, and shows and sounds the strike", () => {
    stage.enter(stepOf("into-the-crack"), false);
    on(0.3, { stare: 0 });
    expect(warning().textContent).toBe("");
    on(0.3, { stare: 0.5 });
    expect(warning().textContent).toBe(mission.gaze!.warning);
    on(0.3, { stare: 1, strikes: 1 });
    expect(played("ring_strike")).toBe(1);
  });

  it("breaks the ice behind a pilot who is chased, and says how close it is", () => {
    stage.enter(stepOf("get-out"), false);
    on(0.2, { chase: chase(40) });
    expect(warning().textContent).toMatch(/^Breaking ice: \d+ m behind you$/);
    expect(audio.playLoop).toHaveBeenCalled();
    const before = played("ice_crack");
    on(0.2, { chase: chase(40, 170) });
    expect(played("ice_crack")).toBeGreaterThan(before);
  });

  it("brings the ring down into the pit, and lets the ice come to rest only once the pilot is out", () => {
    expect(named("rift.ring")).toHaveLength(3);
    stage.enter(stepOf("it-falls"), false);
    on(3);
    const falling = played("ice_crack");
    expect(falling).toBeLessThan(2);
    on(3);
    expect(played("ice_crack")).toBeGreaterThan(falling + 3);
    stage.enter(stepOf("get-out"), false);
    on(1, { chase: chase(40) });
    expect(named("rift.ring")).toEqual([]);
    stage.enter(stepOf("it-holds"), false);
    on(6);
    const last = played("ice_crack");
    stage.enter(stepOf("still-there"), false);
    on(3);
    expect(played("ice_crack")).toBe(last);
  });

  it("has the ring gone for whoever skipped the film of its fall", () => {
    stage.enter(stepOf("it-falls"), true);
    stage.enter(stepOf("get-out"), false);
    on(0.2, { chase: chase(40) });
    expect(named("rift.ring")).toEqual([]);
  });

  it("lights the ice from below only while something passes under it", () => {
    const arena = JSON.parse(readFileSync(path.join(contentDir(), "arenas/conamara.json"), "utf8")) as ArenaConfig;
    const index = arena.propPlacements!.findIndex(({ propId }) => propId === "prop.conamara-ground-0");
    MeshBuilder.CreateGround("ground", {}, scene).metadata = { editorKind: "prop", editorIndex: index };
    stage.enter(stepOf("something-below"), false);
    on(1);
    expect(named("ice.deep")).toEqual([]);
    on(5);
    expect(named("ice.deep")).toHaveLength(1);
    stage.enter(stepOf("the-answer"), false);
    on(0.2);
    expect(scene.meshes.some((mesh) => mesh.name === "ice.deep")).toBe(false);
  });

  it("says why the city was lost, and how much ice was left", () => {
    stage.enter(stepOf("into-the-crack"), false);
    on(0.2, { clockLeft: 0.42 });
    stage.conclude("failed", { kills: 1, seconds: 40 }, null, { title: "City lost", text: "Gone." });
    const card = document.querySelector("[data-mission-result]")!;
    expect(card.textContent).toContain("City lost");
    expect(card.textContent).toContain("420 m");
  });
});
