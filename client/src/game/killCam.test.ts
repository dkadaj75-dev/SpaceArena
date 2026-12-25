import { describe, expect, it } from "vitest";
import { KILL_CAM_LEAD_SEC, KILL_CAM_SEC, type ShipSnapshot, type SimEvent, type Snapshot, type StaticWorld } from "@space-arena/shared";
import type { TacticalCamera } from "./TacticalCamera.js";
import { KillCam, killCamPose, openWay } from "./killCam.js";

type Point = { x: number; y: number; z: number };
const PILOT = 1;
const KILLER = 2;

const ship = (id: number, x: number, heading = 0): ShipSnapshot =>
  ({ id, team: id, pos: { x, y: 0, z: 0 }, heading, pitch: 0, up: { x: 0, y: 1, z: 0 } }) as ShipSnapshot;
const snapshot = (...ships: ShipSnapshot[]): Snapshot => ({ ships, asteroids: [], phase: "live" }) as unknown as Snapshot;
const death = (killerId: number | null): SimEvent => ({ type: "entityDestroyed", entityId: PILOT, killerId, isAsteroid: false });
const wall = (t: number): Pick<StaticWorld, "raycast"> => ({ raycast: () => ({ t }) as never });

function rig(walls: Pick<StaticWorld, "raycast"> | null = null) {
  const shots: (Point | null)[] = [];
  const cuts: (number | null)[] = [];
  const camera = {
    camera: { globalPosition: { x: 5, y: 6, z: 7 } },
    setCinematicShot: (eye: Point | null) => void shots.push(eye && { ...eye }),
  } as unknown as TacticalCamera;
  const cam = new KillCam({ camera, playerId: PILOT, walls, hullOf: () => ({ radius: 3, middle: { x: 0, y: 0, z: 0 } }), onShot: (id) => void cuts.push(id) });
  /** Let `sec` pass with these ships in the arena. */
  const run = (sec: number, ...ships: ShipSnapshot[]): void => {
    const cur = snapshot(...ships);
    for (let t = 0; t < sec - 1e-9; t += 0.05) cam.update(cur, cur, 1, 50, 16 / 9);
  };
  return { cam, shots, cuts, run };
}

describe("the kill cam", () => {
  it("shows the wreck, then the killer until the pilot flies again", () => {
    const { cam, shots, cuts, run } = rig();
    cam.consumeEvents([death(KILLER)]);
    expect(cam.wreckEye).toEqual({ x: 5, y: 6, z: 7 });
    run(KILL_CAM_LEAD_SEC - 0.1, ship(KILLER, 40));
    expect([shots.length, cam.playing, cam.filming]).toEqual([0, true, false]);
    run(KILL_CAM_SEC, ship(KILLER, 40));
    expect([cam.playing, cam.filming]).toEqual([true, true]);
    const eye = shots.at(-1)!;
    const away = Math.hypot(eye.x - 40, eye.y, eye.z);
    expect(away).toBeGreaterThan(3); // outside the ship
    expect(away).toBeLessThan(9); // and close up
    run(0.3, ship(KILLER, 40));
    expect(cam.playing).toBe(false);
    run(0.1, ship(KILLER, 40), ship(PILOT, 0));
    expect(shots.at(-1)).toBeNull();
    expect([cam.deadSec, cam.filming, cuts]).toEqual([null, false, [KILLER, null]]);
  });

  it("waits for the pilot's ship to leave before it takes a ship for their return", () => {
    const { cam, run } = rig();
    cam.consumeEvents([death(KILLER)]);
    run(0.2, ship(KILLER, 40), ship(PILOT, 0));
    run(KILL_CAM_LEAD_SEC, ship(KILLER, 40));
    expect(cam.filming).toBe(true);
  });

  it.each([["nobody", null], ["the pilot", PILOT]])("films nobody when %s is to blame", (_, killer) => {
    const { cam, shots, run } = rig();
    cam.consumeEvents([death(killer)]);
    run(KILL_CAM_LEAD_SEC + 1, ship(KILLER, 40));
    expect([shots.length, cam.playing]).toEqual([0, false]);
    expect(cam.deadSec).toBeGreaterThan(1);
  });

  it("films nobody when the killer went down as well, and holds its picture when they do later", () => {
    const gone = rig();
    gone.cam.consumeEvents([death(KILLER)]);
    gone.run(KILL_CAM_LEAD_SEC + 0.5);
    expect([gone.shots.length, gone.cam.playing]).toEqual([0, false]);
    const later = rig();
    later.cam.consumeEvents([death(KILLER)]);
    later.run(KILL_CAM_LEAD_SEC + 1, ship(KILLER, 40));
    later.run(1);
    expect(later.shots.at(-1)!.x).toBeGreaterThan(38);
  });

  it("comes closer rather than look through a wall", () => {
    const free = rig();
    const walled = rig(wall(0.5));
    for (const { cam, run } of [free, walled]) {
      cam.consumeEvents([death(KILLER)]);
      run(KILL_CAM_LEAD_SEC + 1, ship(KILLER, 40));
    }
    const distance = ({ shots }: typeof free): number => Math.hypot(shots.at(-1)!.x - 41, shots.at(-1)!.z);
    expect(distance(walled)).toBeLessThan(distance(free) * 0.6);
  });

  it("finds rocks in the way", () => {
    const rock = { pos: { x: 10, y: 0, z: 0 }, radius: 2 } as Snapshot["asteroids"][number];
    expect(openWay({ x: 0, y: 0, z: 0 }, { x: 20, y: 0, z: 0 }, [rock], null)).toBeCloseTo(0.4);
    expect(openWay({ x: 0, y: 0, z: 0 }, { x: 0, y: 20, z: 0 }, [rock], null)).toBe(1);
  });

  it("closes in on the front of the ship, and stands back for a tall screen", () => {
    const pose = () => ({ eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: 0 });
    const from = killCamPose({ x: 0, y: 0, z: 0 }, 0, 3, 1, 1, 0, pose());
    const to = killCamPose({ x: 0, y: 0, z: 0 }, 0, 3, 1, 1, KILL_CAM_SEC, pose());
    const tall = killCamPose({ x: 0, y: 0, z: 0 }, 0, 3, 1, 2.5, KILL_CAM_SEC, pose());
    const off = ({ eye }: { eye: Point }): number => Math.abs(Math.atan2(eye.z, eye.x));
    expect(off(to)).toBeLessThan(off(from));
    expect(Math.hypot(to.eye.x, to.eye.z)).toBeLessThan(Math.hypot(from.eye.x, from.eye.z));
    expect(Math.hypot(tall.eye.x, tall.eye.z)).toBeCloseTo(2.5 * Math.hypot(to.eye.x, to.eye.z));
  });
});
