import { NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService, ShipConfig, ShipSnapshot, Snapshot } from "@space-arena/shared";
import { ViewManager } from "./EntityView.js";
import { FlareFx } from "./juice/FlareFx.js";

/** What the sim calls a decoy is a salvo of flares with a little smoke, and it sounds like one. */

const hull = { id: "ship.flare-test", render: { recipe: "procedural.arrowhead" }, collider: { shape: "circle", radius: 2 }, sockets: [] } as unknown as ShipConfig;
const engines: NullEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

function newScene(): Scene {
  const engine = new NullEngine();
  engines.push(engine);
  return new Scene(engine);
}

function snapshot(elapsed: number, over: Partial<Snapshot> = {}): Snapshot {
  return { tick: 1, elapsed, phase: "live", countdownRemaining: 0, teamScores: [], winnerTeam: null, ships: [], asteroids: [], projectiles: [], decoys: [], flags: [], ...over };
}

function ship(x: number): ShipSnapshot {
  return { id: 1, team: 1, pos: { x, y: 0, z: 0 }, heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 }, hull: 60, hullMax: 100, targetId: null, throttle: 0, lockProgress: 0, locked: false, modules: [] };
}

function decoy(lifeFraction: number, id = 9): Snapshot["decoys"][number] {
  return { id, team: 1, pos: { x: 0, y: 0, z: 0 }, radius: 1.2, lifeFraction };
}

async function makeView(): Promise<{ view: ViewManager; scene: Scene; playSound: ReturnType<typeof vi.fn>; shown: () => string[] }> {
  const scene = newScene();
  const configs = { get: (type: string) => (type === "ship" ? hull : undefined), getAll: () => [] } as unknown as ConfigService;
  const playSound = vi.fn();
  const view = new ViewManager(scene, configs, () => hull.id, undefined, { playSound });
  const shown = (): string[] => scene.meshes.filter((mesh) => mesh.name.startsWith("flares.") && mesh.isEnabled()).map((mesh) => mesh.name);
  // It fetches them on its own.
  await vi.dynamicImportSettled();
  return { view, scene, playSound, shown };
}

const FRAME = 50;

describe("flares", () => {
  it("are thrown once, with their sound where the ship was, and burn as long as the sim has the decoy", async () => {
    const { view, playSound, shown } = await makeView();
    let last = snapshot(0, { ships: [ship(-2)] });
    view.render(last, last, 1, FRAME);
    expect(shown()).toEqual([]);
    for (const life of [1, 0.6, 0.2]) {
      const next = snapshot(last.elapsed + 0.1, { ships: [ship(0)], decoys: [decoy(life)] });
      view.render(last, next, 1, FRAME);
      last = next;
      expect(shown()).toEqual(["flares.smoke", "flares.light"]);
    }
    expect(playSound.mock.calls).toEqual([["flares", 1, { x: 0, y: 0, z: 0 }]]);
  });

  it("go out with the decoy, and their smoke a little later", async () => {
    const { view, scene, shown } = await makeView();
    view.render(snapshot(0), snapshot(0, { decoys: [decoy(1)] }), 1, FRAME);
    view.render(snapshot(0), snapshot(0.1), 1, FRAME);
    expect(shown()).toEqual(["flares.smoke"]);
    view.render(snapshot(0.1), snapshot(5), 1, FRAME);
    expect(shown()).toEqual([]);
    // The next salvo is made of the same two meshes.
    view.render(snapshot(5), snapshot(5, { decoys: [decoy(1, 10)] }), 1, FRAME);
    expect(shown()).toEqual(["flares.smoke", "flares.light"]);
    expect(scene.meshes.filter((mesh) => mesh.name.startsWith("flares."))).toHaveLength(2);
    view.dispose();
    expect(scene.meshes.filter((mesh) => mesh.name.startsWith("flares."))).toEqual([]);
  });

  it("say nothing about a salvo that was burning before you came", async () => {
    const { view, playSound, shown } = await makeView();
    view.render(snapshot(0), snapshot(0, { decoys: [decoy(0.4)] }), 1, FRAME);
    expect(shown()).toEqual(["flares.smoke", "flares.light"]);
    expect(playSound).not.toHaveBeenCalled();
  });

  it("stand still with the game, smoke and all", async () => {
    const { view, shown } = await makeView();
    view.render(snapshot(0), snapshot(0, { decoys: [decoy(1)] }), 1, FRAME);
    for (let i = 0; i < 20; i++) view.render(snapshot(0.1), snapshot(0.1), 1, 1000);
    expect(shown()).toEqual(["flares.smoke"]);
  });

  it("have less smoke on a slow phone, and as many lights", () => {
    const corners = (enabled: boolean, budgetMultiplier: number): number[] => {
      const scene = newScene();
      new FlareFx(scene, { enabled, budgetMultiplier, maxEmitterCapacity: 80 }).launch(1, { at: { x: 0, y: 0, z: 0 }, velocity: Vector3.Zero(), up: Vector3.Up(), radius: 1.2 });
      return scene.meshes.map((mesh) => mesh.getTotalVertices());
    };
    const [smoke, light] = corners(true, 1);
    for (const [less, same] of [corners(true, 0.6), corners(false, 0)]) {
      expect(less).toBeLessThan(smoke!);
      expect(same).toBe(light);
    }
  });
});
