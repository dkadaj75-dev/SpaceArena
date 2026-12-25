import { FreeCamera, MeshBuilder, NullEngine, Scene, StandardMaterial, TransformNode, Vector3, type ParticleSystem } from "@babylonjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigService, EffectConfig, Exhaust, ModuleConfig, ModuleSnapshot, ShipConfig, ShipSnapshot } from "@space-arena/shared";
import { AssetRegistry, type ModuleModel } from "../core/AssetRegistry.js";
import { DEFAULT_JUICE_SETTINGS } from "./juice/juiceSettings.js";
import { ShipSocketRig, shouldBuildShipEmitter } from "./ShipSocketRig.js";

const MODULES: ModuleConfig[] = [
  moduleConfig("module.laser", "laser"),
  moduleConfig("module.shield", "shield"),
  moduleConfig("module.engine", "engine"),
];

function moduleConfig(id: string, family: ModuleConfig["family"]): ModuleConfig {
  return {
    id,
    type: "module",
    version: 1,
    name: id,
    family,
    level: 1,
    activation: { deployTime: 0, retractTime: 0 },
    ui: { icon: family, label: family },
    price: 0,
    requiresLevel: 1,
  };
}

const SHIP = {
  id: "ship.mount-test",
  type: "ship",
  version: 1,
  name: "Mount Test",
  class: "test",
  core: {
    hull: { base: 1, resists: { kinetic: 0, energy: 0 } },
    engine: { nominalSpeed: 1, accel: 1, turnRate: 1 },
    power: { capacity: 15 },
    efficiency: { energyDraw: 1 },
    recharge: { multiplier: 1 },
    energyStore: { multiplier: 1 },
    sensors: { lockRange: 1, lockTimeSec: 1, coneDeg: 1 },
  },
  sockets: [
    {
      id: "left",
      kind: "hardpoint",
      accepts: ["laser"],
      transform: { pos: [1.25, -0.5, 2.75], rot: [0.1, 0.2, 0.3], scale: 1.4 },
    },
    {
      id: "trail",
      kind: "emitter",
      effect: "fx.none",
      bindings: [],
      transform: { pos: [0, 0, -2] },
    },
    {
      id: "right",
      kind: "hardpoint",
      accepts: ["shield"],
      transform: { pos: [-1.5, 0.25, 1], rot: [-0.2, 0.4, -0.1], scale: 0.65 },
    },
  ],
  defaultFitting: ["module.laser", "module.shield"],
  render: { recipe: "procedural.arrowhead" },
  collider: { shape: "circle", radius: 1 },
} satisfies ShipConfig;

const engines: NullEngine[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

describe("ShipSocketRig fitted module mounts", () => {
  it("puts a mount on every hardpoint at the exact local socket transform, and draws none without a hull to dress them", () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const parent = new TransformNode("ship", scene);
    const configs = {
      get: (_type: string, id: string) => MODULES.find((module) => module.id === id),
    } as unknown as ConfigService;
    const assets = new AssetRegistry(scene);
    const rig = new ShipSocketRig(
      scene,
      configs,
      assets,
      SHIP,
      parent,
      SHIP.defaultFitting,
      { enabled: false, budgetMultiplier: 0, maxEmitterCapacity: 0 },
    );

    const mounts = scene.transformNodes
      .filter((node) => node.name.startsWith("hp.ship.mount-test."))
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(mounts).toHaveLength(2);
    expect(mounts[0]!.name).toContain("left");
    expect(mounts[0]!.position.asArray()).toEqual([1.25, -0.5, 2.75]);
    expect(mounts[0]!.rotation.asArray()).toEqual([0.1, 0.2, 0.3]);
    expect(mounts[0]!.scaling.asArray()).toEqual([1.4, 1.4, 1.4]);
    expect(mounts[1]!.name).toContain("right");
    expect(mounts[1]!.position.asArray()).toEqual([-1.5, 0.25, 1]);
    expect(mounts[1]!.rotation.asArray()).toEqual([-0.2, 0.4, -0.1]);
    expect(mounts[1]!.scaling.asArray()).toEqual([0.65, 0.65, 0.65]);

    const moduleMeshes = scene.meshes.filter((mesh) => mesh.name.startsWith("hpmesh."));
    expect(moduleMeshes).toHaveLength(0);

    rig.dispose();
    expect(mounts.every((node) => node.isDisposed())).toBe(true);
    assets.dispose();
    scene.dispose();
  });

  const styled = (isLocal: boolean, detail = 1, hullWith?: { sockets: ShipConfig["sockets"]; exhaust: Exhaust }) => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    scene.activeCamera = camera;
    const parent = new TransformNode("ship", scene);
    const hull = MeshBuilder.CreateBox("hull", {}, scene);
    hull.material = new StandardMaterial("SKIN", scene);
    const modules = MODULES.map((module) => ({ ...module, render: { model: `{style}/${module.family}.glb` } }));
    const configs = { get: (_type: string, id: string) => modules.find((module) => module.id === id) } as unknown as ConfigService;
    const ensureModule = vi.fn(async (_path: string): Promise<ModuleModel> => ({
      parts: (_path.includes("engine") ? (["base", "far"] as const) : (["base", "head", "far"] as const)).map((group) => ({ group, materialName: "SKIN", mesh: MeshBuilder.CreateBox(group, {}, scene) })),
      pivot: Vector3.Zero(),
      muzzles: [new Vector3(0, 0, 1)],
    }));
    const assets = { ensureModule } as unknown as AssetRegistry;
    const ship: ShipConfig = {
      ...SHIP,
      sockets: hullWith?.sockets ?? SHIP.sockets,
      render: { recipe: "x", moduleStyle: "sleek", ...(hullWith && { exhaust: hullWith.exhaust }) },
    };
    const juice = { ...DEFAULT_JUICE_SETTINGS, deploy: { ...DEFAULT_JUICE_SETTINGS.deploy, showMeshes: true } };
    const rig = new ShipSocketRig(scene, configs, assets, ship, parent, ["module.laser", "module.laser"],
      { enabled: false, budgetMultiplier: 0, maxEmitterCapacity: 0 }, juice, { hull, isLocal, moduleDetail: detail });
    const drawn = (): string[] => scene.meshes.filter((mesh) => mesh.name.startsWith("hpmesh.") && mesh.isEnabled()).map((mesh) => mesh.name.replace("hpmesh.ship.mount-test.", ""));
    const module = (hardpointIndex: number, cycleTimer: number) => ({ moduleId: "module.laser", hardpointIndex, state: "active", cycleTimer }) as unknown as ModuleSnapshot;
    return { rig, camera, ensureModule, drawn, modules: [module(0, 0.1), module(1, 0.4)] };
  };

  it("dresses its modules in the ship's own style and swaps one in place", async () => {
    const { rig, ensureModule, drawn } = styled(true);
    await rig.mountAt(1)!.ready;
    expect(ensureModule.mock.calls).toEqual([["sleek/laser.glb"], ["sleek/laser.glb"]]);
    expect(drawn()).toEqual(["left.base", "left.head", "right.base", "right.head"]);
    expect(await rig.setModule(1, "module.shield")).toBe(true);
    expect(ensureModule).toHaveBeenLastCalledWith("sleek/shield.glb");
    expect(await rig.setModule(0, null)).toBe(true);
    expect(ensureModule).toHaveBeenLastCalledWith("modules/models/sleek/empty.glb");
    expect(drawn()).toHaveLength(4);
    rig.dispose();
    expect(drawn()).toEqual([]);
  });

  it("puts an engine around every nozzle, sized to each, and takes it off all of them", async () => {
    const { rig, drawn } = styled(true, 1, {
      sockets: [...SHIP.sockets, { id: "bay", kind: "internal", accepts: ["engine"], transform: { pos: [0, 0, -1] } }],
      exhaust: { preset: "ion", nozzles: [{ pos: [-1, 0.5, -2], radius: 0.2, length: 2 }, { pos: [1, 0.5, -2], radius: 0.1, length: 2 }] },
    });
    const engine = 2;
    expect(rig.mountAt(engine)).toBeNull();
    expect(rig.hardpointNode(engine)!.position.asArray()).toEqual([0, 0.5, -2]);
    expect(await rig.setModule(engine, "module.engine")).toBe(true);
    expect(drawn().filter((name) => name.startsWith("bay"))).toEqual(["bay.base", "bay.1.base"]);
    const seats = rig.hardpointNode(engine)!.getChildTransformNodes(true);
    expect(seats.map((seat) => [seat.getAbsolutePosition().x, seat.scaling.x])).toEqual([[-1, 1], [1, 0.5]]);
    await rig.setModule(engine, null);
    expect(drawn().filter((name) => name.startsWith("bay"))).toEqual([]);
    rig.dispose();
  });

  it("draws a remote ship's modules plainer with distance, and the pilot's own always in full", async () => {
    const remote = styled(false);
    await remote.rig.mountAt(1)!.ready;
    const at = (z: number, set = remote): number => {
      set.camera.position.z = -z;
      set.camera.computeWorldMatrix();
      set.rig.updateModules(set.modules);
      return set.drawn().length;
    };
    expect(at(20)).toBe(4);
    expect(at(60)).toBe(2);
    expect(remote.drawn()).toEqual(["left.far", "right.far"]);
    expect(at(400)).toBe(0);
    expect(at(20)).toBe(4);
    const plain = styled(false, 0);
    await plain.rig.mountAt(1)!.ready;
    expect(at(20, plain)).toBe(2);
    const own = styled(true);
    await own.rig.mountAt(1)!.ready;
    expect(at(400, own)).toBe(4);
  });

  it("fires from the barrel of the gun that fired, and kicks that one back, when two are alike", async () => {
    const { rig, modules } = styled(true);
    await rig.mountAt(1)!.ready;
    rig.updateModules(modules);
    const kicks = [0, 1].map((i) => vi.spyOn(rig.mountAt(i)!, "kick"));
    const left = new Vector3();
    const right = new Vector3();
    expect(rig.muzzleTo(0, left, true)).toBe(true);
    expect(rig.muzzleTo(1, right, true)).toBe(true);
    expect(Vector3.Distance(left, rig.hardpointNode(0)!.getAbsolutePosition())).toBeLessThan(2);
    expect(Vector3.Distance(right, rig.hardpointNode(1)!.getAbsolutePosition())).toBeLessThan(1);
    expect(kicks.map((kick) => kick.mock.calls.length)).toEqual([1, 1]);
    // A beam that keeps burning asks every frame, and must not shake its gun.
    expect(rig.muzzleTo(1, right, false)).toBe(true);
    expect(kicks[1]).toHaveBeenCalledTimes(1);
    expect(rig.muzzleTo(7, right, true)).toBe(false);
  });
});

describe("ship effect budget decisions", () => {
  it("builds dormant zero-rate systems in the stopped state", () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    const parent = MeshBuilder.CreateBox("ship", { size: 1 }, scene);
    const effect = {
      id: "fx.none", type: "effect", version: 1, name: "None",
      base: { capacity: 10, emitRate: 0, lifeMin: 0.1, lifeMax: 0.2, sizeMin: 0.1, sizeMax: 0.2, speedMin: 1, speedMax: 2, color1: "#ffffff", color2: "#ffffff" },
      params: ["emitRate"],
    } satisfies EffectConfig;
    const configs = { get: (type: string) => type === "effect" ? effect : undefined } as unknown as ConfigService;
    const rig = new ShipSocketRig(scene, configs, new AssetRegistry(scene), SHIP, parent, [], {
      enabled: true, budgetMultiplier: 0.35, maxEmitterCapacity: 40, shipEffectCullDistance: 180,
    });
    rig.updateEmitters({ modules: [] } as unknown as ShipSnapshot, undefined, 100);
    expect(scene.particleSystems).toHaveLength(1);
    expect(scene.particleSystems[0]!.emitRate).toBe(0);
    expect(scene.particleSystems[0]!.isStarted()).toBe(false);
    const dispose = vi.spyOn(scene.particleSystems[0]!, "dispose");
    rig.dispose();
    expect(dispose).toHaveBeenCalledWith(false);
    scene.dispose();
  });

  it("sizes a smoke trail by its own budget, never outruns it, and lets it outlive the ship", () => {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    const parent = MeshBuilder.CreateBox("ship", { size: 1 }, scene);
    parent.position.x = 3;
    const effect = {
      id: "fx.none", type: "effect", version: 1, name: "Trail",
      base: {
        capacity: 300, emitRate: 500, lifeMin: 2, lifeMax: 3, sizeMin: 0.5, sizeMax: 0.8, speedMin: 0, speedMax: 0,
        color1: "#ffffff", color2: "#ffffff", smoke: { growth: 3, opacity: 0.3, trail: true },
      },
      params: ["emitRate"],
    } satisfies EffectConfig;
    const configs = { get: (type: string) => type === "effect" ? effect : undefined } as unknown as ConfigService;
    const rig = new ShipSocketRig(scene, configs, new AssetRegistry(scene), SHIP, parent, [], {
      enabled: true, budgetMultiplier: 0.35, maxEmitterCapacity: 40, maxTrailCapacity: 50,
    });
    rig.updateEmitters({ modules: [] } as unknown as ShipSnapshot, undefined, 100);
    const trail = scene.particleSystems[0]!;
    expect(trail.getCapacity()).toBe(50);
    // 50 puffs living 2.5 on average: any faster and emission stalls into gaps.
    expect(trail.emitRate).toBeCloseTo(20, 5);

    const particles = (trail as unknown as { particles: unknown[] }).particles;
    particles.push({});
    const loose = new Set<ParticleSystem>();
    rig.releaseTrails(loose);
    rig.dispose();
    expect(loose.size).toBe(1);
    expect(scene.particleSystems).toContain(trail);
    expect((trail.emitter as Vector3).x).toBeCloseTo(3, 5);
    particles.length = 0;
    (trail as ParticleSystem).onAnimationEnd!();
    expect(loose.size).toBe(0);
    expect(scene.particleSystems).not.toContain(trail);
    scene.dispose();
  });

  it("keeps all local systems but caps each Low/Medium remote ship to its primary thruster", () => {
    const kept = (isLocal: boolean, emitterIndex: number) => shouldBuildShipEmitter({
      isLocal,
      emitterIndex,
      primaryEmitterIndex: 0,
      maxRemoteShipSystems: 1,
      distance: 80,
      cullDistance: 180,
      inFrustum: true,
    });
    expect([0, 1, 2, 3].filter((i) => kept(true, i))).toHaveLength(4);
    expect([0, 1, 2, 3].filter((i) => kept(false, i))).toEqual([0]);
    // One four-socket local hull plus nine capped remotes.
    expect(4 + 9 * 1).toBe(13);
  });

  it("rejects offscreen and beyond-threshold systems", () => {
    const base = {
      isLocal: false,
      emitterIndex: 0,
      primaryEmitterIndex: 0,
      maxRemoteShipSystems: 1,
      cullDistance: 180,
    };
    expect(shouldBuildShipEmitter({ ...base, distance: 181, inFrustum: true })).toBe(false);
    expect(shouldBuildShipEmitter({ ...base, distance: 20, inFrustum: false })).toBe(false);
  });
});
