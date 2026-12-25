import { Mesh, MeshBuilder, NullEngine, Quaternion, Scene, TransformNode, VertexBuffer } from "@babylonjs/core";
import type { ShipSnapshot } from "@space-arena/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ViewManager } from "../EntityView.js";
import { legTriangles, Takeoff, type TakeoffPose } from "./Takeoff.js";

const DECK = 5.2;
const PAD = 8;
/** Three posts under a hull: the feet are 0.55 below its middle. */
const POSTS = [[0, 0.7], [-0.2, -0.2], [0.2, -0.2]] as const;
const FOOT = 0.55;

let engine: NullEngine;
let scene: Scene;
let node: TransformNode;
let view: Pick<ViewManager, "drawn" | "staged">;
let takeoff: Takeoff;

function newGear(): Mesh {
  const posts = POSTS.map(([x, z]) => {
    const post = MeshBuilder.CreateBox("post", { width: 0.05, depth: 0.05, height: 0.3 }, scene);
    post.position.set(x, 0.15 - FOOT, z);
    return post;
  });
  return Mesh.MergeMeshes(posts, true)!;
}

beforeEach(async () => {
  engine = new NullEngine();
  scene = new Scene(engine);
  node = new TransformNode("ship", scene);
  const hull = MeshBuilder.CreateBox("hull", { width: 2.3, height: 0.8, depth: 3 }, scene);
  view = { drawn: () => ({ node, hull }), staged: null };
  takeoff = new Takeoff(scene, view, Promise.resolve(newGear()), { enabled: true, budgetMultiplier: 1 } as never, () => DECK);
  await Promise.resolve();
});
afterEach(() => {
  takeoff.dispose();
  engine.dispose();
});

const ship = { id: 7, pos: { x: 0, y: PAD, z: 0 }, heading: Math.PI / 2 } as ShipSnapshot;
/** What the view does with every frame before the film has its say. */
const pose = (at: TakeoffPose, dt = 0.05): void => {
  node.position.set(0, PAD + (view.staged?.lift ?? 0), 0);
  node.rotationQuaternion = view.staged?.tilt.clone() ?? Quaternion.Identity();
  takeoff.update(dt, ship, at);
};
const legs = () => scene.transformNodes.filter((knee) => knee.name.startsWith("takeoff.leg"));
const lowest = (): number => {
  let y = Infinity;
  for (const knee of legs()) {
    const mesh = knee.getChildMeshes()[0] as Mesh;
    const world = mesh.computeWorldMatrix(true);
    const points = mesh.getVerticesData(VertexBuffer.PositionKind, true)!;
    for (const i of mesh.getIndices()!) {
      y = Math.min(y, points[i * 3]! * world.m[1]! + points[i * 3 + 1]! * world.m[5]! + points[i * 3 + 2]! * world.m[9]! + world.m[13]!);
    }
  }
  return y;
};

describe("Takeoff", () => {
  it("cuts the gear into a nose leg and a main leg on either side", () => {
    const gear = newGear();
    const parts = legTriangles(gear.getVerticesData(VertexBuffer.PositionKind)!, gear.getIndices()!);
    expect(parts.map((leg) => leg.length)).toEqual([36, 36, 36]);
    expect(new Set(parts[0]).size + new Set(parts[1]).size + new Set(parts[2]).size).toBe(gear.getTotalVertices());
  });

  it("stands the ship on the deck, and keeps its feet there until the legs carry nothing", () => {
    pose({ rise: 0, gear: 0 });
    expect(legs()).toHaveLength(3);
    expect(node.position.y).toBeLessThan(DECK + FOOT);
    expect(lowest()).toBeCloseTo(DECK, 3);
    pose({ rise: 0.05, gear: 0 });
    expect(lowest()).toBeCloseTo(DECK, 2);
    pose({ rise: 0.3, gear: 0 });
    expect(lowest()).toBeGreaterThan(DECK + 0.2);
  });

  it("rises without a jump and ends level on the launch pad, with the legs gone", () => {
    let before = -Infinity;
    const rises: number[] = [];
    for (let k = 0; k <= 60; k++) {
      pose({ rise: k / 60, gear: k / 60 });
      if (k > 0) rises.push(node.position.y - before);
      before = node.position.y;
    }
    expect(Math.min(...rises)).toBeGreaterThan(-0.01);
    expect(Math.max(...rises)).toBeLessThan(0.09);
    expect(node.position.y).toBeCloseTo(PAD, 5);
    expect(Math.abs(node.rotationQuaternion!.w)).toBeCloseTo(1, 6);
    expect(legs().some((knee) => knee.isEnabled())).toBe(false);
  });

  it("folds one leg after the other, up into the hull", () => {
    pose({ rise: 0.5, gear: 0.4 });
    const folds = legs().map((knee) => Math.abs(knee.rotation.x));
    expect(folds[1]!).toBeGreaterThan(folds[2]!);
    expect(folds[2]!).toBeGreaterThan(folds[0]!);
    pose({ rise: 0.5, gear: 0.95 });
    expect(node.position.y - lowest()).toBeLessThan(FOOT - 0.1);
  });

  it("runs the engines up for the hover, and gives them back when the ship goes", () => {
    pose({ rise: 0, gear: 0 });
    const standing = view.staged!.throttle;
    pose({ rise: 0.8, gear: 1 });
    expect(view.staged!.id).toBe(7);
    expect(view.staged!.throttle).toBeGreaterThan(standing);
    takeoff.leave();
    expect(view.staged).toBeNull();
    pose({ rise: 1, gear: 1 });
    expect(view.staged).toBeNull();
    expect(node.position.y).toBe(PAD);
  });

  it("waits for a gear that is still loading, and flies without one that never came", async () => {
    let arrive!: (gear: Mesh | null) => void;
    takeoff.dispose();
    takeoff = new Takeoff(scene, view, new Promise((resolve) => (arrive = resolve)), { enabled: false, budgetMultiplier: 0 } as never, () => null);
    pose({ rise: 0, gear: 0 });
    expect(legs()).toHaveLength(0);
    expect(node.position.y).toBeLessThan(PAD - 1);
    arrive(newGear());
    await Promise.resolve();
    pose({ rise: 0, gear: 0 });
    expect(legs()).toHaveLength(3);
  });

  it("leaves nothing behind", () => {
    pose({ rise: 0.4, gear: 0.4 });
    takeoff.dispose();
    expect(view.staged).toBeNull();
    const left = [...scene.meshes, ...scene.transformNodes, ...scene.lights, ...scene.particleSystems, ...scene.materials];
    expect(left.filter(({ name }) => /takeoff|landingGear/.test(name))).toEqual([]);
  });
});
