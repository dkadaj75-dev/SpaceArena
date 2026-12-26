import { Color3, InstancedMesh, Mesh, Scene, type AbstractMesh } from "@babylonjs/core";
import type { ArenaRender } from "@space-arena/shared";

/** What has asked for the haze. The scene tells of a new mesh a moment late, by when it may already have. */
const hazy = new WeakSet<AbstractMesh>();

/**
 * The air of a place that has any: the scene's fog, but only over what is far and
 * solid. Everything else (the sky, flames, shots, markers) glows or is drawn on
 * top of the picture, and would turn into brown squares; the ground and the hulls
 * ask for theirs with {@link takeHaze}. Returns what clears it again.
 */
export function layHaze(scene: Scene, haze: NonNullable<ArenaRender["haze"]>): () => void {
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogColor = Color3.FromHexString(haze.color);
  scene.fogDensity = 1 / haze.reach;
  const sort = (mesh: AbstractMesh): void => void (mesh.applyFog = hazy.has(mesh));
  scene.meshes.forEach(sort);
  const added = scene.onNewMeshAddedObservable.add(sort);
  return () => {
    scene.onNewMeshAddedObservable.remove(added);
    scene.fogMode = Scene.FOGMODE_NONE;
  };
}

/** Let the haze, if there is any, lie over this mesh: over whatever it is a copy of, and its simpler versions. */
export function takeHaze(mesh: AbstractMesh): void {
  const source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
  const levels = source instanceof Mesh ? source.getLODLevels().map((level) => level.mesh) : [];
  for (const each of [source, ...levels]) {
    if (!each) continue;
    hazy.add(each);
    each.applyFog = true;
  }
}
