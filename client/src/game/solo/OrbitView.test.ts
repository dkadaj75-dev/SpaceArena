import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Vector3 } from "@babylonjs/core";
import { ORBIT_WORLD, tutorialSchema, type MissionOrbit, type OrbitSide } from "@space-arena/shared";
import { describe, expect, it } from "vitest";
import { BODIES, direction, flicker, orbitPose, SIDES } from "./OrbitView.js";

const MOON_RADIUS_KM = BODIES.moon.radius;

function root(): string {
  let dir = process.cwd();
  while (!existsSync(path.join(dir, "content", "manifest.json"))) dir = path.dirname(dir);
  return dir;
}
const read = (file: string): string => readFileSync(path.join(root(), file), "utf8");
const shots = ["solo", "solo-mars", "solo-europa"].map((id) => tutorialSchema.parse(JSON.parse(read(`content/tutorials/${id}.json`))).steps.flatMap((step) => step.orbit ?? []));

describe("OrbitView", () => {
  it("looks where it is told, level with the ground or with the Moon's north", () => {
    const orbit: MissionOrbit = {
      side: "near-side", from: { lon: 0, lat: -40, km: 2000 }, to: { lon: 10, lat: -40, km: 1000 },
      lookAt: { lon: 0, lat: 0, km: 0 }, up: "north", fov: 40, fovTo: 20, exposure: 1,
    };
    const start = orbitPose(orbit, 0);
    expect(start.eye.length()).toBeCloseTo(MOON_RADIUS_KM + 2000);
    expect(start.fov).toBeCloseTo((40 * Math.PI) / 180);
    const target = direction({ lon: 0, lat: 0 }).scale(MOON_RADIUS_KM);
    expect(Vector3.Dot(start.forward, target.subtract(start.eye).normalize())).toBeCloseTo(1);
    // North is up, so east is to the right, as on a map.
    expect(start.up.z).toBeGreaterThan(0);
    expect(start.right.y).toBeCloseTo(1);
    const level = orbitPose({ ...orbit, up: "horizon" }, 1);
    expect(level.eye.length()).toBeCloseTo(MOON_RADIUS_KM + 1000);
    expect(level.fov).toBeCloseTo((20 * Math.PI) / 180);
    expect(Vector3.Dot(level.up, target)).toBeGreaterThan(0);
    for (const { forward, right, up } of [start, level]) {
      expect(Vector3.Dot(forward, up)).toBeCloseTo(0);
      expect(Vector3.Dot(right, up)).toBeCloseTo(0);
    }
  });

  it("puts the lights out at once, and lets them back within four seconds", () => {
    expect(flicker([2], 1.9)).toBe(0);
    expect(flicker([2], 2.1)).toBeGreaterThan(0.8);
    expect(flicker([2], 5.5)).toBeLessThan(0.05);
    expect(flicker([2], 6.1)).toBe(0);
  });

  it("agrees with the tools that made the pictures about where they are and how they were lit", () => {
    for (const [name, file] of [["moon", "bake.py"], ["mars", "mars.py"], ["europa", "europa.py"]] as const) {
      const tool = read(`tools/moon-kit/${file}`);
      const { sun, heights } = BODIES[name];
      const pair = (constant: string): number[] => new RegExp(`^${constant} = \\(([-\\d.]+), ([-\\d.]+)\\)`, "m").exec(tool)!.slice(1).map(Number);
      expect(pair("SUN")).toEqual([sun.lon, sun.lat]);
      expect(pair("HEIGHTS")).toEqual([...heights]);
      for (const [side, { lon, lat, cap }] of Object.entries(SIDES)) {
        if (ORBIT_WORLD[side as OrbitSide] !== name) continue;
        const line = tool.split("\n").find((text) => text.includes(`"${side}": dict`))!;
        expect(/centre=\(([-\d.]+), ([-\d.]+)\), cap=([\d.]+)/.exec(line)!.slice(1).map(Number)).toEqual([lon, lat, cap]);
      }
    }
  });

  it("never sees past the edge of a picture in the shipped shots", () => {
    expect(shots.map((film) => film.length)).toEqual([3, 3, 3]);
    for (const orbit of shots.flat()) {
      const { cap, ...middle } = SIDES[orbit.side];
      const { radius } = BODIES[ORBIT_WORLD[orbit.side]];
      for (const t of [0, 0.5, 1]) {
        const { eye, forward, right, up, fov } = orbitPose(orbit, t);
        for (const x of [-1, -0.5, 0, 0.5, 1]) for (const y of [-0.78, -0.4, 0, 0.4, 0.78]) {
          const tall = Math.tan(fov / 2);
          const ray = forward.add(right.scale(x * tall * (16 / 9))).add(up.scale(y * tall)).normalize();
          const b = Vector3.Dot(eye, ray);
          const c = eye.lengthSquared() - radius ** 2;
          if (b * b < c) continue; // sky
          const hit = eye.add(ray.scale(-b - Math.sqrt(b * b - c))).normalize();
          const off = (Math.acos(Vector3.Dot(hit, direction(middle))) * 180) / Math.PI;
          expect(off, `${orbit.side} at ${t}, ${x} ${y}`).toBeLessThan(cap + 0.5);
        }
      }
    }
  });
});
