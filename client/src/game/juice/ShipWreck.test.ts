import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { Color4, MeshBuilder, NullEngine, Quaternion, Scene, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it } from "vitest";
import type { EffectConfig, ShipConfig } from "@space-arena/shared";
import { cookoffTimes, ExplosionFx, wreckPartLimit } from "./ExplosionFx.js";
import { DEFAULT_JUICE_SETTINGS } from "./juiceSettings.js";
import { ShipWreck, wreckSpread, type WreckPart } from "./ShipWreck.js";

const engines: NullEngine[] = [];
afterEach(() => { for (const engine of engines.splice(0)) engine.dispose(); });

function makeScene(): Scene {
  const engine = new NullEngine();
  engines.push(engine);
  return new Scene(engine);
}

function makeParts(scene: Scene): WreckPart[] {
  return [["wing", 2, 1], ["core", 0, 0]].map(([name, x, out]) => {
    const master = MeshBuilder.CreateBox(`${name}`, { size: 1 }, scene);
    master.registerInstancedBuffer("instanceColor", 4);
    master.instancedBuffers["instanceColor"] = new Color4(1, 1, 1, 1);
    master.setEnabled(false);
    return { master, home: new Vector3(Number(x), 0, 0), offset: new Vector3(Number(out), 0, 0), radius: 0.8 };
  });
}

const effect: EffectConfig = {
  id: "fx.test", type: "effect", version: 1, name: "test",
  base: { capacity: 160, emitRate: 0, lifeMin: 0.2, lifeMax: 0.7, sizeMin: 0.4, sizeMax: 1.2, speedMin: 5, speedMax: 12, color1: "#fff0b0", color2: "#ff421a" },
  params: [],
};

describe("ShipWreck", () => {
  it("starts from the intact ship's exact pose and only then comes apart", () => {
    const scene = makeScene();
    const attitude = Quaternion.RotationAxis(new Vector3(0, 1, 0), Math.PI / 2);
    const parent = new TransformNode("slot", scene);
    const wreck = new ShipWreck(makeParts(scene), attitude, parent);
    const wing = scene.getMeshByName("wing.piece")!;
    const home = new Vector3(2, 0, 0).applyRotationQuaternion(attitude);
    expect(Vector3.Distance(wing.position, home)).toBeLessThan(1e-6);
    expect(Math.abs(Quaternion.Dot(wing.rotationQuaternion!, attitude))).toBeCloseTo(1, 6);

    wreck.pose(1, 1);
    // Thrown along its own exploded-view direction, turned with the ship.
    expect(Vector3.Dot(wing.position.subtract(home), home)).toBeGreaterThan(0);
    wreck.pose(8, 0);
    expect(wing.scaling.x).toBeLessThan(0.01);
    wreck.dispose();
    expect(scene.getMeshByName("wing.piece")).toBeNull();
  });

  it("shoves hard, then keeps drifting without ever stopping or returning", () => {
    expect(wreckSpread(0)).toBe(0);
    let last = 0;
    for (let t = 0.1; t < 8; t += 0.1) {
      expect(wreckSpread(t)).toBeGreaterThan(last);
      last = wreckSpread(t);
    }
    expect(wreckSpread(0.5)).toBeGreaterThan(wreckSpread(6.5) - wreckSpread(6));
  });
});

describe("ExplosionFx with a hull to tear apart", () => {
  it("flies on with the ship's speed and frees every piece when it ends", () => {
    const scene = makeScene();
    const fx = new ExplosionFx(scene, DEFAULT_JUICE_SETTINGS.explosions, { enabled: true, budgetMultiplier: 1, maxEmitterCapacity: 80 });
    const parts = makeParts(scene);
    const slot = scene.getTransformNodeByName("fx.explosion.slot.0")!;
    fx.burst(effect, 5, 0, 0, { x: 20, y: 0, z: 0 }, 1, { parts, attitude: Quaternion.Identity() });
    expect(parts[0]!.master.instances).toHaveLength(1);
    for (let i = 0; i < 30; i++) fx.update(33);
    expect(slot.position.x).toBeGreaterThan(15);
    expect(slot.position.x).toBeLessThan(25);
    fx.update(8_000);
    expect(fx.activeCount).toBe(0);
    expect(parts[0]!.master.instances).toHaveLength(0);
    fx.dispose();
  });

  it("keeps the biggest parts on a tier that draws fewer", () => {
    const scene = makeScene();
    const fx = new ExplosionFx(scene, DEFAULT_JUICE_SETTINGS.explosions, { enabled: true, budgetMultiplier: 0.35, maxEmitterCapacity: 40 });
    const parts = Array.from({ length: 16 }, () => makeParts(scene)[0]!);
    fx.burst(effect, 0, 0, 0, undefined, 1, { parts, attitude: Quaternion.Identity() });
    expect(parts.map((p) => p.master.instances.length)).toEqual([...Array(10).fill(1), ...Array(6).fill(0)]);
    fx.dispose();
  });

  it("thins distant wrecks but never a close one", () => {
    expect(wreckPartLimit(16, 12, 1)).toBe(16);
    expect(wreckPartLimit(16, 70, 1)).toBe(10);
    expect(wreckPartLimit(16, 200, 1)).toBe(6);
    expect(wreckPartLimit(4, 200, 1)).toBe(4);
    expect(wreckPartLimit(16, Number.POSITIVE_INFINITY, 1)).toBe(16);
  });

  it("gives heavier hulls more follow-up blasts, in order", () => {
    expect(cookoffTimes(160).length).toBeGreaterThan(cookoffTimes(90).length);
    for (const c of [90, 120, 160]) expect([...cookoffTimes(c)].sort((a, b) => a - b)).toEqual(cookoffTimes(c));
  });
});

/**
 * The parts file, its config list and the hull's material slots live in three
 * places; a rename in one silently drops a piece of the wreck.
 */
describe("shipped breakup models", () => {
  const content = path.resolve(import.meta.dirname, "../../../../content");
  const glb = (file: string): { nodes: { name: string; mesh?: number }[]; meshes: { primitives: { material: number }[] }[]; materials: { name: string }[] } => {
    const raw = readFileSync(path.join(content, file));
    return JSON.parse(raw.subarray(20, 20 + raw.readUInt32LE(12)).toString("utf8"));
  };
  const ships = readdirSync(path.join(content, "ships"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(path.join(content, "ships", f), "utf8")) as ShipConfig);

  it.each(ships.map((ship) => [ship.id, ship] as const))("%s lists exactly the parts its model has, in the hull's own materials", (_id, ship) => {
    const { breakup, model, exhaust } = ship.render;
    expect(exhaust?.nozzles.length).toBeGreaterThan(0);
    const parts = glb(breakup!.model);
    const nodes = parts.nodes.filter((n) => n.mesh !== undefined);
    expect(nodes.map((n) => n.name).sort()).toEqual(breakup!.parts.map((p) => p.name).sort());
    const hull = new Set(glb(model!).materials.map((m) => m.name));
    for (const node of nodes) {
      const { primitives } = parts.meshes[node.mesh!]!;
      expect(primitives).toHaveLength(1);
      expect(hull).toContain(parts.materials[primitives[0]!.material]!.name);
    }
  });
});

it("a material-less scene still builds the flash and ring sprites", () => {
  const scene = makeScene();
  const fx = new ExplosionFx(scene, DEFAULT_JUICE_SETTINGS.explosions, { enabled: false, budgetMultiplier: 0, maxEmitterCapacity: 0 });
  expect((scene.getMeshByName("fx.explosion.flash.0")!.material as StandardMaterial).opacityTexture).toBeTruthy();
  fx.dispose();
});
