import { MultiMaterial, type Material, type Mesh, type TransformNode } from "@babylonjs/core";
import type { RenderRecipe } from "@space-arena/shared";
import type { AssetRegistry } from "../core/AssetRegistry.js";

/** A paint clone's slot keeps the source name as a prefix (`HULL_SKIN.cosmetic…`). */
export function materialNamed(hull: Mesh, name: string): Material | null {
  const material = hull.material;
  const slots = material instanceof MultiMaterial ? material.subMaterials : [material];
  return slots.find((slot) => slot && (slot.name === name || slot.name.startsWith(`${name}.`))) ?? null;
}

/**
 * The hull's landing gear, legs down, or null when it has none or the file is
 * missing. The gear model is geometry in the hull's own space and is painted
 * from the hull's own texture sheet, so the caller lends it a hull material.
 */
export async function loadLandingGear(assets: AssetRegistry, render: RenderRecipe): Promise<Mesh | null> {
  if (!render.landingGear) return null;
  const { modelScale, modelRotationY } = render;
  const master = await assets.ensureModel({
    recipe: render.recipe,
    model: render.landingGear,
    ...(modelScale === undefined ? {} : { modelScale }),
    ...(modelRotationY === undefined ? {} : { modelRotationY }),
  });
  return master && "getTotalVertices" in master ? (master as Mesh) : null;
}

/** Hang a copy of `gear` under `hull`'s parent, wearing the hull's paint (or `material`, for a silhouette). */
export function hangLandingGear(gear: Mesh, hull: Mesh, parent: TransformNode, material?: Material): Mesh {
  const legs = gear.clone(`landingGear.${hull.name}`, parent, true);
  legs.position.setAll(0);
  legs.isPickable = false;
  legs.material = material ?? materialNamed(hull, gear.material?.name ?? "") ?? gear.material;
  legs.setEnabled(true);
  return legs;
}
