import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HemisphericLight, MeshBuilder, NullEngine, Quaternion, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { ConfigService, setGlobalLogLevel, type ArenaConfig, type SimEvent, type TutorialConfig } from "@space-arena/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSession } from "../GameSession.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import { MissionStage } from "./MissionStage.js";
import type { MoonView } from "./MoonView.js";

setGlobalLogLevel("error");

function contentDir(): string {
  let dir = process.cwd();
  while (!existsSync(path.join(dir, "content", "manifest.json"))) dir = path.dirname(dir);
  return path.join(dir, "content");
}

let engine: NullEngine;
let scene: Scene;
let sun: HemisphericLight;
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
const moon = { show: vi.fn(), hide: vi.fn(), dispose: vi.fn() };
const onOpening = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  engine = new NullEngine();
  scene = new Scene(engine);
  sun = new HemisphericLight("sun", Vector3.Up(), scene);
  const dir = contentDir();
  const configs = new ConfigService((rel) => Promise.resolve(JSON.parse(readFileSync(path.join(dir, rel), "utf8"))));
  await configs.load("manifest.json");
  mission = configs.get<TutorialConfig>("tutorial", "tutorial.solo")!;
  session = new GameSession(configs, mission.arena, mission.gamemode, 1, {
    playerShipId: mission.pilot.ship,
    playerFitting: mission.pilot.fitting,
  });
  const { name, position, radius, hull } = mission.defend!;
  plant = session.spawnStructure(name, position, radius, hull);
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
    moon: moon as unknown as MoonView,
    onOpening,
  });
});
afterEach(() => {
  stage.dispose();
  engine.dispose();
});

const stepOf = (id: string) => mission.steps.find((step) => step.id === id)!;
const run = (seconds: number, boss: number | null = null) => {
  for (let t = 0; t < seconds; t += 0.1) stage.update(100, session, plant, boss);
};
/** The frame loop: the sim as fast as the film lets it, the ship where it then is, and the film. */
const fly = (seconds: number, until: () => boolean = () => false) => {
  for (let t = 0; t < seconds && !until(); t += 1 / 30) {
    if (stage.pace > 0) session.tick(1 / 30);
    const { x, y, z } = pilot().pos;
    ship.position.set(x, y, z);
    stage.update(1000 / 30, session, plant, null);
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
    expect(moon.show).toHaveBeenLastCalledWith(stepOf("earthrise").orbit, expect.closeTo(4, 0), 9.5, expect.any(Number));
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
    expect(moon.hide).toHaveBeenCalled();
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
    for (let t = 0; t < 4; t += 0.1) stage.update(100, session, null, null);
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
