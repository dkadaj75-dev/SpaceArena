import type { GamemodeConfig } from "./gamemode.js";

/**
 * MAP ROTATION (owner request 2026-08-21) — "Deathmatch and Team Deathmatch
 * should load one or another at random".
 *
 * Both sides of a match must land on the same arena or they disagree about the
 * floor, the bounds and the asteroid field, so exactly one of them picks:
 *
 *  - **Offline / local-bots** (practice, the dead-server fallback, the editor's
 *    playtest): the client owns the sim, so it picks.
 *  - **Online rooms**: the room picks as it opens and puts the id in its
 *    metadata (`ArenaRoom.onCreate`). The client reads it off its seat
 *    reservation, before it builds anything (`NetClient.reserve`). A client that
 *    does not say it can do so ({@link MAPS_FROM_ROOM}) gets rooms of its own,
 *    on `defaultArena`, which is what it will have loaded.
 */

/** Join option `maps`: the client flies whatever map the room says it is on. */
export const MAPS_FROM_ROOM = 1;

/**
 * Every arena this mode may be played on, in a stable order. Always at least
 * one entry when the mode names any arena at all; empty only for a mode that
 * authors neither field (the caller then falls back to its own default).
 *
 * `defaultArena` is included even when a pool is authored — a mode's pinned map
 * is a member of its own rotation, not an alternative to it — and duplicates
 * are collapsed so authoring it in both places does not weight it twice.
 */
export function arenaChoicesOf(gamemode: Pick<GamemodeConfig, "defaultArena" | "arenaPool"> | undefined): string[] {
  if (!gamemode) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [gamemode.defaultArena, ...(gamemode.arenaPool ?? [])]) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Choose one of `choices` using `roll`, a number in [0, 1) — injected rather
 * than taken from `Math.random` so a caller with a match seed can make the
 * pick reproducible (and so this stays a pure function the tests can pin).
 *
 * A roll at or past 1, or a NaN, lands on the last/first entry rather than
 * indexing off the end.
 */
export function pickArena(choices: readonly string[], roll: number): string | undefined {
  if (choices.length === 0) return undefined;
  if (!Number.isFinite(roll)) return choices[0];
  const index = Math.floor(Math.min(Math.max(roll, 0), 0.999999) * choices.length);
  return choices[Math.min(index, choices.length - 1)];
}
