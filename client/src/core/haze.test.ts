import { MeshBuilder, NullEngine, Scene } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { layHaze, takeHaze } from "./haze.js";

describe("haze", () => {
  let engine: NullEngine;
  let scene: Scene;
  /** The scene tells of a new mesh only once whoever made it is done. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  const box = (name: string) => MeshBuilder.CreateBox(name, {}, scene);
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => engine.dispose());

  it("lies only over what asks for it: the sky, flames and markers stay as they are", async () => {
    const sky = box("sky");
    const clear = layHaze(scene, { color: "#b08a66", reach: 500 });
    const flame = box("flame");
    const ground = box("ground");
    takeHaze(ground);
    await settled();
    expect([sky.applyFog, flame.applyFog, ground.applyFog]).toEqual([false, false, true]);
    expect(scene.fogMode).toBe(Scene.FOGMODE_EXP2);
    clear();
    expect(scene.fogMode).toBe(Scene.FOGMODE_NONE);
    expect(box("later").applyFog).toBe(true);
  });

  it("covers a copy by way of what it was copied from, simpler versions included", () => {
    layHaze(scene, { color: "#b08a66", reach: 500 });
    const hull = box("hull");
    const far = box("hull.far");
    hull.addLODLevel(100, far);
    takeHaze(hull.createInstance("ship"));
    expect([hull.applyFog, far.applyFog]).toEqual([true, true]);
  });

  it("remembers what asked for it before there was any", async () => {
    const hull = box("hull");
    takeHaze(hull);
    layHaze(scene, { color: "#b08a66", reach: 500 });
    await settled();
    expect(hull.applyFog).toBe(true);
  });
});
