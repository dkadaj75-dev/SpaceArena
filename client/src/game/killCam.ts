import { KILL_CAM_LEAD_SEC, KILL_CAM_SEC, interpolateFrame, type EntityId, type SimEvent, type Snapshot, type StaticWorld } from "@space-arena/shared";
import { findShip } from "./snapshotLookup.js";
import type { TacticalCamera } from "./TacticalCamera.js";

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The kill cam: the pilot sees their own ship go, then the one that did it, from
 * close up. It is drawn from the live match, not a replay, so it costs nothing
 * and works the same online.
 */
export const KILL_CAM = {
  /** Distances and heights are in multiples of half the killer's length. */
  far: 3.1,
  near: 2.25,
  /** Where the camera sits, radians off the killer's nose: past the shoulder, then to the front. */
  fromAngle: 1.15,
  toAngle: 0.42,
  lowUp: 0.15,
  highUp: 0.6,
  /** Lens, in radians: long, so the ship is large and the arena behind it is close. */
  fromFov: 0.72,
  toFov: 0.56,
  /** How slowly the camera follows a turn, seconds. */
  turnLag: 0.55,
} as const;

export interface KillCamPose {
  eye: Vec3;
  target: Vec3;
  fov: number;
}

const smooth = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/**
 * Where the camera is `sec` seconds into the shot of a ship at `ship`, whose nose
 * points along `heading` (radians, level: the horizon stays put however the ship
 * rolls) and is `radius` from its middle. `side` is 1 or -1; `narrow` is how much a tall screen has to stand back.
 */
export function killCamPose(ship: Vec3, heading: number, radius: number, side: number, narrow: number, sec: number, out: KillCamPose): KillCamPose {
  // Most of the way in the first moments, then a drift that never quite stops.
  const t = Math.min(1, sec / KILL_CAM_SEC);
  const push = 0.55 * smooth(sec / 0.7) + 0.45 * smooth(t);
  const swing = smooth(t * 0.5) * 2;
  const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
  const angle = heading + side * mix(KILL_CAM.fromAngle, KILL_CAM.toAngle, swing);
  const distance = radius * mix(KILL_CAM.far, KILL_CAM.near, push) * narrow;
  out.eye.x = ship.x + Math.cos(angle) * distance;
  out.eye.y = ship.y + radius * mix(KILL_CAM.lowUp, KILL_CAM.highUp, swing);
  out.eye.z = ship.z + Math.sin(angle) * distance;
  out.target.x = ship.x + Math.cos(heading) * radius * 0.3;
  out.target.y = ship.y;
  out.target.z = ship.z + Math.sin(heading) * radius * 0.3;
  out.fov = mix(KILL_CAM.fromFov, KILL_CAM.toFov, push);
  return out;
}

/** How much of the way from `from` to `to` is open, 0..1: walls and rocks close it. */
export function openWay(from: Vec3, to: Vec3, asteroids: Snapshot["asteroids"], walls: Pick<StaticWorld, "raycast"> | null): number {
  let open = walls?.raycast(from, to)?.t ?? 1;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const a = dx * dx + dy * dy + dz * dz;
  if (a === 0) return open;
  for (const rock of asteroids) {
    const r = rock.radius;
    const ox = from.x - rock.pos.x;
    const oy = from.y - rock.pos.y;
    const oz = from.z - rock.pos.z;
    const b = ox * dx + oy * dy + oz * dz;
    const disc = b * b - a * (ox * ox + oy * oy + oz * oz - r * r);
    if (disc < 0) continue;
    const t = (-b - Math.sqrt(disc)) / a;
    if (t > 0 && t < open) open = t;
  }
  return open;
}

const turnTo = (from: number, to: number, share: number): number => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * share;

export interface KillCamDeps {
  camera: TacticalCamera;
  playerId: EntityId;
  walls: Pick<StaticWorld, "raycast"> | null;
  /** Half the length of a ship as it is drawn, and its middle seen from its position; null when it is not drawn. */
  hullOf(id: EntityId): { radius: number; middle: Vec3 } | null;
  /** The shot begins, or ends with null. */
  onShot?(killerId: EntityId | null): void;
}

export class KillCam {
  /** The killer, or null for a death nobody caused. */
  private killerId: EntityId | null = null;
  private sec = -1;
  /** The pilot's ship has left the snapshot. An event can get here before that. */
  private gone = false;
  private heading: number | null = null;
  private side = 1;
  private hull = { radius: 3, middle: { x: 0, y: 0, z: 0 } as Vec3 };
  private shooting = false;
  /** Where the camera was when the pilot died. */
  readonly wreckEye: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly last: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly pose: KillCamPose = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: KILL_CAM.fromFov };
  private readonly frame = { heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };

  constructor(private readonly deps: KillCamDeps) {}

  /** From the pilot's death until the end of the shot: nothing else may take the screen. */
  get playing(): boolean {
    return this.sec >= 0 && this.killerId !== null && this.sec < KILL_CAM_LEAD_SEC + KILL_CAM_SEC;
  }

  /** The killer is on screen. */
  get filming(): boolean {
    return this.shooting;
  }

  consumeEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      if (ev.type !== "entityDestroyed" || ev.entityId !== this.deps.playerId) continue;
      this.stop();
      this.sec = 0;
      this.gone = false;
      this.killerId = ev.killerId === this.deps.playerId ? null : ev.killerId;
      const { x, y, z } = this.deps.camera.camera.globalPosition;
      Object.assign(this.wreckEye, { x, y, z });
    }
  }

  /** Whom the shot is of, from the moment the pilot dies. */
  get subject(): EntityId | null {
    return this.killerId;
  }

  /** Seconds since the pilot died; null while they fly. */
  get deadSec(): number | null {
    return this.sec < 0 ? null : this.sec;
  }

  /**
   * Once per frame, before the hangar's own shot: the pilot's return ends this
   * one. Without a return it runs on until whoever comes next takes the camera.
   */
  update(prev: Snapshot, cur: Snapshot, alpha: number, dtMs: number, aspect: number): void {
    const pilot = findShip(cur, this.deps.playerId);
    if (this.sec < 0) return;
    this.sec += dtMs / 1000;
    const back = pilot !== undefined;
    if (!back) this.gone = true;
    if (back && (this.gone || this.sec > 1)) {
      this.stop();
      return;
    }
    const at = this.sec - KILL_CAM_LEAD_SEC;
    if (at < 0 || this.killerId === null) return;
    this.film(this.killerId, prev, cur, alpha, dtMs / 1000, at, aspect);
  }

  private film(id: EntityId, prev: Snapshot, cur: Snapshot, alpha: number, dt: number, at: number, aspect: number): void {
    const b = findShip(cur, id);
    if (b) {
      const a = findShip(prev, id) ?? b;
      this.last.x = a.pos.x + (b.pos.x - a.pos.x) * alpha;
      this.last.y = a.pos.y + (b.pos.y - a.pos.y) * alpha;
      this.last.z = a.pos.z + (b.pos.z - a.pos.z) * alpha;
      interpolateFrame(a.heading, a.pitch, a.up, b.heading, b.pitch, b.up, alpha, this.frame);
    } else if (!this.shooting) {
      // They went down with the pilot: there is nobody to film.
      this.killerId = null;
      return;
    }
    const hull = b && this.deps.hullOf(id);
    if (hull) this.hull = hull;
    const { radius, middle } = this.hull;
    if (b) {
      this.last.x += middle.x;
      this.last.y += middle.y;
      this.last.z += middle.z;
    }
    const narrow = Math.max(1, 1.25 / aspect);
    const share = this.heading === null ? 1 : 1 - Math.exp(-dt / KILL_CAM.turnLag);
    this.heading = turnTo(this.heading ?? this.frame.heading, this.frame.heading, share);
    const { pose } = this;
    if (!this.shooting) {
      const way = (side: number): number => {
        killCamPose(this.last, this.heading!, radius, side, narrow, KILL_CAM_SEC / 2, pose);
        return openWay(pose.target, pose.eye, cur.asteroids, this.deps.walls);
      };
      this.side = way(1) >= way(-1) ? 1 : -1;
      this.shooting = true;
      this.deps.onShot?.(id);
    }
    killCamPose(this.last, this.heading, radius, this.side, narrow, at, pose);
    // Somebody is holding this camera.
    pose.eye.y += Math.sin(at * 1.7) * radius * 0.03;
    pose.eye.x += Math.sin(at * 1.1 + 1) * radius * 0.03;
    const open = openWay(pose.target, pose.eye, cur.asteroids, this.deps.walls);
    if (open < 1) {
      const keep = Math.max(0.35, open * 0.92);
      pose.eye.x = pose.target.x + (pose.eye.x - pose.target.x) * keep;
      pose.eye.y = pose.target.y + (pose.eye.y - pose.target.y) * keep;
      pose.eye.z = pose.target.z + (pose.eye.z - pose.target.z) * keep;
    }
    this.deps.camera.setCinematicShot(pose.eye, pose.target, pose.fov);
  }

  /** Give the camera back. Safe to call at any time. */
  stop(): void {
    this.sec = -1;
    this.heading = null;
    this.killerId = null;
    if (!this.shooting) return;
    this.shooting = false;
    this.deps.camera.setCinematicShot(null);
    this.deps.onShot?.(null);
  }
}
