import { FreeCamera, NullEngine, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "vitest";
import { EnginePlumes, plumeOutput, plumeSteps } from "./EnginePlume.js";

describe("engine plume", () => {
  it("grows and brightens with throttle, and boost goes past full throttle", () => {
    const idle = plumeOutput(0, 0);
    const half = plumeOutput(0.5, 0);
    const full = plumeOutput(1, 0);
    const boost = plumeOutput(1, 1);
    expect(half.length).toBeGreaterThan(idle.length);
    expect(full.length).toBeCloseTo(1, 6);
    expect(full.brightness).toBeCloseTo(1, 6);
    expect(boost.length).toBeCloseTo(1.55, 6);
    expect(boost.brightness).toBeGreaterThan(full.brightness);
    expect(plumeOutput(9, 9)).toEqual(boost);
  });

  it("spends fewer samples on lower tiers and distant ships, never too few to read", () => {
    expect(plumeSteps(0.35, 10)).toBeLessThan(plumeSteps(1, 10));
    expect(plumeSteps(1, 40)).toBeLessThan(plumeSteps(1, 10));
    expect(plumeSteps(1, 100)).toBe(8);
    expect(plumeSteps(0, 40)).toBeGreaterThanOrEqual(8);
    // The shader's loop is unrolled to 40.
    expect(plumeSteps(5, 0)).toBeLessThanOrEqual(40);
  });

  it("lights every nozzle under power and none when parked or culled", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    scene.activeCamera = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
    const ship = new TransformNode("ship", scene);
    const nozzles = [-1, 1].map((x) => ({ pos: [x, 0, -2] as [number, number, number], radius: 0.2, length: 2 }));
    const plumes = new EnginePlumes(scene, ship, { preset: "ion", nozzles }, 1);
    plumes.update(0, 0, 16, true);
    expect(plumes.litCount).toBe(0);
    plumes.update(1, 0, 100, true);
    expect(plumes.litCount).toBe(2);
    plumes.update(1, 0, 16, false);
    expect(plumes.litCount).toBe(0);
    plumes.dispose();
    expect(scene.meshes).toHaveLength(0);
    scene.dispose();
    engine.dispose();
  });
});
