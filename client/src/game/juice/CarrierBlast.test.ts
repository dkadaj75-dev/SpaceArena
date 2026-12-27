import { Mesh, MeshBuilder, NullEngine, FreeCamera, PBRMaterial, Scene, TransformNode, Vector3 } from "@babylonjs/core";
import { describe, expect, it, vi } from "vitest";
import { CarrierBlast, pieceAt } from "./CarrierBlast.js";

const QUALITY = { enabled: true, budgetMultiplier: 1, maxEmitterCapacity: 200 };

describe("the end of a carrier", () => {
  const scene = new Scene(new NullEngine());
  scene.activeCamera = new FreeCamera("cam", Vector3.Zero(), scene);

  function rig() {
    const node = new TransformNode("carrier", scene);
    node.position.set(100, 20, -30);
    const hull = MeshBuilder.CreateGround("ARENA_KIT", { width: 120, height: 20, subdivisions: 24 }, scene);
    hull.material = new PBRMaterial("kit", scene);
    hull.parent = node;
    node.computeWorldMatrix(true);
    const blasts: [Vector3, number][] = [];
    const blast = new CarrierBlast(scene, node, 2, QUALITY, (at, size) => void blasts.push([at, size]));
    const pieces = () => node.getChildren().filter((child) => child.name.startsWith("carrier.piece")) as TransformNode[];
    const run = (sec: number) => { for (let t = 0; t < sec - 1e-9; t += 0.05) blast.update(50); };
    return { node, hull, blast, blasts, pieces, run };
  }

  it("burns whole first, then comes apart in pieces that hold every triangle and drift away from each other", () => {
    const { hull, blasts, pieces, run, blast } = rig();
    run(1.9);
    expect(hull.isEnabled()).toBe(true);
    expect(pieces().some((piece) => piece.isEnabled())).toBe(false);
    expect(blasts.length).toBeGreaterThan(5);
    expect(blasts.every(([at, size]) => size < 1 && Math.abs(at.x - 100) < 62)).toBe(true);
    run(0.2);
    expect(hull.isEnabled()).toBe(false);
    expect(blasts.at(-1)![1]).toBe(1);
    const parts = pieces().flatMap((piece) => piece.getChildMeshes().filter((mesh) => mesh.name.endsWith("ARENA_KIT")));
    expect(parts).toHaveLength(4);
    expect(parts.every((part) => part.isEnabled())).toBe(true);
    expect(parts.reduce((sum, part) => sum + part.getTotalIndices(), 0)).toBe(hull.getTotalIndices());
    const spread = () => pieces()[3]!.position.x - pieces()[0]!.position.x;
    const before = spread();
    run(2);
    expect(spread()).toBeGreaterThan(before + 20);
    blast.dispose();
  });

  it("starts each piece exactly where it was on the ship", () => {
    const { hull, pieces, blast } = rig();
    const box = hull.getHierarchyBoundingVectors();
    const parts = pieces().flatMap((piece) => piece.getChildMeshes().filter((mesh) => mesh.name.endsWith("ARENA_KIT"))) as Mesh[];
    const corners = parts.map((part) => { part.computeWorldMatrix(true); part.refreshBoundingInfo(); return part.getBoundingInfo().boundingBox; });
    expect(Math.min(...corners.map(({ minimumWorld }) => minimumWorld.x))).toBeCloseTo(box.min.x, 3);
    expect(Math.max(...corners.map(({ maximumWorld }) => maximumWorld.x))).toBeCloseTo(box.max.x, 3);
    blast.dispose();
  });

  it("leaves nothing behind", () => {
    const node = new TransformNode("before", scene);
    const count = () => [scene.meshes.length, scene.materials.length, scene.particleSystems.length, scene.transformNodes.length];
    node.dispose();
    const hollow = vi.fn();
    const carrier = new TransformNode("carrier", scene);
    const was = count();
    const blast = new CarrierBlast(scene, carrier, 0.5, QUALITY, hollow);
    for (let i = 0; i < 40; i++) blast.update(50);
    blast.dispose();
    expect(count()).toEqual(was);
    expect(hollow).toHaveBeenCalled();
  });

  it("tears unevenly, but in order from stern to bow", () => {
    expect([-60, -15, 17, 60].map((x) => pieceAt(x, 0, 0))).toEqual([0, 1, 2, 3]);
    expect(new Set([-8, 0, 8].flatMap((z) => [0, 4, 9].map((y) => pieceAt(1, y, z)))).size).toBe(2);
  });
});
