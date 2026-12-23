import { MeshBuilder, MultiMaterial, NullEngine, Scene, StandardMaterial, TransformNode, Vector3, type Mesh } from "@babylonjs/core";
import type { RenderRecipe } from "@space-arena/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetRegistry } from "../core/AssetRegistry.js";
import { hangLandingGear, loadLandingGear, materialNamed } from "./landingGear.js";

let engine: NullEngine;
let scene: Scene;
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
});
afterEach(() => engine.dispose());

const box = (name: string, material?: string): Mesh => {
  const mesh = MeshBuilder.CreateBox(name, {}, scene);
  if (material) mesh.material = new StandardMaterial(material, scene);
  return mesh;
};

describe("landing gear", () => {
  it("finds a hull's material by name, in any slot, painted or not", () => {
    const hull = box("hull");
    expect(materialNamed(hull, "HULL_SKIN")).toBeNull();
    const slots = new MultiMaterial("slots", scene);
    const skin = new StandardMaterial("HULL_SKIN.cosmetic.red", scene);
    slots.subMaterials.push(new StandardMaterial("HULL_SKINNED", scene), skin);
    hull.material = slots;
    expect(materialNamed(hull, "HULL_SKIN")).toBe(skin);
  });

  it("loads the gear at the hull's own scale, and only for a hull that has some", async () => {
    const gear = box("gear");
    const ensureModel = vi.fn(async () => gear);
    const assets = { ensureModel } as unknown as AssetRegistry;
    const render = { recipe: "r", model: "ships/a.glb", modelScale: 2 } as unknown as RenderRecipe;
    expect(await loadLandingGear(assets, render)).toBeNull();
    expect(ensureModel).not.toHaveBeenCalled();
    expect(await loadLandingGear(assets, { ...render, landingGear: "ships/a_gear.glb" })).toBe(gear);
    expect(ensureModel).toHaveBeenCalledWith({ recipe: "r", model: "ships/a_gear.glb", modelScale: 2 });
  });

  it("hangs a copy under the hull in the hull's paint, or in the one it is given", () => {
    const parent = new TransformNode("ship", scene);
    const hull = box("hull", "HULL_SKIN.cosmetic.red");
    const gear = box("gear", "HULL_SKIN");
    gear.setEnabled(false);
    gear.position = new Vector3(9, 9, 9);

    const legs = hangLandingGear(gear, hull, parent);
    expect(legs).not.toBe(gear);
    expect(legs.parent).toBe(parent);
    expect(legs.position.length()).toBe(0);
    expect(legs.isEnabled()).toBe(true);
    expect(legs.material).toBe(hull.material);

    const silhouette = new StandardMaterial("locked", scene);
    expect(hangLandingGear(gear, hull, parent, silhouette).material).toBe(silhouette);
  });
});
