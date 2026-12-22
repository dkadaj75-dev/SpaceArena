import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HemisphericLight, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { ConfigService, setGlobalLogLevel, type ArenaConfig, type SimEvent, type TutorialConfig } from "@space-arena/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSession } from "../GameSession.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import { MissionStage } from "./MissionStage.js";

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
const audio = { play: vi.fn(), playLoop: vi.fn(), stopLoop: vi.fn(), preload: vi.fn() };
const screen = { onSkip: vi.fn(), onAgain: vi.fn(), onMenu: vi.fn() };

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
    setCinematicShot: (eye: Vector3 | null) => void shots.push(eye?.clone() ?? null),
  } as unknown as TacticalCamera;
  stage = new MissionStage(mission, {
    scene,
    configs,
    camera,
    audio,
    arena: configs.get<ArenaConfig>("arena", mission.arena!)!,
    particles: { enabled: false, budgetMultiplier: 0 } as never,
    screen,
  });
});
afterEach(() => {
  stage.dispose();
  engine.dispose();
});

const stepOf = (id: string) => mission.steps.find((step) => step.id === id)!;
const run = (seconds: number) => {
  for (let t = 0; t < seconds; t += 0.1) stage.update(100, session, plant);
};
const veil = () => Number(document.querySelector<HTMLElement>(".sa-mission-veil")!.style.opacity);

describe("MissionStage", () => {
  it("holds the sim and the camera while the opening plays, and hands both over at launch", () => {
    expect(veil()).toBe(1);
    stage.enter(stepOf("night-shift"), false);
    expect([stage.filming, stage.holding]).toEqual([true, true]);
    run(3);
    expect(veil()).toBe(0);
    expect(shots.at(-1)).not.toBeNull();
    stage.enter(stepOf("launch"), false);
    expect([stage.filming, stage.holding]).toEqual([false, false]);
    expect(shots.at(-1)).toBeNull();
  });

  it("puts the sun out as the rift opens, and gives it back when it is gone", () => {
    const full = sun.intensity;
    stage.enter(stepOf("the-rift"), false);
    run(8);
    expect(sun.intensity).toBeLessThan(full * 0.3);
    expect(audio.playLoop).toHaveBeenCalled();
    stage.enter(stepOf("launch"), false);
    stage.enter(stepOf("collapse"), false);
    run(8);
    expect(sun.intensity).toBeCloseTo(full, 2);
    expect(audio.stopLoop).toHaveBeenCalled();
  });

  it("sets up a rift whose opening was skipped", () => {
    stage.enter(stepOf("rising-dust"), true);
    stage.enter(stepOf("the-rift"), true);
    expect(audio.play).not.toHaveBeenCalled();
    stage.enter(stepOf("launch"), false);
    run(0.2);
    expect(sun.intensity).toBeLessThan(0.3);
  });

  it("draws the arrivals only for their shot", () => {
    stage.enter(stepOf("the-rift"), true);
    stage.enter(stepOf("arrivals"), false);
    const arriving = () => scene.meshes.filter((mesh) => mesh.name.startsWith("mission.arrival"));
    expect(arriving()).toHaveLength(2);
    expect(arriving().some((mesh) => mesh.isEnabled())).toBe(false);
    run(2.5);
    expect(arriving().every((mesh) => mesh.isEnabled())).toBe(true);
    stage.enter(stepOf("scramble"), false);
    expect(arriving()).toHaveLength(0);
  });

  it("lets the world run under the closing shots, without the pilot's ship in it", () => {
    stage.enter(stepOf("launch"), false);
    run(0.2);
    expect(session.sim.hasShip(session.playerId)).toBe(true);
    stage.enter(stepOf("collapse"), false);
    expect([stage.filming, stage.holding]).toEqual([true, false]);
    run(0.2);
    expect(session.sim.hasShip(session.playerId)).toBe(false);
  });

  it("goes dark on a loss, films what is left, and says so", () => {
    stage.enter(stepOf("launch"), false);
    const lost: SimEvent = { type: "entityDestroyed", entityId: plant, killerId: null, isAsteroid: false };
    stage.consumeEvents([lost], plant);
    session.sim.removeShip(plant);
    session.tick(1 / 30);
    stage.conclude("failed", { kills: 1, seconds: 40 });
    for (let t = 0; t < 4; t += 0.1) stage.update(100, session, null);
    expect(stage.filming).toBe(true);
    expect(veil()).toBeGreaterThan(0.3);
    expect(document.querySelector("[data-mission-result]")!.textContent).toContain(mission.defend!.lostText);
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
