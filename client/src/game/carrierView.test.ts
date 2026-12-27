import { FreeCamera, MeshBuilder, NullEngine, PBRMaterial, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { deckPose, newDeckPose, type ConfigService, type GamemodeCarriers } from "@space-arena/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetRegistry } from "../core/AssetRegistry.js";
import { CarrierViews } from "./carrierView.js";

const RULES: GamemodeCarriers = { props: ["prop.a", "prop.b"], orbitRadius: 90, y: -5, lapSec: 240, startAngle: 1, pads: [{ x: 0, y: 2.8, z: 0 }] };
const nozzles = [{ pos: [0, 0, -58] as [number, number, number], radius: 2, length: 20 }];
const configs = {
  get: (_type: string, id: string) => ({ id, render: { recipe: "model.static", model: `${id}.glb`, exhaust: { preset: "ion", nozzles } } }),
} as unknown as ConfigService;

describe("CarrierViews", () => {
  const scene = new Scene(new NullEngine());
  scene.activeCamera = new FreeCamera("cam", Vector3.Zero(), scene);
  const parent = new TransformNode("arena", scene);
  const assets = {
    ensureModel: vi.fn(async () => ({
      instantiateHierarchy: (node: TransformNode) => {
        const model = new TransformNode("model", scene);
        model.parent = node;
        for (const name of ["ARENA_KIT", "ARENA_HALL"]) {
          const mesh = MeshBuilder.CreateBox(name, {}, scene);
          mesh.material = new PBRMaterial(name, scene);
          mesh.parent = model;
        }
        return model;
      },
    })),
  } as unknown as Pick<AssetRegistry, "ensureModel">;
  const make = (enabled = true) => new CarrierViews(scene, assets, configs, RULES, parent, { enabled, budgetMultiplier: 1, maxEmitterCapacity: 200 });
  const node = (team: number) => scene.getTransformNodeByName(`carrier.${team}`)!;
  let views: CarrierViews | null = null;
  afterEach(() => {
    views?.dispose();
    views = null;
  });

  it("puts each carrier where match time says, turned so its hangar looks at the middle", () => {
    views = make();
    views.sync(50);
    for (const team of [0, 1]) {
      const deck = deckPose(RULES, team, 50, newDeckPose());
      expect(node(team).position.asArray()).toEqual([deck.x, deck.y, deck.z]);
      node(team).computeWorldMatrix(true);
      const out = Vector3.TransformNormal(new Vector3(0, 0, 1), node(team).getWorldMatrix());
      expect(out.x).toBeCloseTo(-deck.x / RULES.orbitRadius, 5);
      expect(out.z).toBeCloseTo(-deck.z / RULES.orbitRadius, 5);
      expect(views.deckOf(team)).toEqual(deck);
    }
    expect(views.deckOf(2)).toBeNull();
  });

  it("draws the hangar in its own baked light, and only the hangar", async () => {
    views = make();
    await Promise.resolve();
    const lit = node(0).getChildMeshes().filter((mesh) => mesh.material instanceof PBRMaterial).map((mesh) => [mesh.name, (mesh.material as PBRMaterial).unlit]);
    expect(lit).toEqual([["ARENA_KIT", false], ["ARENA_HALL", true]]);
  });

  it("burns its engines astern, unless the tier draws no particles", () => {
    views = make();
    views.sync(0, 100);
    const flame = scene.meshes.find((mesh) => mesh.name.startsWith("plume.carrier.0"))!;
    expect(flame.isEnabled()).toBe(true);
    flame.computeWorldMatrix(true);
    node(0).computeWorldMatrix(true);
    // The bow is +x, so the engines are at −x.
    const at = Vector3.TransformCoordinates(flame.absolutePosition, node(0).getWorldMatrix().clone().invert());
    expect(at.x).toBeCloseTo(-58, 3);
    views.dispose();
    views = make(false);
    expect(scene.meshes.some((mesh) => mesh.name.startsWith("plume."))).toBe(false);
  });

  it("leaves nothing behind, even when the match ends before the model arrives", async () => {
    make().dispose();
    await Promise.resolve();
    expect(scene.transformNodes.filter((n) => n.name.startsWith("carrier"))).toHaveLength(0);
    expect(scene.meshes).toHaveLength(0);
  });

  it("blows up the one it is told to, once", async () => {
    const views = make();
    await vi.waitFor(() => expect(scene.meshes.filter((mesh) => mesh.name === "ARENA_KIT").length).toBeGreaterThan(1));
    const onBlast = vi.fn();
    await import("./juice/CarrierBlast.js");
    await new Promise((resolve) => setTimeout(resolve));
    views.sync(1);
    views.blowUp(1, 0.2, onBlast);
    views.blowUp(0, 0.2, onBlast);
    await vi.waitFor(() => {
      views.sync(1, 50);
      expect(onBlast).toHaveBeenCalledWith(expect.anything(), 1);
    });
    const [at] = onBlast.mock.calls.find(([, size]) => size === 1)!;
    const deck = deckPose(RULES, 1, 1, newDeckPose());
    expect(Math.hypot(at.x - deck.x, at.z - deck.z)).toBeLessThan(0.01);
    views.dispose();
    expect(scene.getMeshByName("fx.carrier.ring")).toBeNull();
  });
});
