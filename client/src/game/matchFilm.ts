import { KILL_CAM_SEC, fromDeck, matchCountdownSecOf, type DeckPose, type EntityId, type ShipSnapshot, type SimEvent, type Snapshot, type StaticWorld, type TuningConfig } from "@space-arena/shared";
import type { KillCamCaption } from "./hud/KillCamOverlay.js";
import { killCamPose, openWay, type KillCamPose } from "./killCam.js";
import { findShip } from "./snapshotLookup.js";
import type { TacticalCamera } from "./TacticalCamera.js";

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The films round a match, shot in the live arena: before it (`gamemode.introSec`)
 * both carriers over their map, or the two ships of a duel; after it the losing
 * team's carrier, going up.
 */
export const MATCH_FILM = {
  /** Less than this left of the opening when the pilot gets here: straight to the 3-2-1. */
  shortestSec: 1.5,
  /** How much of the opening each shot of the carriers takes: the map, theirs, ours. */
  shares: [0.46, 0.27, 0.27],
  /** The last kill stays on screen this long before the end film. */
  leadSec: 0.9,
  endSec: 5,
  /** Into the end film: when the carrier goes, and when the camera steps back for it. */
  blastSec: 2.1,
  wideSec: 1.75,
  /** How far off the map shot can be: the camera clamps past this. */
  farthest: 385,
} as const;

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
const between = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t) });

/** Half the length of a carrier, with some air: what the map shot has to hold at either side. */
const CARRIER_REACH = 72;
const MAP_FOV = 0.85;

/**
 * Both carriers and what is between them, from beside the line that joins them.
 * `side` is 1 or -1, `t` 0..1 through the shot.
 */
export function mapShot(decks: readonly DeckPose[], side: number, aspect: number, t: number): KillCamPose {
  const one = decks[0]!;
  const orbit = Math.hypot(one.x, one.z);
  const rise = mix(0.5, 0.3, ease(t));
  const wide = Math.tan(MAP_FOV / 2) * Math.max(0.4, aspect);
  const away = Math.min(MATCH_FILM.farthest / Math.hypot(1, rise), ((orbit + CARRIER_REACH) / wide) * mix(1.08, 0.94, ease(t)));
  const angle = one.angle + (side * Math.PI) / 2 + mix(-0.2, 0.16, t);
  return {
    eye: { x: Math.cos(angle) * away, y: one.y + away * rise, z: Math.sin(angle) * away },
    target: { x: 0, y: one.y, z: 0 },
    fov: MAP_FOV,
  };
}

/** A shot told in the carrier's own space (`sim/carriers.ts`): +x the bow, +z the way its hangar looks. */
interface DeckShot {
  from: Vec3;
  to: Vec3;
  at: Vec3;
  fov: number;
}
const THEIRS: DeckShot = { from: { x: 128, y: 6, z: 74 }, to: { x: 104, y: 20, z: 62 }, at: { x: 14, y: 5, z: 0 }, fov: 0.72 };
const OURS: DeckShot = { from: { x: -92, y: 36, z: 100 }, to: { x: -52, y: 22, z: 80 }, at: { x: 2, y: 5, z: 0 }, fov: 0.72 };
const BURNING: DeckShot = { from: { x: 112, y: 12, z: 84 }, to: { x: 96, y: 18, z: 72 }, at: { x: 6, y: 4, z: 0 }, fov: 0.76 };
const GOING: DeckShot = { from: { x: 70, y: 34, z: 168 }, to: { x: 44, y: 46, z: 196 }, at: { x: 0, y: 4, z: 0 }, fov: 0.86 };

export function deckShot(deck: DeckPose, shot: DeckShot, aspect: number, t: number): KillCamPose {
  const target = fromDeck(deck, shot.at);
  const eye = fromDeck(deck, between(shot.from, shot.to, ease(t)));
  // A tall screen stands back, or the ship runs out of it on both sides.
  return { eye: between(target, eye, Math.max(1, 1.25 / aspect)), target, fov: shot.fov };
}

/** A carrier's end, as something else draws it. */
export interface BlastView {
  /** Fires break out along the hull of this team's carrier; `blastSec` later it goes. */
  begin(team: number, blastSec: number): void;
}

export interface MatchFilmDeps {
  camera: Pick<TacticalCamera, "setCinematicShot">;
  tuning: TuningConfig;
  playerId: EntityId;
  playerTeam(): number;
  walls: Pick<StaticWorld, "raycast"> | null;
  /** Toward the sun; the map is shown from the side it lights. */
  sun: readonly [number, number, number] | undefined;
  /** Where a team's carrier is drawn; null in a mode without them. */
  deckOf(team: number): DeckPose | null;
  hullOf(id: EntityId): { radius: number; middle: Vec3 } | null;
  /** What the map is called, and what wins on it. */
  map: { name: string; goal: string };
  describe(ship: ShipSnapshot): { name: string; ship: string };
  caption(caption: KillCamCaption | null): void;
  blast: BlastView;
  /** The end film takes the screen. */
  onEnding?(): void;
}

export class MatchFilm {
  /** Length of the opening as this pilot gets to see it; null until it is known, 0 for none. */
  private length: number | null = null;
  private side = 1;
  private shot = -1;
  private shooting = false;
  private loser: number | null = null;
  private endSec = 0;

  constructor(private readonly deps: MatchFilmDeps) {}

  /** A film has the camera. */
  get filming(): boolean {
    return this.shooting;
  }

  /** From the last kill until the end film is over: the result waits. */
  get ending(): boolean {
    return this.loser !== null && this.endSec < MATCH_FILM.leadSec + MATCH_FILM.endSec;
  }

  consumeEvents(events: readonly SimEvent[]): void {
    for (const event of events) {
      if (event.type !== "matchEnded" || event.winnerTeam === null || this.loser !== null) continue;
      const loser = 1 - event.winnerTeam;
      if (!this.deps.deckOf(loser)) continue;
      this.loser = loser;
      this.endSec = 0;
    }
  }

  /** Once per frame, last of all who may want the camera. Returns whether it took it. */
  update(cur: Snapshot, dtMs: number, aspect: number): boolean {
    const took = this.loser !== null ? this.end(cur, dtMs / 1000, aspect) : this.open(cur, aspect);
    if (!took) this.stop();
    return took;
  }

  /** Give the camera back. Safe to call at any time. */
  stop(): void {
    this.shot = -1;
    if (!this.shooting) return;
    this.shooting = false;
    this.deps.camera.setCinematicShot(null);
    this.deps.caption(null);
  }

  private open(cur: Snapshot, aspect: number): boolean {
    const left = cur.phase === "countdown" ? cur.countdownRemaining - matchCountdownSecOf(this.deps.tuning) : 0;
    if (left <= 0) return false;
    this.length ??= left < MATCH_FILM.shortestSec ? 0 : left;
    if (this.length === 0) return false;
    const t = 1 - left / this.length;
    const mine = this.deps.playerTeam();
    const decks = [this.deps.deckOf(0), this.deps.deckOf(1)].filter((deck) => deck !== null);
    if (decks.length > 1) {
      const [map, theirs] = MATCH_FILM.shares;
      if (t < map) {
        if (this.cut(0, { heading: this.deps.map.goal, name: this.deps.map.name, ship: "", friendly: true })) this.side = this.sunny(decks[0]!);
        return this.take(mapShot(decks, this.side, aspect, t / map), cur, false);
      }
      const ours = t >= map + theirs;
      this.cut(ours ? 2 : 1, { heading: ours ? "Your carrier" : "Enemy carrier", name: ours ? "Pilots, to your ships" : "Bring it down", ship: "", friendly: ours });
      const deck = this.deps.deckOf(ours ? mine : 1 - mine)!;
      return this.take(ours ? deckShot(deck, OURS, aspect, (t - map - theirs) / (1 - map - theirs)) : deckShot(deck, THEIRS, aspect, (t - map) / theirs), cur, true);
    }
    const me = findShip(cur, this.deps.playerId);
    const rival = cur.ships.find((ship) => ship.team !== mine);
    if (!me || !rival) return false;
    const second = t >= 0.5;
    const ship = second ? me : rival;
    const hull = this.deps.hullOf(ship.id) ?? { radius: 3, middle: { x: 0, y: 0, z: 0 } };
    const at = { x: ship.pos.x + hull.middle.x, y: ship.pos.y + hull.middle.y, z: ship.pos.z + hull.middle.z };
    const pose = (side: number, sec: number): KillCamPose =>
      killCamPose(at, ship.heading, hull.radius, side, Math.max(1, 1.25 / aspect), sec, { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, fov: 0 });
    if (this.cut(second ? 1 : 0, { heading: second ? "You" : "Your opponent", ...this.deps.describe(ship), friendly: second })) {
      // Each from the other side, so that they look at one another across the cut, unless that is into a wall.
      const way = (side: number): number => {
        const { eye, target } = pose(side, KILL_CAM_SEC / 2);
        return openWay(target, eye, cur.asteroids, this.deps.walls);
      };
      const wanted = second ? -this.side : 1;
      this.side = way(wanted) >= Math.min(1, way(-wanted)) ? wanted : -wanted;
    }
    return this.take(pose(this.side, (second ? t - 0.5 : t) * 2 * KILL_CAM_SEC), cur, true);
  }

  private end(cur: Snapshot, dt: number, aspect: number): boolean {
    const before = this.endSec;
    this.endSec += dt;
    const { leadSec, endSec, wideSec, blastSec } = MATCH_FILM;
    const deck = this.deps.deckOf(this.loser!);
    if (!deck || !this.ending || this.endSec < leadSec) return false;
    if (before < leadSec) {
      this.deps.onEnding?.();
      this.deps.blast.begin(this.loser!, blastSec);
    }
    const sec = this.endSec - leadSec;
    const ours = this.loser === this.deps.playerTeam();
    this.cut(sec < wideSec ? 10 : sec < blastSec ? 11 : 12, { heading: ours ? "Your carrier" : "Enemy carrier", name: sec < blastSec ? "Hull breach" : "Destroyed", ship: "", friendly: ours });
    const wide = sec >= wideSec;
    const pose = wide ? deckShot(deck, GOING, aspect, (sec - wideSec) / (endSec - wideSec)) : deckShot(deck, BURNING, aspect, sec / wideSec);
    // The blast reaches the camera a moment after it is seen.
    const hit = Math.max(0, sec - blastSec - 0.25);
    const shake = hit > 0 ? 2.6 * Math.exp(-hit * 2.2) : 0;
    pose.eye.x += Math.sin(hit * 47) * shake;
    pose.eye.y += Math.sin(hit * 59 + 1) * shake;
    return this.take(pose, cur, true);
  }

  /** The next picture; says so when it is a new one. */
  private cut(shot: number, caption: KillCamCaption): boolean {
    if (shot === this.shot) return false;
    this.shot = shot;
    this.deps.caption(caption);
    return true;
  }

  private take(pose: KillCamPose, cur: Snapshot, near: boolean): boolean {
    if (near) {
      const open = openWay(pose.target, pose.eye, this.shot >= 10 ? [] : cur.asteroids, null);
      if (open < 1) Object.assign(pose.eye, between(pose.target, pose.eye, Math.max(0.5, open * 0.9)));
    }
    // Over whatever ground there is below.
    const ground = this.deps.walls?.raycast({ ...pose.eye, y: pose.eye.y + 90 }, { ...pose.eye, y: pose.eye.y - 6 });
    if (ground) pose.eye.y = pose.eye.y + 90 - ground.t * 96 + 6;
    this.shooting = true;
    this.deps.camera.setCinematicShot(pose.eye, pose.target, pose.fov);
    return true;
  }

  private sunny(deck: DeckPose): number {
    const { sun } = this.deps;
    if (!sun) return 1;
    return Math.cos(deck.angle + Math.PI / 2) * sun[0] + Math.sin(deck.angle + Math.PI / 2) * sun[2] >= 0 ? 1 : -1;
  }
}
