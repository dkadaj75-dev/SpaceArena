/**
 * Map surface audit (`npm run validate:terrain`, or with an arena's name to do one).
 *
 * Flies rays through the space ships can reach and checks what they meet:
 *
 *  - a ray that leaves the arena sideways or downward, or that meets a drawn
 *    surface from behind, found a hole: the player sees sky through the map;
 *  - a drawn surface with nothing solid at it can be flown through;
 *  - a solid surface well short of anything drawn is an invisible wall.
 *
 * Reads only committed content, and is seeded, so a run is repeatable.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { arenaSchema, propSchema, type PropConfig } from "@space-arena/shared";
import { StaticWorld } from "../../shared/src/collision/staticWorld.js";
import { TriangleBvh, type Point3 } from "../../shared/src/collision/bvh.js";

const CONTENT = fileURLToPath(new URL("../../content/", import.meta.url));
const RAYS = 60_000;
/**
 * Lunar Rift is walled: only a ray that clears its rim may see the sky. Station
 * 33 lies open under it, so there a ray has to point down to be owed a ground,
 * and what stands outside the bounds is a view nobody can reach.
 */
const MAPS = {
  "lunar-rift": { rim: 77, wander: 72, open: false, limits: { hole: 0.0005, through: 0.004, phantom: 0.02 } },
  // Full of cables, masts and struts too thin to be worth stopping a ship.
  "station-33": { rim: 200, wander: 110, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "conamara": { rim: 170, wander: 90, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "conamara-bastion": { rim: 170, wander: 90, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "conamara-skies": { rim: 170, wander: 90, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "valles-bastion": { rim: 200, wander: 110, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "valles-skies": { rim: 200, wander: 110, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
  "valles-marineris": { rim: 200, wander: 110, open: true, limits: { hole: 0.001, through: 0.006, phantom: 0.02 } },
};
const name = process.argv.slice(2).find((arg) => arg in MAPS) as keyof typeof MAPS | undefined;
if (!name) {
  const run = (map: string): Promise<number> => new Promise((done) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), map, ...process.argv.slice(2)]);
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (said += part));
    child.on("close", (code) => {
      console.log(`${map}\n${said}`);
      done(code ?? 1);
    });
  });
  process.exit(Math.max(...(await Promise.all(Object.keys(MAPS).map(run)))));
}
/** `limits` is the share of rays allowed to find each fault. Slivers between crossing parts are normal; openings are not. */
const { rim: RIM, wander: WANDER, open: OPEN, limits: LIMITS } = MAPS[name];
/** Downward slope past which a ray from an open map must meet something. */
const OWED = -0.16;
/** How far apart, across the surface, drawn and solid may be before it matters. */
const THROUGH = 2, PHANTOM = 2.6;

const readJson = (file: string): unknown => JSON.parse(readFileSync(path.join(CONTENT, file), "utf8"));
const arena = arenaSchema.parse(readJson(`arenas/${name}.json`));
const placements = arena.propPlacements ?? [];
const props = new Map<string, PropConfig>();
for (const { propId } of placements) {
  if (!props.has(propId)) props.set(propId, propSchema.parse(readJson(`props/${propId.replace("prop.", "")}.json`)));
}

interface Gltf {
  accessors: { bufferView: number; count: number; componentType: number }[];
  bufferViews: { byteOffset?: number; byteStride?: number }[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[];
}

function readTriangles(file: string): { positions: number[]; indices: number[] } {
  const bytes = readFileSync(path.join(CONTENT, file));
  const jsonLength = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Gltf;
  const bin = 28 + jsonLength;
  const positions: number[] = [], indices: number[] = [];
  for (const primitive of gltf.meshes.flatMap((mesh) => mesh.primitives)) {
    const base = positions.length / 3;
    const pos = gltf.accessors[primitive.attributes.POSITION!]!, view = gltf.bufferViews[pos.bufferView]!;
    for (let i = 0; i < pos.count; i++) {
      const at = bin + (view.byteOffset ?? 0) + i * (view.byteStride ?? 12);
      positions.push(bytes.readFloatLE(at), bytes.readFloatLE(at + 4), bytes.readFloatLE(at + 8));
    }
    const idx = gltf.accessors[primitive.indices]!, start = bin + (gltf.bufferViews[idx.bufferView]!.byteOffset ?? 0);
    const wide = idx.componentType === 5125;
    for (let i = 0; i < idx.count; i++) indices.push(base + (wide ? bytes.readUInt32LE(start + i * 4) : bytes.readUInt16LE(start + i * 2)));
  }
  return { positions, indices };
}

/** Every drawn triangle of the map, in the world. */
function drawnWorld(): TriangleBvh {
  const positions: number[] = [], indices: number[] = [];
  for (const placement of placements) {
    const model = readTriangles((props.get(placement.propId)!.render as { model: string }).model);
    const base = positions.length / 3, yaw = placement.rotation?.y ?? 0, scale = placement.scale ?? 1;
    const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
    for (let i = 0; i < model.positions.length; i += 3) {
      const x = model.positions[i]!, y = model.positions[i + 1]!, z = model.positions[i + 2]!;
      positions.push(placement.position.x + x * c + z * s, (placement.position.y ?? 0) + y * scale, placement.position.z - x * s + z * c);
    }
    for (const i of model.indices) indices.push(base + i);
  }
  return new TriangleBvh({ positions: new Float32Array(positions), indices: new Uint32Array(indices) });
}

let seed = 20260101;
const random = (): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const direction = (): Point3 => {
  const y = random() * 2 - 1, a = random() * Math.PI * 2, r = Math.sqrt(1 - y * y);
  return { x: Math.cos(a) * r, y, z: Math.sin(a) * r };
};
const along = (p: Point3, d: Point3, t: number): Point3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });

const box = arena.bounds.shape === "box" ? arena.bounds : { width: 0, height: 0 };
/** Within reach of a ship. */
const within = (p: Point3): boolean => Math.abs(p.x) < box.width / 2 && Math.abs(p.z) < box.height / 2;
const drawn = drawnWorld();
const solid = new StaticWorld(placements, (id) => props.get(id));
const REACH = 1200;

/** Which way the triangle is drawn: glTF winding, as stored for the engine's left-handed world. */
function facing(tri: number, d: Point3): number {
  const { positions: p, indices: q } = drawn.mesh;
  const [a, b, c] = [0, 1, 2].map((k) => q[tri * 3 + k]! * 3) as [number, number, number];
  const ux = p[b]! - p[a]!, uy = p[b + 1]! - p[a + 1]!, uz = p[b + 2]! - p[a + 2]!;
  const vx = p[c]! - p[a]!, vy = p[c + 1]! - p[a + 1]!, vz = p[c + 2]! - p[a + 2]!;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return (nx * d.x + ny * d.y + nz * d.z) / (Math.hypot(nx, ny, nz) || 1);
}

/** Whether a ray slips out of the map, or sees the back of something, before it meets a drawn face. */
function escapes(from: Point3, d: Point3): Point3 | null {
  const seen = drawn.segmentIntersect(from, along(from, d, REACH));
  if (seen) return facing(seen.triIndex, d) > 0.02 && seen.point.y < RIM - 3 && within(seen.point) ? seen.point : null;
  if (OPEN) return d.y < OWED ? along(from, d, 60) : null;
  const out = Math.min(...([["x", box.width], ["z", box.height]] as const).map(([k, size]) => (size / 2 - Math.sign(d[k]) * from[k]) / Math.max(Math.abs(d[k]), 1e-9)));
  return d.y <= 0 || from.y + d.y * out < RIM ? along(from, d, Math.min(out, 60)) : null;
}

/** An opening lets a bundle of rays through; a hairline between two crossing parts only one. */
function opening(from: Point3, d: Point3): Point3 | null {
  const at = escapes(from, d);
  if (!at) return null;
  const side = [{ x: 0.15, y: 0, z: 0 }, { x: -0.15, y: 0, z: 0 }, { x: 0, y: 0.15, z: 0 }, { x: 0, y: -0.15, z: 0 }, { x: 0, y: 0, z: 0.15 }, { x: 0, y: 0, z: -0.15 }];
  return side.filter((s) => escapes({ x: from.x + s.x, y: from.y + s.y, z: from.z + s.z }, d)).length >= 4 ? at : null;
}

const nodes = (arena.navGraph?.nodes ?? []).map((node) => ({ x: node.position.x, y: node.position.y ?? 0, z: node.position.z }));
const faults: Record<keyof typeof LIMITS, { from: Point3; at: Point3; by: number }[]> = { hole: [], through: [], phantom: [] };
let from = nodes[0]!;
for (let i = 0; i < RAYS; i++) {
  if (i % 40 === 0) from = nodes[Math.floor(random() * nodes.length)]!;
  const d = direction();
  const far = along(from, d, REACH);
  const seen = drawn.segmentIntersect(from, far), felt = solid.raycast(from, far);
  const seenAt = (seen?.t ?? 1) * REACH, feltAt = (felt?.t ?? 1) * REACH;
  const hole = opening(from, d);
  if (hole) faults.hole.push({ from, at: hole, by: seen ? seenAt : 0 });
  if (seen) {
    const face = facing(seen.triIndex, d), at = along(from, d, seenAt);
    if (at.y < RIM - 3 && within(at)) {
      const gap = (feltAt - seenAt) * Math.abs(face);
      if (gap > THROUGH) faults.through.push({ from, at, by: gap });
      else if (-gap > PHANTOM) faults.phantom.push({ from, at: along(from, d, feltAt), by: -gap });
    }
  }
  // Wander: carry on from somewhere along this ray, short of whatever stops a ship,
  // and never by way of a fault: behind the walls everything looks wrong.
  if (hole || Math.abs(seenAt - feltAt) > PHANTOM * 2) continue;
  const next = along(from, d, Math.min(seenAt, feltAt, 160) * (0.15 + random() * 0.7));
  if (next.y < WANDER && within(next) && !solid.sphereContact(next, 2.5)) from = next;
}

let failed = false;
const show = (p: Point3): string => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`;
for (const kind of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
  const found = faults[kind], share = found.length / RAYS;
  const bad = share > LIMITS[kind];
  failed ||= bad;
  console.log(`${bad ? "FAIL" : "ok  "} ${kind}: ${found.length} of ${RAYS} rays (${(share * 100).toFixed(3)}%, limit ${LIMITS[kind] * 100}%)`);
  if (bad || process.argv.includes("--list")) {
    const cells = new Map<string, { n: number; one: (typeof found)[number] }>();
    for (const one of found) {
      const key = [one.at.x, one.at.y, one.at.z].map((v) => Math.round(v / 12)).join();
      const cell = cells.get(key) ?? { n: 0, one };
      cell.n++;
      cells.set(key, cell);
    }
    for (const { n, one } of [...cells.values()].sort((a, b) => b.n - a.n).slice(0, 14)) console.log(`      ${n} near ${show(one.at)}, e.g. from ${show(one.from)}, by ${one.by.toFixed(1)}`);
  }
}
process.exit(failed ? 1 : 0);
