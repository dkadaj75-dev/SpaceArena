import { describe, expect, it, vi } from "vitest";
import { newDeckPose, deckPose, type DeckPose, type GamemodeCarriers, type ShipSnapshot, type Snapshot, type TuningConfig } from "@space-arena/shared";
import type { KillCamCaption } from "./hud/KillCamOverlay.js";
import { MATCH_FILM, MatchFilm, mapShot } from "./matchFilm.js";

type Point = { x: number; y: number; z: number };
const BEATS = 3;
const RULES: GamemodeCarriers = { props: ["prop.a", "prop.b"], orbitRadius: 150, y: 40, lapSec: 240, startAngle: 1, pads: [{ x: 0, y: 2.8, z: 0 }] };
const ship = (id: number, x: number, heading: number): ShipSnapshot =>
  ({ id, team: id - 1, pos: { x, y: 0, z: 0 }, heading, pitch: 0, up: { x: 0, y: 1, z: 0 } }) as ShipSnapshot;
const SHIPS = [ship(1, -90, 0), ship(2, 90, Math.PI)];

function rig({ carriers = true, ships = SHIPS } = {}) {
  const shots: ({ eye: Point; target: Point } | null)[] = [];
  const captions: (KillCamCaption | null)[] = [];
  const begin = vi.fn();
  const onEnding = vi.fn();
  const decks = [0, 1].map((team) => deckPose(RULES, team, 0, newDeckPose()));
  const film = new MatchFilm({
    camera: { setCinematicShot: (eye: Point | null, target?: Point) => void shots.push(eye && { eye: { ...eye }, target: { ...target! } }) } as never,
    tuning: { matchCountdownSec: BEATS } as TuningConfig,
    playerId: 1,
    playerTeam: () => 0,
    walls: null,
    sun: [0, 1, 0],
    deckOf: (team): DeckPose | null => (carriers ? decks[team]! : null),
    hullOf: () => ({ radius: 3, middle: { x: 0, y: 0, z: 0 } }),
    map: { name: "Valles Skies", goal: "First to 10" },
    describe: ({ id }) => ({ name: `Pilot ${id}`, ship: "Talon" }),
    caption: (caption) => void captions.push(caption),
    blast: { begin },
    onEnding,
  });
  const frame = (phase: Snapshot["phase"], countdownRemaining = 0, dtMs = 50): boolean =>
    film.update({ ships, asteroids: [], phase, countdownRemaining } as unknown as Snapshot, dtMs, 16 / 9);
  /** The countdown from `from` seconds down to `to`. */
  const count = (from: number, to: number): void => {
    for (let left = from; left > to + 1e-6; left -= 0.05) frame("countdown", left);
  };
  return { film, shots, captions, begin, onEnding, decks, frame, count };
}

describe("the opening of a match", () => {
  it("shows the map with both carriers, then theirs, then ours, and is over before the 3-2-1", () => {
    const { film, shots, captions, count, frame } = rig();
    count(BEATS + 6, BEATS + 0.01);
    expect(captions.map((caption) => caption?.heading)).toEqual(["First to 10", "Enemy carrier", "Your carrier"]);
    expect(film.filming).toBe(true);
    expect(frame("countdown", BEATS)).toBe(false);
    expect([shots.at(-1), captions.at(-1), film.filming]).toEqual([null, null, false]);
  });

  it.each([0.46, 1, 16 / 9, 2.2])("keeps both carriers in a picture %f times as wide as it is high, where the camera reaches", (aspect) => {
    const { decks } = rig();
    for (const t of [0, 0.5, 1]) for (const side of [1, -1]) {
      const { eye, target, fov } = mapShot(decks, side, aspect, t);
      const away = Math.hypot(eye.x - target.x, eye.y - target.y, eye.z - target.z);
      expect(away).toBeLessThanOrEqual(400);
      if (aspect <= 1) continue; // as far back as there is
      const ahead = { x: (target.x - eye.x) / away, z: (target.z - eye.z) / away };
      for (const deck of decks) {
        const [x, z] = [deck.x - eye.x, deck.z - eye.z];
        const depth = x * ahead.x + z * ahead.z;
        const across = Math.abs(x * ahead.z - z * ahead.x) / Math.hypot(ahead.x, ahead.z);
        expect(across / depth).toBeLessThan(Math.tan(fov / 2) * aspect);
      }
    }
  });

  it("shows a duel's two pilots, the other one first, both close up", () => {
    const { shots, captions, count } = rig({ carriers: false });
    count(BEATS + 4.5, BEATS + 0.01);
    expect(captions).toEqual([
      { heading: "Your opponent", name: "Pilot 2", ship: "Talon", friendly: false },
      { heading: "You", name: "Pilot 1", ship: "Talon", friendly: true },
    ]);
    expect(Math.abs(shots[0]!.eye.x - 90)).toBeLessThan(15);
    expect(Math.abs(shots.at(-1)!.eye.x + 90)).toBeLessThan(15);
  });

  it("is left out for a pilot who gets here too late for it, or who has nobody to look at", () => {
    const late = rig();
    late.count(BEATS + MATCH_FILM.shortestSec - 0.1, 0);
    expect(late.shots).toEqual([]);
    const alone = rig({ carriers: false, ships: SHIPS.slice(0, 1) });
    alone.count(BEATS + 4.5, 0);
    expect(alone.shots).toEqual([]);
  });
});

describe("the end of a match with carriers", () => {
  const over = (winnerTeam: number | null) => [{ type: "matchEnded" as const, winnerTeam, reason: "winCondition" as const }];

  it("films the losers' carrier going up for five seconds, and holds the result until then", () => {
    const { film, shots, captions, begin, onEnding, decks, frame } = rig();
    film.consumeEvents(over(1));
    expect([film.ending, film.filming]).toEqual([true, false]);
    let sec = 0;
    for (; film.ending; sec += 0.05) frame("ended");
    expect(sec).toBeCloseTo(MATCH_FILM.leadSec + MATCH_FILM.endSec, 0);
    expect(begin).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledWith(0, MATCH_FILM.blastSec);
    expect(onEnding).toHaveBeenCalledOnce();
    expect(captions.map((caption) => caption?.name)).toEqual(["Hull breach", "Hull breach", "Destroyed", undefined]);
    expect(captions[0]!.heading).toBe("Your carrier");
    for (const shot of shots) if (shot) expect(Math.hypot(shot.target.x - decks[0]!.x, shot.target.z - decks[0]!.z)).toBeLessThan(20);
    expect([shots.at(-1), frame("ended")]).toEqual([null, false]);
  });

  it("has no end film for a draw, or without carriers", () => {
    const draw = rig();
    draw.film.consumeEvents(over(null));
    const bare = rig({ carriers: false });
    bare.film.consumeEvents(over(1));
    expect([draw.film.ending, bare.film.ending]).toEqual([false, false]);
  });
});
