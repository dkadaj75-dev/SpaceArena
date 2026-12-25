import { NullEngine, Scene, type AbstractMesh, type Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { ConfigService, ModuleConfig, ShipConfig, ShipSnapshot, SimEvent, Snapshot } from "@space-arena/shared";
import { ViewManager } from "./EntityView.js";
import { ShipSocketRig } from "./ShipSocketRig.js";

/**
 * What a held trigger looks like on a ship with several guns. The sim fires them
 * all along one line from the middle of the ship, and two guns of one kind on the
 * same tick: drawn as they come, three guns read as two.
 */

const hull = {
  id: "ship.three-guns",
  render: { recipe: "procedural.arrowhead" },
  collider: { shape: "circle", radius: 2 },
  sockets: [],
} as unknown as ShipConfig;
const cannon = { id: "module.cannon", fire: { mode: "held", range: 60, damageType: "kinetic" } } as unknown as ModuleConfig;
const pulse = { id: "module.pulse", fire: { mode: "held", range: 60, damageType: "energy" } } as unknown as ModuleConfig;
const beam = { id: "module.beam", fire: { mode: "continuous", range: 60, damageType: "energy" } } as unknown as ModuleConfig;
/** Where each mount's muzzle is drawn, with the ship at the origin. */
const MUZZLES = [[1, 0, -1], [1, 0, 1], [-1, 0.5, 0]] as const;

const engines: NullEngine[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const engine of engines.splice(0)) engine.dispose();
});

function stage(): { view: ViewManager; scene: Scene; muzzleTo: MockInstance<ShipSocketRig["muzzleTo"]> } {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const configs = {
    get: (type: string, id: string) =>
      type === "ship" ? hull : type === "module" ? [cannon, pulse, beam].find((m) => m.id === id) : undefined,
    getAll: (type: string) => (type === "tuning" ? [{ projectilePoolSize: 8, beamFadeMs: 120 }] : []),
  } as unknown as ConfigService;
  const muzzleTo = vi.spyOn(ShipSocketRig.prototype, "muzzleTo").mockImplementation((at: number, out: Vector3) => {
    const [x, y, z] = MUZZLES[at]!;
    out.set(x, y, z);
    return true;
  });
  const view = new ViewManager(scene, configs, () => hull.id, {
    projectiles: { useInstances: true },
    particles: { enabled: false, budgetMultiplier: 0, maxEmitterCapacity: 0 },
    asteroids: { lodMediumDistance: 0, lodLowDistance: 0, lodCullDistance: 0 },
  });
  return { view, scene, muzzleTo };
}

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    tick: 1, elapsed: 0, phase: "live", countdownRemaining: 0, teamScores: [], winnerTeam: null,
    ships: [ship(1, 0)], asteroids: [], projectiles: [], decoys: [], flags: [],
    ...over,
  };
}

function ship(id: number, x: number, over: Partial<ShipSnapshot> = {}): ShipSnapshot {
  return {
    id, team: id, pos: { x, y: 0, z: 0 }, heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 },
    hull: 60, hullMax: 100, targetId: null, throttle: 0, lockProgress: 0, locked: false, modules: [],
    ...over,
  };
}

const drawn = (scene: Scene, prefix: string): AbstractMesh[] =>
  scene.meshes.filter((mesh) => mesh.name.startsWith(prefix) && mesh.isEnabled());

/** Where a beam starts: its middle, less half its length along the nose. */
const beamStarts = (scene: Scene): string[] =>
  drawn(scene, "beam.").map((mesh) => {
    const half = mesh.scaling.z / 2;
    const flat = Math.cos(mesh.rotation.x);
    const at = [
      mesh.position.x - Math.sin(mesh.rotation.y) * flat * half,
      mesh.position.y + Math.sin(mesh.rotation.x) * half,
      mesh.position.z - Math.cos(mesh.rotation.y) * flat * half,
    ];
    return at.map((v) => (Math.round(v * 10) / 10 + 0).toFixed(1)).join(" ");
  });

describe("a volley from several guns", () => {
  it("leaves every gun's own muzzle, and stays as many streams as there are guns", () => {
    const { view, scene, muzzleTo } = stage();
    const round = (id: number, x: number) => ({ id, kind: "kinetic" as const, pos: { x, y: 0, z: 0 }, heading: 0 });
    const idle = snapshot();
    view.render(idle, idle, 1, 16);
    const fired = snapshot({ projectiles: [round(20, 0), round(21, 0)] });
    view.consumeEvents([
      { type: "projectileFired", ownerId: 1, hardpointIndex: 0, moduleId: cannon.id, kind: "kinetic", projectileId: 20, targetId: null },
      { type: "projectileFired", ownerId: 1, hardpointIndex: 1, moduleId: cannon.id, kind: "kinetic", projectileId: 21, targetId: null },
      { type: "projectileFired", ownerId: 1, hardpointIndex: 2, moduleId: pulse.id, kind: "beam", targetId: null },
    ] satisfies SimEvent[], fired);
    expect(muzzleTo.mock.calls.map(([at, , shot]: unknown[]) => [at, shot])).toEqual([[0, true], [1, true], [2, true]]);

    view.render(fired, fired, 1, 16);
    const rounds = drawn(scene, "proj.kinetic.");
    expect(rounds.map((mesh) => mesh.position.asArray())).toEqual([[...MUZZLES[0]], [...MUZZLES[1]]]);
    expect(beamStarts(scene)).toEqual(["-1.0 0.5 0.0"]);

    // A second out, both rounds are still there to be counted.
    const far = snapshot({ projectiles: [round(20, 40), round(21, 40)] });
    for (let frame = 0; frame < 30; frame++) view.render(far, far, 1, 16);
    const [a, b] = drawn(scene, "proj.kinetic.").map((mesh) => mesh.position);
    expect(Math.abs(a!.z - b!.z)).toBeGreaterThan(0.5);
    view.dispose();
  });

  it("shows a held beam with nobody in front of it, and stops it at the first thing in the way", () => {
    const { view, scene } = stage();
    const burning = ship(1, 0, {
      modules: [{ hardpointIndex: 2, moduleId: beam.id, state: "active", channeling: true } as unknown as ShipSnapshot["modules"][number]],
    });
    const reach = (over: Partial<Snapshot>): number => {
      const cur = snapshot({ ships: [burning], ...over });
      view.render(cur, cur, 1, 16);
      const [mesh] = drawn(scene, "beam.");
      return Math.round(mesh!.scaling.z);
    };
    expect(reach({})).toBe(61);
    expect(reach({ ships: [burning, ship(2, 30)] })).toBe(31);
    // Its own wingman is no target, and neither is a wreck.
    expect(reach({ ships: [burning, ship(2, 30, { team: 1 }), ship(3, 20, { hull: 0 })] })).toBe(61);
    expect(reach({ asteroids: [{ id: 9, configId: "a", pos: { x: 20, y: 0, z: 0 }, radius: 5, state: "intact" }] })).toBe(16);
    view.dispose();
  });
});
