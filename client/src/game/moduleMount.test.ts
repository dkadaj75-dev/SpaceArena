import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { MeshBuilder, NullEngine, Scene, StandardMaterial, TransformNode, Vector3, type Mesh } from "@babylonjs/core";
import { moduleModelPath, modulePicturePath, type ModuleConfig, type ShipConfig } from "@space-arena/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AssetRegistry, ModuleModel, ModulePart } from "../core/AssetRegistry.js";
import { headMotionOf, ModuleMount, turnToward, type HeadMotion } from "./moduleMount.js";

let engine: NullEngine;
let scene: Scene;
let hull: Mesh;
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  hull = MeshBuilder.CreateBox("hull", {}, scene);
  hull.material = new StandardMaterial("SKIN.cosmetic.red", scene);
});
afterEach(() => engine.dispose());

const part = (group: ModulePart["group"], materialName: string): ModulePart => ({ group, materialName, mesh: MeshBuilder.CreateBox(group, {}, scene) });
const PIVOT = new Vector3(0, 0.1, 0);

async function mounted(motion: HeadMotion = "aim", socket = new TransformNode("hp", scene)): Promise<{ mount: ModuleMount; head: TransformNode }> {
  const model: ModuleModel = {
    parts: [part("base", "SKIN"), part("head", "SKIN"), part("head", "GLOW_BLUE"), part("far", "SKIN"), part("base", "NOT_ON_THIS_HULL")],
    pivot: PIVOT,
    muzzles: [new Vector3(-0.1, 0, 0.5), new Vector3(0.1, 0, 0.5)],
  };
  const mount = new ModuleMount({ ensureModule: async () => model } as unknown as AssetRegistry, socket, hull, "gun.glb", motion, "gun");
  expect(await mount.ready).toBe(true);
  return { mount, head: scene.getTransformNodeByName("gun.head")! };
}

/** Long enough for a head to finish any turn. */
const settle = (mount: ModuleMount, target: Vector3 | null): void => {
  for (let i = 0; i < 120; i++) mount.update(1 / 60, target, 0, 0, 1);
};

describe("module mounts", () => {
  it("wears the hull's own paint, keeps its lights, and shares its shapes with every ship of that hull", async () => {
    const { mount } = await mounted();
    const [base, head, lamp] = mount.meshes;
    expect(mount.meshes).toHaveLength(3);
    expect(base!.material).toBe(hull.material);
    expect(head!.material).toBe(hull.material);
    expect(lamp!.material!.name).toBe("GLOW_BLUE");
    expect(lamp!.material!.metadata.glow).toBeDefined();
    const second = (await mounted("aim", new TransformNode("hp2", scene))).mount;
    expect(second.meshes[2]!.material).toBe(lamp!.material);
    const source = base!.sourceMesh;
    hull.dispose();
    expect(source.isDisposed()).toBe(true);
  });

  it("turns its head to a target at the shortest way round, and back when there is none", async () => {
    const { mount, head } = await mounted();
    settle(mount, new Vector3(10, 0.1, 0));
    expect(head.rotation.y).toBeCloseTo(Math.PI / 2, 2);
    settle(mount, new Vector3(0, 10.1, 10));
    expect(head.rotation.y).toBeCloseTo(0, 2);
    expect(head.rotation.x).toBeCloseTo(-Math.PI / 4, 2);
    // Never into its own hull.
    settle(mount, new Vector3(0, -50, 10));
    expect(head.rotation.x).toBeGreaterThan(0);
    expect(head.rotation.x).toBeLessThan(0.2);
    settle(mount, null);
    expect(head.rotation.x).toBeCloseTo(0, 2);
    expect(turnToward(3, -3, 1, 10)).toBeCloseTo(2 * Math.PI - 3);
  });

  it("aims in the hardpoint's own frame, whichever way the hull leans", async () => {
    const socket = new TransformNode("tilted", scene);
    socket.rotation.set(0.3, 0.8, -0.4);
    socket.position.set(4, 5, 6);
    socket.computeWorldMatrix(true);
    const { mount, head } = await mounted("aim", socket);
    const target = Vector3.TransformCoordinates(new Vector3(3, 2.1, 4), socket.getWorldMatrix());
    settle(mount, target);
    const forward = Vector3.TransformNormal(Vector3.Forward(), head.computeWorldMatrix(true)).normalize();
    const wanted = target.subtract(head.getAbsolutePosition()).normalize();
    expect(Vector3.Dot(forward, wanted)).toBeGreaterThan(0.9999);
  });

  it("spins a shield and holds an empty cover still", async () => {
    const spinning = await mounted("spin");
    spinning.mount.update(0.1, null, 0, 0, 1);
    expect(spinning.head.rotation.y).toBeGreaterThan(0);
    spinning.mount.dispose();
    const still = await mounted("still");
    settle(still.mount, new Vector3(5, 0, 0));
    expect(still.head.rotation.y).toBe(0);
  });

  it("fires from its barrels in turn, and sinks its head while stowed", async () => {
    const { mount, head } = await mounted();
    const from = new Vector3();
    expect(mount.muzzleTo(from, true)).toBe(true);
    expect(from.x).toBeCloseTo(-0.1);
    expect(from.y).toBeCloseTo(0.1);
    expect(from.z).toBeCloseTo(0.5);
    mount.muzzleTo(from, true);
    expect(from.x).toBeCloseTo(0.1);
    mount.update(1 / 60, null, 0.05, 0, 0);
    expect(head.position.y).toBeCloseTo(0.05);
    mount.kick();
    mount.update(1 / 60, null, 0, 0, 1);
    expect(head.position.z).toBeLessThan(0);
  });

  it("swaps to one plain piece from afar, and to nothing beyond that", async () => {
    const { mount } = await mounted();
    const on = (): string[] => scene.meshes.filter((mesh) => mesh.name.startsWith("gun.") && mesh.isEnabled()).map((mesh) => mesh.name);
    expect(on()).toEqual(["gun.base", "gun.head", "gun.head"]);
    mount.show("far");
    expect(on()).toEqual(["gun.far"]);
    mount.show("hidden");
    expect(on()).toEqual([]);
    mount.dispose();
    expect(scene.meshes.some((mesh) => mesh.name.startsWith("gun."))).toBe(false);
  });

  it("leaves the hardpoint bare when the model never arrives", async () => {
    const mount = new ModuleMount({ ensureModule: async () => null } as unknown as AssetRegistry, new TransformNode("hp", scene), hull, "x.glb", "aim", "gun");
    expect(await mount.ready).toBe(false);
    expect(mount.meshes).toEqual([]);
    expect(mount.muzzleTo(new Vector3())).toBe(false);
  });

  it("knows what each kind of module does with its head", () => {
    expect(headMotionOf(null)).toBe("still");
    expect(headMotionOf({ fire: {} } as unknown as ModuleConfig)).toBe("aim");
    expect(headMotionOf({ slow: {} } as unknown as ModuleConfig)).toBe("aim");
    expect(headMotionOf({ shield: {} } as unknown as ModuleConfig)).toBe("spin");
    expect(headMotionOf({ family: "engine" } as unknown as ModuleConfig)).toBe("still");
  });
});

/** The kit, the ships and the modules are three lists; a rename in one leaves a hole on a hull. */
describe("shipped module models", () => {
  const content = path.resolve(import.meta.dirname, "../../../content");
  const configs = <T>(dir: string): T[] =>
    readdirSync(path.join(content, dir)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(path.join(content, dir, f), "utf8")) as T);
  interface Glb {
    nodes: { name: string; mesh?: number }[];
    meshes: { primitives: { material: number; indices: number }[] }[];
    materials: { name: string }[];
    accessors: { count: number }[];
  }
  const glb = (file: string): Glb => {
    const raw = readFileSync(path.join(content, file));
    return JSON.parse(raw.subarray(20, 20 + raw.readUInt32LE(12)).toString("utf8")) as Glb;
  };
  const modules = configs<ModuleConfig>("modules").filter((module) => module.render);
  const ships = configs<ShipConfig>("ships").filter((ship) => ship.render.moduleStyle);

  it("has a look for every hull a player can fly", () => {
    expect(ships.map((ship) => ship.id).sort()).toEqual(["ship.brawler", "ship.interceptor", "ship.raider", "ship.support", "ship.talon"]);
    expect(modules).toHaveLength(25);
  });

  it.each(ships.map((ship) => [ship.id, ship] as const))("%s has a light, complete model of every module, in its own materials", (_id, ship) => {
    const paint = new Set(glb(ship.render.model!).materials.map((material) => material.name));
    for (const module of [null, ...modules]) {
      const file = moduleModelPath(ship, "hardpoint", module)!;
      const model = glb(file);
      const triangles = (name: string): number => {
        const node = model.nodes.find((n) => n.name === name);
        return node?.mesh === undefined ? 0 : model.meshes[node.mesh]!.primitives.reduce((sum, p) => sum + model.accessors[p.indices]!.count / 3, 0);
      };
      expect(triangles("base"), file).toBeGreaterThan(0);
      expect(triangles("base") + triangles("head"), file).toBeLessThan(6000);
      expect(triangles("far"), file).toBeGreaterThan(0);
      expect(triangles("far"), file).toBeLessThan(1500);
      for (const { name } of model.materials) if (!name.startsWith("GLOW_")) expect(paint, file).toContain(name);
      if (!module) continue;
      // An engine is bolted on; everything else turns.
      if (module.family === "engine") expect(triangles("head"), file).toBe(0);
      else expect(triangles("head"), file).toBeGreaterThan(0);
      if (module.fire || module.slow) expect(model.nodes.some((n) => n.name === "muzzle.0"), file).toBe(true);
      expect(existsSync(path.join(content, modulePicturePath(ship, module)!)), file).toBe(true);
    }
  });

  it("puts every engine on the nozzles of every hull that shows one, each with a stronger flame than the last", () => {
    const engines = modules.filter((module) => module.family === "engine").sort((a, b) => a.level - b.level);
    expect(engines).toHaveLength(4);
    for (const ship of ships) for (const engine of engines) expect(existsSync(path.join(content, moduleModelPath(ship, "internal", engine)!))).toBe(true);
    const lengths = engines.map((engine) => engine.render!.flame?.length ?? 1);
    expect(lengths).toEqual([...new Set(lengths)].sort((a, b) => a - b));
  });

  it("puts nothing on a socket inside the hull, nor on a hull that has its own guns", () => {
    expect(moduleModelPath(ships[0]!, "internal", null)).toBeNull();
    expect(moduleModelPath({ render: { recipe: "boss" } }, "hardpoint", modules[0]!)).toBeNull();
  });
});
