import { beforeAll, describe, expect, it } from "vitest";
import { SIM_TICK_RATE } from "../constants.js";
import type { ConfigService } from "../core/ConfigService.js";
import type { BotprofileConfig, GamemodeConfig, ShipConfig } from "../schemas/index.js";
import { DEFAULT_CRIT_CHANCE } from "../schemas/common.js";
import { BotDriver } from "../bots/BotDriver.js";
import { clearRoleAllocationCache } from "../bots/roleAllocator.js";
import { ArenaSimulation, type Snapshot } from "./ArenaSimulation.js";
import type { EntityId } from "./components.js";
import type { SimEvent } from "./events.js";
import { deriveRng } from "./rng.js";
import { loadTestConfigs } from "./testutil.js";

/**
 * Refactor plan §2a — the golden fingerprint.
 *
 * Every other determinism assertion in this repo is `run(seed) === run(seed)` in
 * one process. That cannot notice a change which alters iteration order
 * identically in both runs — which is exactly what the spatial-hash split, the
 * bot-context memo and the `World` id-accessor cache all risk. This file is the
 * only committed golden value in the suite.
 *
 * ## Two digests, on purpose
 *
 * A single hash over everything answers "did anything move?" and nothing else,
 * so a deliberate balance tune and an accidental reordering are the same red X.
 * Each vector therefore records two:
 *
 *  - **structure** — ids, array order, phases, module/asteroid states, event
 *    types and their id fields. No floats at all. This is the one that catches a
 *    reordering, and it should survive any change that is meant to be
 *    behaviour-identical. **If `structure` moves, the refactor is wrong.**
 *  - **numeric** — the same stream with floats quantized to 1e-3. Sensitive to
 *    genuine math changes, and legitimately re-recorded when combat or flight
 *    tuning changes on purpose.
 *
 * ## Why floats are quantized rather than pinned exactly
 *
 * IEEE-754 `+ - * / sqrt` are exactly specified, but the sim reaches for
 * `Math.sin/cos/atan2/pow/hypot` in ~143 non-test call sites, and ECMAScript
 * leaves those implementation-defined. V8's results are stable for a given V8
 * but are not guaranteed across Node upgrades, so a full-precision literal would
 * be a Node-version tripwire wearing a determinism costume. 1e-3 of a world unit
 * is far below anything gameplay can see and far above that noise.
 *
 * ## What this does NOT cover (measured, not assumed)
 *
 * These vectors do not subsume `spatialHash.test.ts`. Flipping `queryAABB` from
 * a cx-major to a cz-major cell scan — precisely the mistake the planned
 * static/dynamic bucket split can make — fails two assertions in that unit test
 * and leaves BOTH digests here untouched, because the query AABBs these arenas
 * generate rarely span enough cells for the scan order to change an outcome. The
 * fingerprint guards entity ordering and math; the unit test guards cell scan
 * order. Deleting either as redundant would open a hole.
 *
 * ## Re-recording
 *
 *   npx vitest run shared/src/sim/goldenFingerprint.test.ts
 *
 * The failure message prints the observed digest. Before pasting it in, be sure
 * you can name the change that moved it — and if only `numeric` moved, say so in
 * the commit message.
 *
 * Record history:
 *  - 2026-08-16: first recording.
 *  - 2026-08-16 (same day): scripted vector re-recorded for the deliberate
 *    occupancy-aware per-team spawn selection. Its team-1 ships spawn on pads
 *    1/2/3 instead of the global counter's 4/5/1, so every position and the
 *    combat that follows moves; one fewer event lands inside the window
 *    (302, was 303). The BOT vector is untouched: its 5+5 sequential spawn-in
 *    picks identical pads under both selectors, and its respawn rolls happen to
 *    map to the same pads with every pad clear.
 *  - 2026-08-16 (same day): bot vector re-recorded for the bot-respawn fix.
 *    Drivers now fly rebuilt hulls instead of leaving them parked at the pad,
 *    so the combat after the vector's first death unfolds differently
 *    (450 events, was 451). The scripted vector has no bots and is untouched.
 *  - 2026-08-16 (evening): re-recorded for the owner-requested balance pass —
 *    laser damage x2, missile damage x3 at a quarter of the fire rate. Both
 *    vectors move on both digests, and the bot vector sheds 61 events: fights
 *    resolve so much faster that fewer exchanges fit in its 30 s window.
 *  - 2026-08-18: scripted vector re-recorded for the autocannon/laser split pass
 *    (kinetic `fire.damage` x0.8, laser x1.3). `numeric` ONLY — `structure` is
 *    byte-identical at 04e1360a and the event count is unchanged at 300, which
 *    is exactly the signature a pure damage-number change should leave: the same
 *    ships fire the same shots on the same ticks and hit the same targets, and
 *    only the amounts differ. A `structure` move here would have meant the pass
 *    had changed sequencing, which it must not.
 *    The BOT vector is deliberately NOT re-recorded in this pass — see the note
 *    on that test.
 *  - 2026-08-18 (later): bot vector re-recorded for the cinematic launch
 *    retiming — half the pad hold is now a full-throttle sim-flown run and
 *    control returns on the countdown's zero. Both digests move and the event
 *    count rises 167 → 300; the full reasoning is on that test. The scripted
 *    vector plays on `arena.ring-nebula`, which has no `spawnLaunch`, and is
 *    byte-identical — which is the corroboration that this pass touched the
 *    launch sequence and nothing else.
 *  - 2026-08-18 (asteroid overhaul): SCRIPTED vector re-recorded. The Ring's 46
 *    placements were re-authored onto the six sculpted rocks, and those rocks
 *    collide against a baked triangle BVH posed by `rockPose` instead of an
 *    authored radial field. Both the shapes a ship meets and the arithmetic that
 *    resolves them changed, so BOTH digests move and the event count rises
 *    300 -> 303. A `structure` move is expected here, not a warning sign: this
 *    is a content + collision-representation change, not a refactor.
 *    The BOT vector is deliberately NOT re-recorded and is byte-identical — it
 *    plays on `arena.lunar-rift`, whose cover is PROPS through `StaticWorld`
 *    and which has no asteroid placements at all. That is the corroboration
 *    that this pass changed asteroid collision and left the static-prop path
 *    alone.
 *  - 2026-08-21 (lock-cone widening): BOTH vectors re-recorded for the owner's
 *    ×1.5 widening of every hull's `sensors.coneDeg` (talon/interceptor 60 → 90,
 *    support 70 → 105, brawler 80 → 120 — see docs/COMBAT-REWORK.md). A wider
 *    cone changes WHICH ships acquire a lock on which ticks, so homing weapons
 *    become eligible earlier and more often; `structure` moves because the
 *    event stream's shape genuinely changes, not because anything was
 *    reordered. Scripted 303 → 311 events (more shots land inside the same 600
 *    ticks); bot 300 → 259 (fights resolve faster, so fewer exchanges fit the
 *    900-tick window). Both moves are the intended consequence of the content
 *    edit and nothing else in the sim was touched in this pass.
 *  - 2026-08-22: BOTH vectors re-recorded for two deliberate content changes
 *    landing together. (1) The owner's per-hull combat profiles
 *    (`core.combat.damageOutput` / `rateOfFire` on all four hulls, shipped
 *    intentionally hot for testing): the interceptor — the only hull either
 *    vector flies — fires its energy weapons at ×2.4 rate, so the scripted
 *    vector more than doubles its event stream (311 → 668) and the bot vector
 *    rises 259 → 310. (2) The lunar-rift He3-plant placement scale fix
 *    (3 → 1.5), which shrinks a prop the bot vector's ships route around and so
 *    moves the lunar vector on its own; the scripted vector plays ring-nebula
 *    and is blind to it. `structure` moves on both because shot cadence changes
 *    which ticks carry events — a real behaviour change, not a reordering.
 *  - 2026-08-23 (impact-feedback payload): BOTH vectors re-recorded on
 *    `structure` ONLY — `numeric` (b5e69888 / e230d911) and the event counts
 *    (668 / 310) are byte-identical on both. That is the whole signature of the
 *    change: `damage` and `shieldAbsorb` now carry an optional `weapon`
 *    ("beam" / "kinetic" / "missile") and `pos`, so a renderer can spark,
 *    detonate or electrify at the right place (see `sim/events.ts`). `weapon`
 *    is a STRING field, so `structureOf` folds it into its digest; `pos` is an
 *    object and is filtered out of both. Nothing in the sim READS either field
 *    — no tick, no amount, no ordering and no event count moved — which is
 *    exactly why the two float/count corroborations sit where they were.
 *  - 2026-08-24 (60 Hz tick rate): BOTH vectors re-recorded for SIM_TICK_RATE
 *    30 → 60 and the two rate-independence fixes that landed with it. DT here
 *    now derives from SIM_TICK_RATE and the vectors run the SAME SIM SECONDS
 *    (20 s scripted / 30 s bot), so the tick counts double (600 → 1200,
 *    900 → 1800). Everything moves, as it must: integration happens at half
 *    the step (different float rounding on every tick), CombatSystem's cycle
 *    timer now carries its sub-tick residual (weapons fire at their AUTHORED
 *    period instead of ceil(cycle/dt)·dt — up to +11% rate on 0.15 s-cycle
 *    weapons at the old quantization), and NavigationSystem's coast drag is
 *    dt-compensated. Event counts move with the extra shots and the doubled
 *    event-timestamp resolution, not because any rule changed.
 *  - 2026-11-13 (owner ship retune): BOTH vectors re-recorded for the owner's
 *    deliberate content pass — commit 81ffa50 "Update ships" (interceptor hull
 *    120 → 150 and its `core.combat.rateOfFire` profile kinetic/energy/hybrid
 *    2.45/2.4/0.45 → 2.25/1.25/1.25; brawler/support hulls and the
 *    `shield-mk1` tank retuned) plus the same-day "shields 4× more efficient"
 *    tanks on shield-mk2/mk3/skirmish (capacity ×4, recharge ×2.5). Both
 *    vectors fly only the interceptor, which carries no shield, so the shield
 *    changes are inert here; what moves them is the interceptor's laser firing
 *    at ~half its old rate into hulls that now take 25% longer to break.
 *    Scripted 635 → 384 events (fewer shots inside the same 1200 ticks); bot
 *    410 → 315 (fewer shots in the same 1800-tick window). `structure` moves because shot
 *    cadence changes which ticks carry events — a real behaviour change from
 *    content, not a reordering; no sim code changed in this re-record.
 *  - 2026-12-22 (Lunar Rift rebuilt in tools/arena-kit): the BOT vector only.
 *    New walls, floor, launch bays and props mean new collision triangles, and
 *    the bot routes ride 3 above the new floor, so every hull flies a slightly
 *    different line and the fights fall differently: 315 → 415 events. The
 *    scripted vector, which flies another arena, did not move; no sim code
 *    changed in this re-record.
 */

const DT = 1 / SIM_TICK_RATE;
const BENCH_MODE = "gamemode.fingerprint-bench";

let configs: ConfigService;

beforeAll(async () => {
  configs = await loadTestConfigs({ critChance: DEFAULT_CRIT_CHANCE });
  // Private mode so a shipped win condition can never cut a vector short. The
  // ARENAS are shipped on purpose: their asteroid fields and prop/navGraph
  // geometry are the very inputs the collision, spatial-hash and static-raycast
  // paths under refactor consume.
  const replaced = configs.replace({
    id: BENCH_MODE,
    type: "gamemode",
    version: 1,
    name: "Fingerprint Bench",
    teams: "5v5",
    launch: "online",
    winCondition: { type: "timeLimit", seconds: 3600 },
    eliminationEndsMatch: false,
    respawn: { enabled: false, delay: 0 },
    boundaryRule: { type: "warning" },
    rewards: { win: 0, loss: 0, perKill: 0 },
    bots: { defaultProfile: "bot.rookie", defaultShip: "ship.interceptor", backfillWaitMs: 10_000 },
  });
  if (!replaced.ok) throw new Error(`bench fixture rejected: ${JSON.stringify(replaced.errors)}`);
});

/** 32-bit FNV-1a. `shared` is browser-consumable, so no `node:crypto` here. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Quantize for the numeric digest. `JSON.stringify` would erase two things this
 * needs to keep: it renders -0 as "0" (velocity and up-vectors flip sign of zero
 * routinely) and both NaN and Infinity as "null" (which would read as a benign
 * diff instead of the breakage it is).
 */
function num(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "+Inf" : "-Inf";
  const rounded = Math.round(value * 1000) / 1000;
  if (rounded === 0) return Object.is(rounded, -0) ? "-0" : "0";
  return rounded.toFixed(3);
}

/** Discrete-only view: ids, ordering, enums. No float ever reaches this. */
function structureOf(snap: Snapshot, events: readonly SimEvent[]): string {
  const parts: string[] = [
    `t${snap.tick}`,
    `phase=${snap.phase}`,
    `winner=${String(snap.winnerTeam)}`,
    `scores=${snap.teamScores.map((s) => `${s.team}:${s.kills}:${s.captures}`).join(",")}`,
    // Array ORDER is the assertion — `World`'s id accessors sort ascending, so a
    // cache that returned a shared/unsorted array would surface right here.
    `ships=${snap.ships.map((s) => `${s.id}/${s.team}/${String(s.targetId)}/${s.locked ? 1 : 0}` +
      `/${s.modules.map((m) => `${m.hardpointIndex}:${m.moduleId}:${m.state}:${m.rounds ?? 0}:${m.channeling ? 1 : 0}`).join("|")}`).join(",")}`,
    `rocks=${snap.asteroids.map((a) => `${a.id}/${a.configId}/${a.state}`).join(",")}`,
    `proj=${snap.projectiles.map((p) => `${p.id}/${p.kind}`).join(",")}`,
    `decoys=${snap.decoys.map((d) => `${d.id}/${d.team}`).join(",")}`,
    `flags=${snap.flags.map((f) => `${f.id}/${f.team}/${f.state}/${String(f.carrierId)}`).join(",")}`,
    // Optional keys are omitted by JSON.stringify, so presence is spelled out.
    `lobby=${snap.lobbyRemainingSec === undefined ? "absent" : "present"}`,
  ];
  for (const ev of events) {
    const ids = Object.entries(ev)
      .filter(([k, v]) => k !== "type" && (typeof v === "string" || typeof v === "boolean" || Number.isInteger(v)))
      .map(([k, v]) => `${k}=${String(v)}`)
      .sort()
      .join(";");
    parts.push(`e:${ev.type}{${ids}}`);
  }
  return parts.join("\n");
}

/** Quantized float view: the same stream, numbers only. */
function numericOf(snap: Snapshot, events: readonly SimEvent[]): string {
  const parts: string[] = [`elapsed=${num(snap.elapsed)}`, `countdown=${num(snap.countdownRemaining)}`];
  for (const s of snap.ships) {
    parts.push(
      `s${s.id}=${num(s.pos.x)},${num(s.pos.y)},${num(s.pos.z)},${num(s.heading)},${num(s.pitch)},` +
        `${num(s.up.x)},${num(s.up.y)},${num(s.up.z)},${num(s.hull)},${num(s.throttle)},${num(s.lockProgress)}`,
    );
    for (const m of s.modules) {
      parts.push(`  m${m.hardpointIndex}=${num(m.energy)},${num(m.stateTimer)},${num(m.cycleTimer)},${num(m.shieldPool)}`);
    }
  }
  for (const p of snap.projectiles) parts.push(`p${p.id}=${num(p.pos.x)},${num(p.pos.y)},${num(p.pos.z)}`);
  for (const ev of events) {
    const nums = Object.entries(ev)
      .filter(([k, v]) => k !== "type" && typeof v === "number" && !Number.isInteger(v))
      .map(([k, v]) => `${k}=${num(v as number)}`)
      .sort()
      .join(";");
    if (nums) parts.push(`e:${ev.type}{${nums}}`);
  }
  return parts.join("\n");
}

interface Fingerprint {
  structure: string;
  numeric: string;
  /** Cheap corroboration, so a digest collision cannot hide a change. */
  events: number;
  ticks: number;
}

function fingerprint(snap: Snapshot, events: readonly SimEvent[], ticks: number): Fingerprint {
  const structure = structureOf(snap, events);
  const numeric = numericOf(snap, events);
  // A NaN anywhere is breakage, not drift — say so plainly rather than letting
  // it ride inside a digest nobody can read.
  expect(structure, "structure stream went non-finite").not.toContain("NaN");
  expect(numeric, "numeric stream went non-finite").not.toMatch(/NaN|Inf/);
  return { structure: fnv1a(structure), numeric: fnv1a(numeric), events: events.length, ticks };
}

/**
 * VECTOR 1 — scripted, bot-free, on the shipped asteroid field. No RNG consumer
 * runs, so this is pure sim sequencing: spawn order, spatial-hash query order,
 * collision resolution order, projectile stepping.
 */
function scriptedVector(ticks: number): Fingerprint {
  const sim = new ArenaSimulation(configs, "arena.ring-nebula", BENCH_MODE, 20_260_816);
  const fitting = configs.get<ShipConfig>("ship", "ship.interceptor")!.defaultFitting;
  const ids: EntityId[] = [];
  for (let team = 0; team < 2; team++) {
    for (let slot = 0; slot < 3; slot++) ids.push(sim.spawnPlayer("ship.interceptor", fitting, team));
  }
  const events: SimEvent[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    // A fixed, per-ship-distinct order script: closed form, no RNG, and it turns
    // the ships into each other so weapons actually fire and collide.
    for (let i = 0; i < ids.length; i++) {
      sim.applyOrder(ids[i]!, {
        kind: "flight",
        throttle: i % 2 === 0 ? 1 : 0.6,
        turn: ((i + 1) % 3) - 1,
        pitchStick: tick % 90 < 45 ? 0.25 : -0.25,
        boost: false,
        fire: tick % 7 === 0,
      });
    }
    sim.tick(DT);
    events.push(...sim.getEvents());
  }
  return fingerprint(sim.snapshot(), events, ticks);
}

/**
 * VECTOR 2 — ten bots on the CTF terrain. Adds everything vector 1 cannot see:
 * bot decision ordering, `buildBotContext`, the recovery/rest-surface path, and
 * `StaticWorld.raycast` against real prop geometry (which is where the slab-test
 * unroll lives).
 */
function botVector(ticks: number): Fingerprint {
  clearRoleAllocationCache();
  const seed = 20_260_816;
  const mode = "gamemode.practice-ctf-5v5";
  const sim = new ArenaSimulation(configs, "arena.lunar-rift", mode, seed);
  const gamemode = configs.get<GamemodeConfig>("gamemode", mode)!;
  const profiles = ["bot.flagrunner", "bot.aggressive", "bot.cautious", "bot.rookie"]
    .map((id) => configs.get<BotprofileConfig>("botprofile", id)!);
  const ship = configs.get<ShipConfig>("ship", gamemode.bots!.defaultShip!)!;
  const drivers: Array<{ id: EntityId; driver: BotDriver }> = [];
  for (let team = 0; team < 2; team++) {
    for (let slot = 0; slot < 5; slot++) {
      const id = sim.spawnPlayer(ship.id, ship.defaultFitting, team);
      drivers.push({
        id,
        driver: new BotDriver({
          entityId: id,
          profile: profiles[(team * 5 + slot) % profiles.length]!,
          configs,
          rng: deriveRng(seed, id),
          arenaBounds: sim.world.arena.bounds,
          staticWorld: sim.world.staticWorld,
          navRoute: sim.world.navRoute,
          visualRadius: Math.max(ship.collider.radius, (ship.render.modelScale ?? ship.collider.radius * 2) / 2),
        }),
      });
    }
  }
  const events: SimEvent[] = [];
  let nowMs = 0;
  for (let tick = 0; tick < ticks && !sim.isEnded; tick++) {
    nowMs += DT * 1000;
    const snapshot = sim.snapshot();
    for (const entry of drivers) {
      if (!sim.hasShip(entry.id)) continue;
      for (const order of entry.driver.update(snapshot, nowMs)) sim.applyOrder(entry.id, order);
    }
    sim.tick(DT);
    events.push(...sim.getEvents());
  }
  return fingerprint(sim.snapshot(), events, ticks);
}

describe("golden sim fingerprint", () => {
  // 2026-08-20: re-recorded for the heat deletion. Both digests move for two
  // reasons that cannot be separated — the per-module `heat` field left the
  // fingerprint's numeric line, and weapons no longer lock themselves out, so
  // the same script now fires more shots over the same 600 ticks.
  it("pins the scripted asteroid-field vector", () => {
    const fp = scriptedVector(20 * SIM_TICK_RATE); // 20 s of sim, as always
    expect(fp).toEqual({
      structure: "6acbcac8",
      numeric: "707686c6",
      events: 384,
      ticks: 20 * SIM_TICK_RATE,
    });
  });

  // 900 ticks = 30 s of sim. Long enough for the bots to close, engage and take
  // damage, so the vector actually carries an event stream rather than a static
  // opening formation; still under three seconds of wall time.
  //
  // 2026-08-19: re-recorded for the CTF hangar-bay spawn overhaul, which moves
  // this vector three ways at once, all deliberate:
  //   1. lunar-rift's pads spread apart (x ±52/±26/0) and each gained an
  //      enclosing hangar-bay prop with full triangle collision;
  //   2. `arena.spawnLaunch` enables the launch sequence on this arena — every
  //      pad spawn holds 3 s (damage-protected) and is sim-flown out of the bay
  //      at 50% throttle before its pilot (bot or human) gets control;
  //   3. the same landing carries the autocannon −20% / laser +30% rebalance.
  // Events fell 389 → 252 because ~6 s of each ship's early match is now a
  // protected hold+launch rather than combat. The interim `events: 3` noted by
  // the balance pass (bots stuck INSIDE not-yet-launching hangars) was the bug
  // the launch sequence exists to fix — 252 was bots flying out and fighting.
  //
  // Same day, follow-up: the spawn line moved further back from the flags
  // (z ±278 → ±310, hangars with it), so the teams start 64 units further
  // apart and close for longer before contact — 252 → 167 events in the same
  // 900-tick window, combat merely starting later, not thinner.
  //
  // 2026-08-18: re-recorded for the cinematic launch retiming. The 3 s pad hold
  // now spends only its first 1.5 s pinned; the rest is a sim-flown run at FULL
  // throttle (was 50%), and control returns on the countdown's own zero instead
  // of when 22 u of runway had been covered. Every ship therefore leaves its bay
  // faster and is flying under bot control ~1.5 s earlier, so the teams close
  // sooner and 167 → 300 events fit the same 900-tick window. Both digests move,
  // as they must: this changes when and how fast every hull moves.
  //
  // 2026-08-20: re-recorded for the heat deletion — see the note on the
  // scripted vector above. The event count is unchanged at 300; only the
  // digests move.
  //
  // 2026-12-25: `structure` alone re-recorded, in both vectors: `projectileFired`
  // now names the mount that fired (`hardpointIndex`). Same events, same numbers.
  //
  // Same day: re-recorded for the kill cam. The CTF respawn delay went from 4 to
  // 5 s, so a shot-down bot is back a second later: 415 → 393 events.
  //
  // 2026-12-26: re-recorded for the critical strikes, which these vectors run at the
  // shipped one hit in ten: 15 of its 117 gun hits, so ships die sooner and are back
  // sooner, 393 → 430 events. None of the scripted vector's 11 hits happens to be one,
  // so it stands, and with the chance at 0 so did this one.
  it("pins the ten-bot lunar-rift vector", () => {
    const fp = botVector(30 * SIM_TICK_RATE); // 30 s of sim, as always
    expect(fp).toEqual({
      structure: "12968c8d",
      numeric: "9fb926ec",
      events: 430,
      ticks: 30 * SIM_TICK_RATE,
    });
  }, 120_000);

  it("is reproducible within a process, which is the weaker property", () => {
    expect(scriptedVector(60)).toEqual(scriptedVector(60));
  });
});
