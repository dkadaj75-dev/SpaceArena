import type { StaticWorld } from "../collision/staticWorld.js";
import type { ConfigService } from "../core/ConfigService.js";
import type { ArenaConfig, AsteroidConfig, GamemodeCarriers, GamemodeConfig, PropConfig } from "../schemas/index.js";
import { wrapAngle } from "./math.js";

/**
 * TEAM CARRIERS (`gamemode.carriers`): one large ship per team, on one circle
 * round the middle of the arena and always spread evenly over it, so two teams
 * face each other wherever they are. Each launches its own pilots.
 *
 * Where a carrier is depends on match time and nothing else, so the sim, an
 * online client and the picture agree without a word on the wire.
 *
 * In the model's own space the bow is +x, the hangar opens toward +z and y = 0
 * is its deck. In the arena the hangar looks at the middle and the bow along
 * the orbit.
 */
export interface DeckPose {
  /** Where on the orbit, in radians, never wrapped. */
  angle: number;
  x: number;
  y: number;
  z: number;
  /** Which way the hangar looks, and so which way a ship leaves it. */
  heading: number;
}

/** Seconds a carrier takes to get under way, so the start does not jolt. */
const UNDER_WAY_SEC = 5;
/** Kept free of rocks in front of the hangars, and above and below the hulls. */
const RUNWAY = 16;
const HEADROOM = 3;
/** How far in front of a hangar a bot waits for someone inside, and how far it backs out of a hull's way. */
const STANDOFF = 30;
const CLEAR_OUT = 10;
/** How much larger the rocks of the outskirts are than the ones they repeat: there are fewer of them. */
const OUTSKIRTS_SCALE = 1.4;
/** The hangar round its pads: how far it reaches up or down, back, and past the outermost one. */
const HANGAR = { tall: 6, back: 11, side: 7 };

/** A mode's carriers as they sail over this arena, which may have a circle of its own for them. */
export function carrierRulesOf(gamemode: Pick<GamemodeConfig, "carriers">, arena: Pick<ArenaConfig, "carriers">): GamemodeCarriers | undefined {
  return gamemode.carriers && { ...gamemode.carriers, ...arena.carriers };
}

export function newDeckPose(): DeckPose {
  return { angle: 0, x: 0, y: 0, z: 0, heading: 0 };
}

export function deckPose(rules: GamemodeCarriers, team: number, elapsed: number, out: DeckPose): DeckPose {
  const sailed = elapsed <= 0 ? 0 : (elapsed * elapsed) / (elapsed + UNDER_WAY_SEC);
  out.angle = rules.startAngle + 2 * Math.PI * (team / rules.props.length + sailed / rules.lapSec);
  out.x = Math.cos(out.angle) * rules.orbitRadius;
  out.y = rules.y;
  out.z = Math.sin(out.angle) * rules.orbitRadius;
  out.heading = wrapAngle(out.angle + Math.PI);
  return out;
}

/** A point of the carrier's own space, in the arena. */
export function fromDeck(deck: DeckPose, local: { x: number; y?: number; z: number }): { x: number; y: number; z: number } {
  const fx = Math.cos(deck.heading);
  const fz = Math.sin(deck.heading);
  return { x: deck.x + fz * local.x + fx * local.z, y: deck.y + (local.y ?? 0), z: deck.z - fx * local.x + fz * local.z };
}

/** The other way round. */
export function toDeck(deck: DeckPose, point: { x: number; y?: number; z: number }): { x: number; y: number; z: number } {
  const fx = Math.cos(deck.heading);
  const fz = Math.sin(deck.heading);
  const dx = point.x - deck.x;
  const dz = point.z - deck.z;
  return { x: fz * dx - fx * dz, y: (point.y ?? 0) - deck.y, z: fx * dx + fz * dz };
}

/**
 * Set a point beside one of a team's launch pads exactly on it, as of `elapsed`.
 * Positions travel in steps of a tenth of a unit, which would have a ship that
 * waits on a moving deck twitch against it.
 */
export function seatOnPad(rules: GamemodeCarriers, team: number, elapsed: number, point: { x: number; y: number; z: number }, reach = 1): void {
  const deck = deckPose(rules, team, elapsed, newDeckPose());
  const at = toDeck(deck, point);
  const pad = rules.pads.find((spot) => Math.hypot(spot.x - at.x, (spot.y ?? 0) - at.y, spot.z - at.z) < reach);
  if (pad) Object.assign(point, fromDeck(deck, pad));
}

/** The yaw a prop needs to stand at this pose: a prop at yaw 0 looks along +z. */
export function deckYaw(deck: DeckPose): number {
  return Math.PI / 2 - deck.heading;
}

/** This team's launch pads right now, as spawn points. */
export function deckPads(rules: GamemodeCarriers, team: number, deck: DeckPose): ArenaConfig["spawnPoints"] {
  return rules.pads.map((pad, index) => ({
    id: `carrier-${team}-${index + 1}`,
    team,
    position: fromDeck(deck, pad),
    heading: deck.heading,
  }));
}

/**
 * A round map made to reach farther. Its own rocks stay where they are, and the
 * ones that end up outside its old edge when all is stretched stand again there,
 * a quarter turn on, so that the outskirts are neither empty nor the same view.
 */
function widened(arena: ArenaConfig, radius: number): ArenaConfig {
  const { bounds, render } = arena;
  if (bounds.shape !== "sphere" || radius <= bounds.radius) return arena;
  const stretch = radius / bounds.radius;
  const shield = render?.boundaryShield;
  return {
    ...arena,
    bounds: { ...bounds, radius },
    asteroidPlacements: [
      ...arena.asteroidPlacements,
      ...arena.asteroidPlacements
        .filter(({ position: { x, y = 0, z } }) => Math.hypot(x, y, z) * stretch > bounds.radius + RUNWAY / 2)
        .map((rock) => ({
          ...rock,
          position: { x: -rock.position.z * stretch, y: (rock.position.y ?? 0) * stretch, z: rock.position.x * stretch },
          scale: (rock.scale ?? 1) * OUTSKIRTS_SCALE,
        })),
    ],
    // As many hexagons to the metre as before.
    ...(shield && { render: { ...render, boundaryShield: { ...shield, hexDensity: Math.round(shield.hexDensity * stretch) } } }),
  };
}

/**
 * The arena as a carrier mode plays it: as wide as the mode asks, pilots start on
 * the carriers, through the launch sequence, and rocks in the carriers' way stand
 * above or below it.
 */
export function carrierArena(configs: ConfigService, authored: ArenaConfig, gamemode: GamemodeConfig): ArenaConfig {
  const rules = carrierRulesOf(gamemode, authored);
  if (!rules) return authored;
  const arena = widened(authored, rules.arenaRadius ?? 0);
  const lane = { inner: Infinity, outer: 0, low: Infinity, high: -Infinity };
  for (const propId of rules.props) {
    const bounds = configs.get<PropConfig>("prop", propId)?.collision?.bounds;
    if (!bounds) continue;
    const { min, max } = bounds;
    lane.inner = Math.min(lane.inner, rules.orbitRadius - max.z - RUNWAY);
    lane.outer = Math.max(lane.outer, Math.hypot(rules.orbitRadius - min.z, Math.max(-min.x, max.x)));
    lane.low = Math.min(lane.low, rules.y + min.y - HEADROOM);
    lane.high = Math.max(lane.high, rules.y + max.y + HEADROOM);
  }
  return {
    ...arena,
    spawnLaunch: true,
    spawnPoints: rules.props.flatMap((_, team) => deckPads(rules, team, deckPose(rules, team, 0, newDeckPose()))),
    asteroidPlacements: arena.asteroidPlacements.map((rock) => {
      const { x, y = 0, z } = rock.position;
      const radius = (configs.get<AsteroidConfig>("asteroid", rock.asteroidId)?.radius ?? 0) * (rock.scale ?? 1);
      const out = Math.hypot(x, z);
      if (out + radius < lane.inner || out - radius > lane.outer) return rock;
      const under = lane.low - radius;
      const over = lane.high + radius;
      if (y <= under || y >= over) return rock;
      return { ...rock, position: { x, y: y - under < over - y ? under : over, z } };
    }),
  };
}

interface Point {
  x: number;
  y: number;
  z: number;
}
interface Box {
  min: Point;
  max: Point;
}
const AXES = ["x", "y", "z"] as const;

/** Where the segment enters the box, as a fraction of its length; 0 from inside, null if it misses. */
function entry(from: Point, to: Point, { min, max }: Box): number | null {
  let near = 0;
  let far = 1;
  for (const axis of AXES) {
    const run = to[axis] - from[axis];
    if (Math.abs(run) < 1e-9) {
      if (from[axis] < min[axis] || from[axis] > max[axis]) return null;
      continue;
    }
    const a = (min[axis] - from[axis]) / run;
    const b = (max[axis] - from[axis]) / run;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : null;
}

const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The carriers of a running match: solid, and under way. */
export class Carriers {
  private readonly decks: DeckPose[];
  private readonly before: DeckPose[];

  constructor(
    private readonly rules: GamemodeCarriers,
    private readonly walls: StaticWorld,
    /** Index of the first one among the world's props. */
    private readonly firstPlacement: number,
  ) {
    this.decks = rules.props.map(newDeckPose);
    this.before = rules.props.map(newDeckPose);
    this.moveTo(0);
  }

  moveTo(elapsed: number): void {
    this.decks.forEach((deck, team) => {
      Object.assign(this.before[team]!, deck);
      deckPose(this.rules, team, elapsed, deck);
      this.walls.move(this.firstPlacement + team, deck, deckYaw(deck));
    });
  }

  pads(team: number): ArenaConfig["spawnPoints"] | null {
    const deck = this.decks[team];
    return deck ? deckPads(this.rules, team, deck) : null;
  }

  /**
   * For a bot: where to fly next to get from `from` to `to` past the carriers,
   * keeping `room` off them; null when none is in the way. Out of a hangar that
   * is straight ahead, and nobody is followed into one.
   */
  wayRound(from: Required<Point>, to: Required<Point>, room: number): Point | null {
    for (let team = 0; team < this.decks.length; team++) {
      const bounds = this.walls.configAt(this.firstPlacement + team)?.collision?.bounds;
      if (!bounds) continue;
      const deck = this.decks[team]!;
      const box = {
        min: { x: bounds.min.x - room, y: bounds.min.y - room, z: bounds.min.z - room },
        max: { x: bounds.max.x + room, y: bounds.max.y + room, z: bounds.max.z + room },
      };
      const a = toDeck(deck, from);
      const b = toDeck(deck, to);
      const at = entry(a, b, box);
      if (at === null) continue;
      const waiting = entry(b, b, box) !== null;
      if (at > 0) {
        // Outside it: over, under or round the end, whichever is shortest.
        if (waiting) return fromDeck(deck, { x: b.x, y: b.y, z: box.max.z + STANDOFF });
        const face = { x: a.x + (b.x - a.x) * at, y: a.y + (b.y - a.y) * at, z: a.z + (b.z - a.z) * at };
        const ways = [
          { ...face, y: box.max.y + 2 },
          { ...face, y: box.min.y - 2 },
          { ...face, x: box.max.x + 2 },
          { ...face, x: box.min.x - 2 },
        ].map((way) => ({ way, length: dist(a, way) + dist(way, b) }));
        return fromDeck(deck, ways.reduce((best, next) => (next.length < best.length ? next : best)).way);
      }
      // Within its box: out by the nearest side, and through the mouth from the hangar.
      const indoors = this.indoors(team, a);
      const sides = AXES.flatMap((axis) => [
        { axis, sign: 1, left: box.max[axis] - a[axis] },
        { axis, sign: -1, left: a[axis] - box.min[axis] },
      ]);
      const side = indoors ? sides.find(({ axis, sign }) => axis === "z" && sign > 0)! : sides.reduce((best, next) => (next.left < best.left ? next : best));
      const along = dist(a, b) || 1;
      const out = { x: a.x, y: a.y, z: a.z };
      if (!indoors) for (const axis of AXES) out[axis] += ((b[axis] - a[axis]) / along) * CLEAR_OUT;
      out[side.axis] = a[side.axis] + side.sign * (Math.max(0, side.left) + CLEAR_OUT);
      return fromDeck(deck, out);
    }
    return null;
  }

  /** Whether this point of the carrier's own space is in its hangar. */
  private indoors(team: number, at: Point): boolean {
    const { pads } = this.rules;
    const pad = pads[0]!;
    const mouth = this.walls.configAt(this.firstPlacement + team)?.collision?.bounds?.max.z ?? pad.z;
    const reach = Math.max(...pads.map((p) => Math.abs(p.x))) + HANGAR.side;
    return Math.abs(at.x) < reach && Math.abs(at.y - (pad.y ?? 0)) < HANGAR.tall && at.z > pad.z - HANGAR.back && at.z < mouth;
  }

  /** Whoever is in a hangar goes along with the last move, flying or not. */
  takeAlong(ship: Required<Point>): void {
    for (let team = 0; team < this.decks.length; team++) {
      if (this.indoors(team, toDeck(this.before[team]!, ship))) return void this.carry(team, ship);
    }
  }

  /** Take `point` along with the last move, as if it stood on this team's deck. Returns how far that turned it. */
  carry(team: number, point: { x: number; z: number }): number {
    const deck = this.decks[team];
    const before = this.before[team];
    if (!deck || !before) return 0;
    const { x, z } = fromDeck(deck, toDeck(before, point));
    point.x = x;
    point.z = z;
    return deck.angle - before.angle;
  }
}
