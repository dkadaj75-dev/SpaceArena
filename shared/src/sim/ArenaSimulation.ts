import type { ConfigService } from "../core/ConfigService.js";
import { resolveCosmeticFor } from "../content/cosmetics.js";
import type { ArenaConfig, GamemodeConfig, ShipConfig, TuningConfig } from "../schemas/index.js";
import type { EntityId, FlagState, ModuleState, ShipCore, TargetRef } from "./components.js";
import type { SimEvent } from "./events.js";
import type { Order } from "./orders.js";
import { carrierArena } from "./carriers.js";
import { clamp, wrapAngle } from "./math.js";
import { deriveRng } from "./rng.js";
import { matchCountdownSecOf, matchLeadInSecOf } from "./tuningDefaults.js";
import { reresolveShipsUsingConfig } from "./reresolveShip.js";
import { spawnAsteroid, spawnShipFromConfig } from "./spawn.js";
import { abilitySystem } from "./systems/AbilitySystem.js";
import { collisionSystem } from "./systems/CollisionSystem.js";
import { cleanupSystem } from "./systems/CleanupSystem.js";
import { ctfSystem, returnFlagHome, tryCapture } from "./systems/CtfSystem.js";
import { repairSteps, repairSystem } from "./systems/RepairSystem.js";
import { combatSystem, latchFireState } from "./systems/CombatSystem.js";
import { energySystem } from "./systems/EnergySystem.js";
import { jettisonSystem } from "./systems/JettisonSystem.js";
import { moduleSystem } from "./systems/ModuleSystem.js";
import { navigationSystem } from "./systems/NavigationSystem.js";
import { projectileSystem } from "./systems/ProjectileSystem.js";
import { targetingSystem } from "./systems/TargetingSystem.js";
import { World } from "./World.js";

export interface ModuleSnapshot {
  moduleId: string;
  /** Hardpoint index this module occupies (stable; toggle addresses by this). */
  hardpointIndex: number;
  state: ModuleState;
  /** Dynamic rounds remaining; 0 for weapons without a clip. */
  rounds?: number;
  /** This module's OWN energy charge (boost tank, shield reserve, …). */
  energy: number;
  /**
   * Resolved capacity of this module's energy tank, already multiplied by the
   * hull. **0 means the module has no energy ring at all.**
   */
  energyCapacity: number;
  stateTimer: number;
  cycleTimer: number;
  /**
   * True while a `fire.mode: "continuous"` weapon is channelling. The client
   * draws its persistent beam from this flag alone — a channel emits one fire
   * event when it starts and none afterwards, so there is no per-shot event
   * stream to render from. Always false for `held`/`semi` modules.
   */
  channeling: boolean;
  /**
   * Shield absorb reservoir — the charge left in a MITIGATION module's tank, and
   * 0 for everything else. Redundant with {@link ModuleSnapshot.energy} by
   * construction (it is the same number for a shield), and kept as its own field
   * because the hull's shield arc and the ship visuals want "how much shielding
   * is up" without resolving each module's config to ask which tanks count.
   */
  shieldPool: number;
}

export interface ShipSnapshot {
  id: EntityId;
  team: number;
  /** Bubble position; `y` is the vertical axis (BUBBLE.md §A). */
  pos: { x: number; y: number; z: number };
  /** Authoritative collision radius used by navigation clearance. */
  colliderRadius?: number;
  /** A building to defend rather than a ship, see {@link ArenaSimulation.spawnStructure}. */
  structure?: true;
  heading: number;
  /** Nose elevation in radians, positive climbing. */
  pitch: number;
  /**
   * Authoritative ship-up axis (unit, ⊥ nose) — the roll degree of freedom the
   * two Euler coordinates cannot carry. Everything that renders or plans in the
   * ship's frame (hull pose, chase camera, radar, bots) must read THIS rather
   * than reconstructing an up from heading/pitch, which is exactly the lossy
   * step that produced the steep-pitch barrel roll.
   */
  up: { x: number; y: number; z: number };
  hull: number;
  hullMax: number;
  targetId: EntityId | null;
  /**
   * Seconds left on this ship's pad hold (the 3-2-1-0 a respawn shows), 0 once
   * control has returned. Display with `Math.ceil`.
   */
  launchHold?: number;
  /**
   * True while the SIM is flying this hull — pinned on the pad or on its launch
   * run — so the pilot's orders are being dropped. Distinct from
   * {@link launchHold}, which is only the visible countdown: the opening wave's
   * hold is the match countdown, so those ships fly a run with `launchHold` at
   * 0. Presentation (the hangar establishing shot, the launch cue) keys off
   * THIS, and `throttle` separates the pinned half from the run.
   */
  launchLocked?: boolean;
  /**
   * Commanded throttle 0..1 — the ship's actual FlightState value, 0 when it has
   * none (unordered or move-order driven). Client signals read this instead of
   * inferring engine output from per-snapshot displacement.
   */
  throttle: number;
  /** Authoritative velocity, used by predictive bot steering. */
  velocity?: { x: number; y: number; z: number };
  /** Resolved sensor range; exposes no information beyond normal lock rules. */
  sensorRange?: number;
  /**
   * Lock progress on `targetId`, normalized 0..1 of the ship's resolved
   * `sensors.lockTimeSec` (FLIGHT.md §2) — the reticle ring reads this directly
   * so the HUD never needs the ship's stat block.
   */
  lockProgress: number;
  /** True while the lock is complete; weapons only fire in this state. */
  locked: boolean;
  /**
   * Fraction of top speed a slowing ray is currently taking off this hull, 0..1
   * (owner 2026-08-22). ABSENT or 0 both mean "flying free", so every consumer
   * reads `slowFactor ?? 0` and a hand-built snapshot in a test does not have to
   * know the field exists.
   *
   * Replicated because BOTH sides need it and neither can derive it: a remote
   * client draws the slowed hull's effect from it, and the local client's own
   * predictor folds it into the same multiplier boost uses, or it would predict
   * a speed the server never gives.
   */
  slowFactor?: number;
  /**
   * Equipped paint (`cosmetic.*`), or ABSENT for the hull's authored look. The
   * renderer receives the target hull's base paint for absent or stale ids — the
   * standard paint exists so a shop selection is never undefined, not so it can
   * mean different pixels. Validated at the spawn seam (offline) and again by
   * the room (online); a snapshot never carries an id the pack does not have.
   */
  cosmeticId?: string;
  modules: ModuleSnapshot[];
}

export interface AsteroidSnapshot {
  id: EntityId;
  configId: string;
  pos: { x: number; y: number; z: number };
  /** The rock's NOMINAL radius: the unit its shape field is expressed in. */
  radius: number;
  /**
   * Index in `arena.asteroidPlacements`. The identity a CLIENT can share with
   * the sim — entity ids are allocated per-World and an online client rebuilds
   * this list straight from the arena — so tumble/pose derive from it.
   */
  placementIndex?: number;
  /** Authored placement yaw the tumble is layered on top of. */
  rotationY?: number;
  /**
   * Best single-SPHERE stand-in for the rock, for consumers that cannot carry
   * the real surface: the mean surface radius. Gameplay collision, projectile
   * sweeps and sim line-of-sight all use the authored shape instead; this is
   * what the bots' snapshot-only cover/LoS reasoning collapses it to.
   */
  colliderRadius?: number;
  /**
   * Bounding sphere of the drawn rock. What anything AVOIDING the rock should
   * steer around, since nothing outside it can be solid.
   */
  boundRadius?: number;
  state: string;
}

/**
 * A drifting jettisoned countermeasure pod. Replicated so remote
 * clients can render the lure and see why their missiles turned.
 */
export interface DecoySnapshot {
  id: EntityId;
  team: number;
  pos: { x: number; y: number; z: number };
  radius: number;
  /** Remaining life as a 0..1 fraction, for a burn-out fade. */
  lifeFraction: number;
}

/**
 * A capture-the-flag flag (owner 2026-07-31), with everything a HUD, a renderer
 * or a bot needs to play the objective: where it is, who has it, how long a
 * dropped one has left, and the wake behind it.
 */
export interface FlagSnapshot {
  id: EntityId;
  /** The team it BELONGS to (defends it), not the team holding it. */
  team: number;
  state: FlagState;
  carrierId: EntityId | null;
  pos: { x: number; y: number; z: number };
  /** Base position — where it returns to and where its owners score. */
  home: { x: number; y: number; z: number };
  baseRadius: number;
  /** Contact radius for taking or returning this flag. */
  pickupRadius?: number;
  /** Seconds left before a dropped flag returns itself; 0 when not dropped. */
  dropRemaining: number;
  /** Wake positions, oldest first. Empty while the flag is home. */
  trail: { x: number; y: number; z: number }[];
}

/** One of the arena's repair gates, as a renderer or a pilot needs it. */
export interface RepairGateSnapshot {
  pos: { x: number; y: number; z: number };
  radius: number;
  heading: number;
  /** Whose ships it serves, or null for anyone's. */
  team: number | null;
  /** The ship it is mending right now. */
  patientId: EntityId | null;
  /** 1 = ready. Runs down over a repair and back up over the cooldown. */
  charge: number;
}

export interface ProjectileSnapshot {
  id: EntityId;
  kind: "kinetic" | "missile";
  pos: { x: number; y: number; z: number };
  heading: number;
  /** Authoritative 3D travel vector; omitted by remote wire snapshots. */
  velocity?: { x: number; y: number; z: number };
}

/**
 * Match phase. `countdown` is the frozen 3-2-1 lead-in every match opens with
 * (`tuning.matchCountdownSec`); `elapsed` only starts moving at `live`.
 */
export type MatchPhase = "waiting" | "countdown" | "live" | "ended";

/**
 * Slack on the countdown's zero test, in seconds. The fixed step is `1/30`, which
 * is not representable in binary, so subtracting it 90 times from 3 leaves a
 * few hundred attoseconds behind — enough to cost a 91st frozen tick and to leave
 * `countdownRemaining` at 4e-16 rather than 0 for a whole tick. Any threshold far
 * below one tick and far above the accumulated error does the job identically on
 * every machine (IEEE-754 doubles are deterministic), which is what matters:
 * every sim built from the same pack picks the same tick.
 */
const COUNTDOWN_EPSILON = 1e-9;

/**
 * A pad is not merely free when collision spheres do not quite touch. Respawning
 * into that sliver makes the next collision tick look like a spawn-kill, so keep
 * a small, radius-relative buffer around both hulls. It deliberately scales with
 * the content's colliders: changing a hull size cannot quietly invalidate this
 * placement rule.
 */
const SPAWN_CLEARANCE_FACTOR = 1.1;

/**
 * Launch sequence (CTF hangar spawns, but applied to every pad spawn so the
 * rule is one rule). A freshly spawned ship gets {@link SPAWN_HOLD_SEC} of hold
 * — the 3-2-1-0 the HUD shows — split in two:
 *
 *  - while more than {@link LAUNCH_RUN_SEC} is left the ship is PINNED to its
 *    pad pose at zero throttle;
 *  - the last {@link LAUNCH_RUN_SEC} is the RUN: the sim flies the ship out of
 *    the bay itself at {@link LAUNCH_THROTTLE} along the spawn heading. The
 *    pilot is still locked out, and the run is sized so the ~15u bay interior
 *    is behind the ship by the time the hold reaches zero.
 *
 * Control returns the instant the hold hits 0 — that beat is the whole point of
 * the countdown, so nothing is allowed to extend it. Damage protection is the
 * one thing that outlives it: a ship still crossing its own bay mouth cannot
 * fight, so {@link tickLaunchProtection} keeps it untouchable for the rest of
 * {@link LAUNCH_CLEAR_DIST} of runway.
 *
 * The initial wave enrolls with hold 0 — the match's own 3-2-1 countdown IS
 * their hold, and the countdown phase runs no physics, so they are pinned by it
 * for free — and flies its run on the first live ticks. Respawns and mid-match
 * joiners hold the full {@link SPAWN_HOLD_SEC} individually.
 */
const SPAWN_HOLD_SEC = 3;
export const LAUNCH_RUN_SEC = 1.5;
/**
 * Full throttle, not a half-throttle glide: the run has a fixed 1.5 s to put the
 * bay behind the ship. Boost is deliberately NOT used — a fresh hull's booster
 * module spawns retracted, so asking for it would either do nothing or drain a
 * tank the pilot is about to want.
 */
const LAUNCH_THROTTLE = 1;
const LAUNCH_CLEAR_DIST = 22;
/**
 * Cap on the post-handover protection. A blocked bay must never leave a ship
 * invulnerable forever, and by this point it has had control for that whole
 * time anyway.
 */
const LAUNCH_PROTECT_MAX_SEC = 2.5;

/** One team's running kill count (frag-limit scoreboards; draws stay visible). */
export interface TeamScore {
  team: number;
  kills: number;
  /**
   * Flag captures (owner 2026-07-31). Always present, always 0 outside a
   * capture-the-flag mode — a scoreboard that has to ask "is this CTF?" before
   * reading a number is a scoreboard that will read the wrong one.
   */
  captures: number;
}

export interface Snapshot {
  tick: number;
  elapsed: number;
  phase: MatchPhase;
  /**
   * Kill count per team that has ever fielded a ship, ascending by team id.
   * Kills credit the KILLER's team (`entityDestroyed.killerId`); environment
   * deaths (asteroids, boundary) credit nobody. Drives the top-of-screen
   * team scoreboard and the `fragLimit` win condition alike.
   */
  teamScores: TeamScore[];
  /**
   * Seconds left on the start countdown, `0` once the match is live. Display
   * with `Math.ceil` — the sim emits a `countdownTick` event on each whole-second
   * boundary so a HUD never has to detect the edge itself.
   */
  countdownRemaining: number;
  /** Online room lobby wait; absent from the standalone simulation. */
  lobbyRemainingSec?: number;
  winnerTeam: number | null;
  ships: ShipSnapshot[];
  asteroids: AsteroidSnapshot[];
  projectiles: ProjectileSnapshot[];
  decoys: DecoySnapshot[];
  /** Capture-the-flag flags; empty in every other mode. */
  flags: FlagSnapshot[];
  /** Present only where the arena has gates, in authored order. */
  repairGates?: RepairGateSnapshot[];
}

/** Element-wise id-list equality — both lists are ascending, so order counts. */
function sameIds(a: readonly EntityId[], b: readonly EntityId[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Facade wrapping a {@link World} and the fixed system pipeline. Built from arena
 * + gamemode configs; identical on client and server. Deterministic given the
 * same seed + order stream + dt sequence.
 *
 * ## Start countdown (`tuning.matchCountdownSec`)
 *
 * A match opens in the `countdown` phase and only reaches `live` once the timer
 * has been ticked down IN SIM TIME. The mechanic is deliberately "suspend the
 * integration", not "reject the orders":
 *
 *  - `NavigationSystem` and `ModuleSystem` still run, but with **dt = 0**, so a
 *    flight order is drained and STORED in its `FlightState` while heading,
 *    pitch, velocity and position are mathematically untouched. A player (or
 *    bot) holding full throttle through the countdown therefore accelerates on
 *    the very first live tick instead of losing a beat re-sending the order.
 *    Draining rather than queueing also means a mashed module button toggles
 *    once per press, not N times at GO.
 *  - Nothing else runs: no targeting, no combat, no projectiles, no collisions,
 *    no win-condition evaluation. Ships cannot move and cannot fire, and no lock
 *    can warm up early.
 *  - `elapsed` (match time, and the `timeLimit` win condition) starts at GO;
 *    `tick` counts every processed tick, countdown included.
 *
 * Determinism is trivial here — the countdown reads no RNG and no clock — so two
 * sims built from the same pack and fed the same dt sequence reach `live` on the
 * same tick, which is the whole point of moving this into the sim.
 *
 * System run order while live (documented, order matters):
 *   1. NavigationSystem  — apply move/flight orders, steer/avoid, boost
 *   2. ModuleSystem      — toggle orders + deploy/retract timers
 *   3. TargetingSystem   — resolve TargetRef + advance/drain the sensor lock
 *   4. CombatSystem      — auto-fire beams/kinetics/missiles (lock+range+LoS)
 *   5. EnergySystem      — per-module tanks (drain/refill, flameout)
 *   6. ProjectileSystem  — move/home/expire/hit
 *   7. CollisionSystem   — ship-asteroid, ship-ship, boundary
 *   8. CleanupSystem     — remove destroyed ships
 */
export class ArenaSimulation {
  readonly world: World;
  private elapsed = 0;
  private tickNo = 0;
  private phase: MatchPhase;
  private countdownRemaining: number;
  /** How much of it is counted aloud; the opening film comes before that. */
  private readonly countdownBeats: number;
  /** Whole-second value last announced by a `countdownTick` event (-1 = none yet). */
  private lastCountdownAnnounced = -1;
  private winnerTeam: number | null = null;
  /** Live rock ids the static broadphase layer was last built from (see `tick`). */
  private staticRocks: EntityId[] = [];
  private staticCellSize = -1;
  private readonly teamScores = new Map<number, number>();
  /** Flag captures per team (capture-the-flag only). */
  private readonly teamCaptures = new Map<number, number>();
  private readonly teamsEverPresent = new Set<number>();
  private destroyedShips = 0;
  /**
   * What each live ship was spawned AS, kept so `gamemode.respawn` can rebuild
   * it after a death — same ship, same fitting, same entity id.
   */
  private readonly spawnRecords = new Map<
    EntityId,
    {
      shipId: string;
      fitting: readonly (string | null)[];
      team: number;
      /** Equipped paint, kept with the record so a respawn comes back wearing it. */
      cosmeticId?: string;
      /** The pad this ship was given by name; it comes back to the same one. */
      pad?: ArenaConfig["spawnPoints"][number];
    }
  >();
  /** Deaths waiting out `respawn.delay`, in death order. */
  private readonly pendingRespawns: { entityId: EntityId; timer: number }[] = [];
  /** Deterministic spawn-point picker for respawns (own stream off the session seed). */
  private readonly respawnRng: () => number;
  /** Ships the sim is still flying — pad hold or launch run (launch-sequence doc above). */
  private readonly launchSequences = new Map<EntityId, { hold: number; run: number; sx: number; sz: number; heading: number }>();
  /**
   * Ships whose pilot has control back but which are still damage-protected
   * until they are clear of their own bay. Disjoint from
   * {@link launchSequences} — an id moves from one to the other exactly once.
   */
  private readonly launchProtection = new Map<EntityId, { sx: number; sz: number; sec: number }>();
  /**
   * Initial placement belongs to a TEAM, not to the world-wide entity counter.
   * A side joining after deaths (or after the other side filled its pads) must
   * still begin at its own first authored point and walk its own authored order.
   */
  private readonly nextInitialSpawnByTeam = new Map<number, number>();

  constructor(
    private readonly configs: ConfigService,
    arenaId: string,
    gamemodeId: string,
    seed = 1,
  ) {
    const authored = configs.get<ArenaConfig>("arena", arenaId);
    if (!authored) throw new Error(`unknown arena: ${arenaId}`);
    const gamemode = configs.get<GamemodeConfig>("gamemode", gamemodeId);
    if (!gamemode) throw new Error(`unknown gamemode: ${gamemodeId}`);
    const arena = carrierArena(configs, authored, gamemode);
    const tuning = configs.getAll<TuningConfig>("tuning")[0];
    if (!tuning) throw new Error("no tuning config loaded");

    this.world = new World(configs, tuning, arena, gamemode, seed);
    // Its own derived stream: respawn placement must not perturb any other
    // seeded randomness (bot decisions, spawn scatter) and vice versa.
    this.respawnRng = deriveRng(seed, 0x5e5f);

    // Resolved once at construction, NOT per tick: a tuning hot-reload halfway
    // through a countdown must not lengthen the lead-in one client is already
    // counting down (the offline World re-resolves tuning by id every access).
    this.countdownRemaining = matchLeadInSecOf(tuning, gamemode);
    this.countdownBeats = matchCountdownSecOf(tuning);
    this.phase = this.countdownRemaining > 0 ? "countdown" : "live";

    arena.asteroidPlacements.forEach((p, index) => {
      spawnAsteroid(this.world, configs, p.asteroidId, p.position, p.scale ?? 1, index, p.rotation ?? 0);
    });
    this.spawnFlags(arena, gamemode);
  }

  /**
   * Stand up one flag per authored base (owner 2026-07-31). Only a gamemode with
   * a `ctf` block does this: an arena may carry flag bases and still be played
   * as a deathmatch, in which case they are scenery the sim never touches.
   *
   * A team with no base simply has no flag. That is a content mistake rather
   * than a crash — the match is still playable, it just cannot be won on
   * captures — so it is left to the content gate to complain about.
   */
  private spawnFlags(arena: ArenaConfig, gamemode: GamemodeConfig): void {
    const rules = gamemode.ctf;
    if (!rules) return;
    for (const base of arena.flagBases ?? []) {
      const home = { x: base.position.x, y: base.position.y ?? 0, z: base.position.z };
      const id = this.world.createEntity();
      this.world.transforms.set(id, {
        pos: { ...home },
        heading: 0,
        pitch: 0,
        up: { x: 0, y: 1, z: 0 },
      });
      this.world.flags.set(id, {
        team: base.team,
        state: "home",
        carrierId: null,
        dropTimer: 0,
        home,
        baseRadius: base.radius,
        pickupRadius: rules.pickupRadius,
        trail: [],
      });
    }
  }

  /**
   * Spawn a ship for `team` at the next free spawn point for that team.
   * `spawnPointId` pins the ship to one authored pad, now and on every respawn.
   */
  spawnPlayer(
    shipId: string,
    fitting: readonly (string | null)[],
    team: number,
    cosmeticId?: string | null,
    spawnPointId?: string,
  ): EntityId {
    const pad = this.world.arena.spawnPoints.find((sp) => sp.id !== undefined && sp.id === spawnPointId);
    const sp = pad ?? this.selectInitialSpawn(team, this.spawnRadiusFor(shipId));
    this.teamsEverPresent.add(team);
    const id = spawnShipFromConfig(
      this.world,
      this.configs,
      shipId,
      fitting,
      team,
      sp.position,
      sp.heading,
      sp.pitch ?? 0,
    );
    this.spawnRecords.set(id, { shipId, fitting, team, cosmeticId: this.paintFor(shipId, cosmeticId), pad });
    // The pre-match wave's hold is the match countdown itself; a mid-match
    // joiner sits out the full pad hold like any respawn.
    this.enrollLaunch(id, sp.position, sp.heading, this.phase === "live" ? SPAWN_HOLD_SEC : 0);
    return id;
  }

  /**
   * Immediately complete every pad hold / launch run, handing control over now.
   * Host/test escape hatch — a scripted scenario (or a test teleporting ships)
   * must not fight the sequence's pose pinning and damage protection.
   */
  releaseLaunchSequences(): void {
    for (const id of this.launchSequences.keys()) this.world.launchProtected.delete(id);
    for (const id of this.launchProtection.keys()) this.world.launchProtected.delete(id);
    this.launchSequences.clear();
    this.launchProtection.clear();
  }

  private enrollLaunch(id: EntityId, position: { x: number; z: number }, heading: number, hold: number): void {
    // Only arenas whose pads sit inside bays run the sequence (arena.spawnLaunch)
    // — on an open pad the hold would just be a free shot at a frozen ship.
    if (!this.world.arena.spawnLaunch) return;
    this.launchSequences.set(id, { hold, run: LAUNCH_RUN_SEC, sx: position.x, sz: position.z, heading });
    this.world.launchProtected.add(id);
  }

  /**
   * Hold-then-launch, run first thing on every live tick so it wins over any
   * queued player/bot order: queued orders for enrolled ships are dropped and
   * the FlightState is overwritten outright — navigation then integrates the
   * forced inputs like any other tick, so the run stays deterministic and
   * collision-aware (a blocked bay still slides along the wall).
   *
   * The run is time-boxed rather than distance-boxed: control has to come back
   * on the countdown's own beat, so a ship that failed to clear its bay is
   * handed over anyway and merely stays protected a while longer.
   */
  private tickLaunchSequences(dt: number): void {
    this.tickLaunchProtection(dt);
    if (this.launchSequences.size === 0) return;
    this.world.dropOrdersFor(this.launchSequences);
    for (const [id, seq] of this.launchSequences) {
      const tf = this.world.transforms.get(id);
      if (!this.world.isAlive(id) || !tf) {
        this.launchSequences.delete(id);
        this.world.launchProtected.delete(id);
        continue;
      }
      if (this.world.carriers) {
        // The deck takes the ship along (see `tick`), and its pad with it.
        const team = this.world.teams.get(id)!.team;
        const pad = { x: seq.sx, z: seq.sz };
        seq.heading = wrapAngle(seq.heading + this.world.carriers.carry(team, pad));
        seq.sx = pad.x;
        seq.sz = pad.z;
      }
      // A fresh spawn has no FlightState until its first order — the launch
      // run IS its first order, so create the held state the way navigation
      // would.
      let flight = this.world.flightStates.get(id);
      if (!flight) {
        flight = { throttle: 0, turn: 0, pitchStick: 0, boost: false, fire: false, firePrev: false, triggers: 0 };
        this.world.flightStates.set(id, flight);
      }
      flight.turn = 0;
      flight.pitchStick = 0;
      flight.aim = undefined;
      flight.boost = false;
      flight.fire = false;
      flight.firePrev = false;
      flight.triggers = 0;
      // Pinned while the hold has more than the run left on it. Clamped DOWN to
      // `run` rather than to 0 so the two clocks meet exactly, whatever `dt` is:
      // from here they drain together and reach zero on the same tick.
      if (seq.hold > seq.run) {
        seq.hold = Math.max(seq.run, seq.hold - dt);
        flight.throttle = 0;
        // Pin the pad pose: static contacts must not walk a held ship around.
        tf.pos.x = seq.sx;
        tf.pos.z = seq.sz;
        tf.heading = seq.heading;
        const vel = this.world.velocities.get(id);
        if (vel) { vel.x = 0; vel.y = 0; vel.z = 0; }
        continue;
      }
      // The run. Heading stays pinned so the ship cannot be nudged off the bay
      // axis by a wall graze, but position is integrated normally — a blocked
      // mouth slides along the wall instead of clipping through it.
      seq.hold = Math.max(0, seq.hold - dt);
      seq.run -= dt;
      flight.throttle = LAUNCH_THROTTLE;
      tf.heading = seq.heading;
      if (seq.run <= 0) {
        this.launchSequences.delete(id);
        this.launchProtection.set(id, { sx: seq.sx, sz: seq.sz, sec: 0 });
      }
    }
  }

  /**
   * Damage protection for a ship that already has control back. It is still
   * crossing its own bay mouth with no room to manoeuvre, so it stays
   * untouchable until {@link LAUNCH_CLEAR_DIST} of runway is behind it — or
   * until {@link LAUNCH_PROTECT_MAX_SEC}, which frees a ship the geometry has
   * trapped rather than leaving it invulnerable in the fight.
   */
  private tickLaunchProtection(dt: number): void {
    if (this.launchProtection.size === 0) return;
    for (const [id, prot] of this.launchProtection) {
      const tf = this.world.transforms.get(id);
      if (!this.world.isAlive(id) || !tf) {
        this.launchProtection.delete(id);
        this.world.launchProtected.delete(id);
        continue;
      }
      prot.sec += dt;
      const dx = tf.pos.x - prot.sx;
      const dz = tf.pos.z - prot.sz;
      if (dx * dx + dz * dz >= LAUNCH_CLEAR_DIST * LAUNCH_CLEAR_DIST || prot.sec >= LAUNCH_PROTECT_MAX_SEC) {
        this.launchProtection.delete(id);
        this.world.launchProtected.delete(id);
      }
    }
  }

  /**
   * Spawn a ship at an explicit position (used by tests/practice placement).
   * `pos.y` and `pitch` default to the old ground-plane, level values.
   */
  spawnPlayerAt(
    shipId: string,
    fitting: readonly (string | null)[],
    team: number,
    pos: { x: number; y?: number; z: number },
    heading = 0,
    pitch = 0,
    cosmeticId?: string | null,
  ): EntityId {
    this.teamsEverPresent.add(team);
    const id = spawnShipFromConfig(this.world, this.configs, shipId, fitting, team, pos, heading, pitch);
    this.spawnRecords.set(id, { shipId, fitting, team, cosmeticId: this.paintFor(shipId, cosmeticId) });
    return id;
  }

  /** {@link spawnPlayerAt} for a scripted ship: once destroyed it stays destroyed, whatever the mode's respawn rule. */
  spawnOnceAt(...args: Parameters<ArenaSimulation["spawnPlayerAt"]>): EntityId {
    const id = this.spawnPlayerAt(...args);
    this.spawnRecords.delete(id);
    return id;
  }

  /**
   * Place a stationary target: something a team has to defend. The sim only knows
   * how to aim at and damage ships, so this is one, borrowing `shipId`'s armour,
   * with its own hull points and size, no modules, and no part in collisions.
   */
  spawnStructure(
    shipId: string,
    team: number,
    pos: { x: number; y?: number; z: number },
    radius: number,
    hull: number,
  ): EntityId {
    const id = this.spawnOnceAt(shipId, [], team, pos);
    const core = this.world.shipCores.get(id)!;
    core.hull = core.hullMax = hull;
    this.world.colliders.get(id)!.radius = radius;
    this.world.structures.add(id);
    return id;
  }

  /**
   * Adopt a hot-edited ship config on every LIVE hull flying it (F10 ship tool
   * during an offline match). Without this a resolved {@link ShipCore} is
   * frozen at spawn, so hull/engine/sensor and combat-role-profile edits only
   * appeared after a respawn — see `reresolveShipCore` for what is carried
   * across and why.
   *
   * Deliberately NOT called from the sim's own tick: this is a designer-tooling
   * seam, driven by `config:changed` from whoever owns the ConfigService. An
   * online room pins its own ConfigService instance (see `World.tuning`), so
   * nothing reaches it here and server authority is untouched.
   *
   * Returns the number of hulls re-resolved.
   */
  refreshShipConfig(shipConfigId: string): number {
    return reresolveShipsUsingConfig(this.world, this.configs, shipConfigId);
  }

  /**
   * Gate a requested paint against the pack at the SPAWN seam, so no snapshot
   * can carry an id that is unknown or illegal for the hull wearing it. Standard
   * (and anything rejected) is stored as absent — see {@link ShipSnapshot.cosmeticId}.
   */
  private paintFor(shipId: string, cosmeticId: string | null | undefined): string | undefined {
    return resolveCosmeticFor(this.configs, shipId, cosmeticId);
  }

  /** Read the same authored collider radius {@link spawnShipFromConfig} installs. */
  private spawnRadiusFor(shipId: string): number {
    const ship = this.configs.get<ShipConfig>("ship", shipId);
    if (!ship) throw new Error(`unknown ship config: ${shipId}`);
    return ship.collider.radius;
  }

  /**
   * Return this team's authored pads, preserving config order for every tie and
   * rotation. Content normally supplies both sides, but retaining the historic
   * all-pad fallback leaves malformed/practice fixtures playable rather than
   * turning a join into an unrelated crash.
   */
  private spawnPointsFor(team: number): ArenaConfig["spawnPoints"] {
    const deck = this.world.carriers?.pads(team);
    if (deck) return deck;
    const own = this.world.arena.spawnPoints.filter((spawn) => spawn.team === team);
    return own.length > 0 ? own : this.world.arena.spawnPoints;
  }

  /** Squared distance from a pad to its nearest live ship; Infinity means empty. */
  private nearestShipDistanceSquared(spawn: ArenaConfig["spawnPoints"][number]): number {
    let nearest = Infinity;
    const pos = spawn.position;
    // shipIds is ascending. Besides making this replay-stable, it keeps the
    // nearest-distance scan independent of Map insertion order; pad ties are
    // resolved explicitly by the caller's authored order or seeded roll.
    for (const id of this.world.shipIds()) {
      const shipPos = this.world.transforms.get(id)!.pos;
      const dx = shipPos.x - pos.x;
      const dy = shipPos.y - (pos.y ?? 0);
      const dz = shipPos.z - pos.z;
      const distanceSquared = dx * dx + dy * dy + dz * dz;
      if (distanceSquared < nearest) nearest = distanceSquared;
    }
    return nearest;
  }

  private isSpawnClear(spawn: ArenaConfig["spawnPoints"][number], spawningRadius: number): boolean {
    const pos = spawn.position;
    for (const id of this.world.shipIds()) {
      const shipPos = this.world.transforms.get(id)!.pos;
      const occupantRadius = this.world.colliders.get(id)!.radius;
      const clearance = (spawningRadius + occupantRadius) * SPAWN_CLEARANCE_FACTOR;
      const dx = shipPos.x - pos.x;
      const dy = shipPos.y - (pos.y ?? 0);
      const dz = shipPos.z - pos.z;
      if (dx * dx + dy * dy + dz * dz < clearance * clearance) return false;
    }
    return true;
  }

  /**
   * Pick one of `spawns` in authored rotation order. When every pad is crowded,
   * return the pad with the most room to its nearest live ship instead of failing
   * a respawn. `start` is also the deterministic tie-break, so exact geometry
   * ties cannot make platform-dependent placement decisions.
   */
  private selectRotatingSpawn(
    spawns: ArenaConfig["spawnPoints"],
    spawningRadius: number,
    start: number,
  ): ArenaConfig["spawnPoints"][number] {
    for (let offset = 0; offset < spawns.length; offset++) {
      const index = (start + offset) % spawns.length;
      const candidate = spawns[index]!;
      if (this.isSpawnClear(candidate, spawningRadius)) return candidate;
    }

    let best = spawns[start % spawns.length]!;
    let bestDistance = this.nearestShipDistanceSquared(best);
    for (let offset = 1; offset < spawns.length; offset++) {
      const candidate = spawns[(start + offset) % spawns.length]!;
      const nearestDistance = this.nearestShipDistanceSquared(candidate);
      if (nearestDistance > bestDistance) {
        best = candidate;
        bestDistance = nearestDistance;
      }
    }
    return best;
  }

  private selectInitialSpawn(team: number, spawningRadius: number): ArenaConfig["spawnPoints"][number] {
    const spawns = this.spawnPointsFor(team);
    const next = this.nextInitialSpawnByTeam.get(team) ?? 0;
    const spawn = this.selectRotatingSpawn(spawns, spawningRadius, next);
    // Advance from the pad actually used. If an occupied point was skipped, the
    // next join resumes after the chosen pad rather than repeatedly probing it.
    const selectedIndex = spawns.indexOf(spawn);
    this.nextInitialSpawnByTeam.set(team, (selectedIndex + 1) % spawns.length);
    return spawn;
  }

  private selectRespawn(team: number, spawningRadius: number): ArenaConfig["spawnPoints"][number] {
    const spawns = this.spawnPointsFor(team);
    const clear = spawns.filter((spawn) => this.isSpawnClear(spawn, spawningRadius));
    // Consume exactly one draw per respawn. It varies only among legal pads, so
    // a reseeded match remains reproducible without letting a random choice put
    // a newly rebuilt ship inside a live one.
    const roll = this.respawnRng();
    if (clear.length > 0) return clear[Math.min(clear.length - 1, Math.floor(roll * clear.length))]!;

    let bestDistance = -Infinity;
    const leastCrowded: ArenaConfig["spawnPoints"] = [];
    for (const spawn of spawns) {
      const nearestDistance = this.nearestShipDistanceSquared(spawn);
      if (nearestDistance > bestDistance) {
        bestDistance = nearestDistance;
        leastCrowded.length = 0;
        leastCrowded.push(spawn);
      } else if (nearestDistance === bestDistance) {
        leastCrowded.push(spawn);
      }
    }
    return leastCrowded[Math.min(leastCrowded.length - 1, Math.floor(roll * leastCrowded.length))]!;
  }

  applyOrder(entityId: EntityId, order: Order): void {
    this.world.queueOrder(entityId, order);
  }

  /**
   * Remove a ship from the sim (e.g. a player disconnecting for good). Silently
   * no-ops if the id is not a live ship. Additive helper for the netcode layer;
   * does not emit destruction events (this is a leave, not a kill).
   */
  removeShip(entityId: EntityId): void {
    // A deliberate leave forgets the spawn record too — a disconnected player
    // must not keep respawning as a ghost.
    this.spawnRecords.delete(entityId);
    if (!this.world.shipCores.has(entityId)) return;
    this.world.destroyEntity(entityId);
  }

  /** Whether an entity id is a live ship in this sim. */
  hasShip(entityId: EntityId): boolean {
    return this.world.shipCores.has(entityId);
  }

  /** Team of a ship, also while it is destroyed and its pilot is still in the match. */
  teamOf(entityId: EntityId): number | undefined {
    return this.world.teams.get(entityId)?.team ?? this.spawnRecords.get(entityId)?.team;
  }

  /** Advance one fixed sim step. */
  tick(dt: number): void {
    if (this.phase === "ended") return;
    if (this.phase === "countdown") {
      this.tickCountdown(dt);
      return;
    }
    const w = this.world;

    // Per-tick reset.
    w.losCache.clear();
    // Publish match time before anything queries geometry: asteroid tumble is a
    // closed form of it (`collision/rockPose.ts`), so every system in this tick
    // must see the same pose for a given rock.
    w.matchElapsed = this.elapsed;
    // Where they will be when this tick is over, like everything else that moves in it.
    if (w.carriers) {
      w.carriers.moveTo(this.elapsed + dt);
      for (const id of w.shipIds()) w.carriers.takeAlong(w.transforms.get(id)!.pos);
    }
    for (const id of w.shipIds()) {
      const mods = w.modules.get(id);
      if (!mods) continue;
      for (const m of mods.modules) {
        m.workedThisTick = false;
      }
    }

    // Rebuild the broadphase. Only the SHIP layer is rebuilt per tick: asteroid
    // transforms are immutable (no system writes one; the tumble is a closed-form
    // pose a bounding-sphere hash cannot see), so the rock layer only has to
    // change when the live rock set or the cell size does.
    //
    // The trigger is an exact element-wise comparison of the live id list rather
    // than a hash or a count. A count misses a same-tick destroy-and-spawn, and a
    // hash trades a collision — however unlikely — for a stale broadphase, which
    // is not a trade worth making in the collision path.
    const cellSize = w.tuning.spatialCellSize ?? 16;
    w.spatial.setCellSize(cellSize);
    const liveRocks: EntityId[] = [];
    for (const id of w.asteroidIds()) {
      if (w.asteroids.get(id)!.state !== "destroyed") liveRocks.push(id);
    }
    if (cellSize !== this.staticCellSize || !sameIds(liveRocks, this.staticRocks)) {
      w.spatial.clearStatic();
      for (const id of liveRocks) {
        const t = w.transforms.get(id)!;
        const c = w.colliders.get(id)!;
        w.spatial.insertStatic(id, t.pos.x, t.pos.z, c.radius);
      }
      this.staticRocks = liveRocks;
      this.staticCellSize = cellSize;
    }
    w.spatial.clearDynamic();
    for (const id of w.shipIds()) {
      const t = w.transforms.get(id)!;
      const c = w.colliders.get(id)!;
      w.spatial.insert(id, t.pos.x, t.pos.z, c.radius);
    }

    // Pad holds / launch runs override queued orders BEFORE navigation drains them.
    this.tickLaunchSequences(dt);
    navigationSystem(w, dt);
    moduleSystem(w, dt);
    // Immediately after the state machine: a support pulse fires on the tick its
    // module reaches `active`, so the toggle the pilot sent this tick is spent
    // this tick. Before targeting and combat so a ray and the guns resolve
    // against the same lock, and a hull healed here is healed before anything
    // shoots at it.
    abilitySystem(w, dt);
    // Before targeting: a countermeasure jettisoned this tick must already be luring
    // this tick, and its decoy must exist before missiles pick a seeker head.
    jettisonSystem(w, dt);
    targetingSystem(w, dt);
    combatSystem(w, dt);
    energySystem(w, dt);
    projectileSystem(w, dt);
    collisionSystem(w, dt);
    // Between collision and cleanup on purpose: a carrier killed this tick still
    // has a transform, so its flag drops where it died rather than at the origin.
    ctfSystem(w, dt);
    repairSystem(w, dt);
    cleanupSystem(w);
    latchFireState(w);

    this.elapsed += dt;
    this.tickNo += 1;
    this.processCaptures();
    this.processRespawns(dt);
    this.evaluateWinCondition();
  }

  /**
   * Cash any completed run (owner 2026-07-31): a carrier standing in its own
   * base, with its own team's flag at home, scores and the flag goes back.
   *
   * Scoring lives here rather than in CtfSystem because the score is the
   * MATCH's, not the flag's — the same reason kills are tallied in
   * `evaluateWinCondition` instead of in CombatSystem.
   */
  private processCaptures(): void {
    if (!this.world.gamemode.ctf) return;
    for (const flagId of this.world.flagIds()) {
      const flag = this.world.flags.get(flagId)!;
      const scored = tryCapture(this.world, flagId, flag);
      if (!scored) continue;
      const captures = (this.teamCaptures.get(scored.team) ?? 0) + 1;
      this.teamCaptures.set(scored.team, captures);
      this.world.emit({
        type: "flagCaptured",
        flagId,
        flagTeam: flag.team,
        carrierId: scored.carrierId,
        scoringTeam: scored.team,
        captures,
      });
      returnFlagHome(this.world, flagId, flag);
    }
  }

  /**
   * Respawn pipeline (`gamemode.respawn`): a destroyed ship with a spawn record
   * waits out `respawn.delay`, then is rebuilt UNDER ITS OLD ENTITY ID at one of
   * its team's spawn points, picked by the sim's own seeded stream — "somewhere
   * in the map", but always an authored-safe pad, never inside a rock. The id
   * reuse is the whole trick: the local player id, bot drivers, the server's
   * PlayerState and every HUD binding survive the death untouched.
   *
   * Timers advance BEFORE this tick's deaths are scheduled, so a fresh death
   * always waits the full delay. Relies on the same host invariant the win
   * condition tally does: events are drained once per tick.
   */
  private processRespawns(dt: number): void {
    const respawn = this.world.gamemode.respawn;
    if (!respawn.enabled) return;

    for (let i = this.pendingRespawns.length - 1; i >= 0; i--) {
      const pending = this.pendingRespawns[i]!;
      pending.timer -= dt;
      if (pending.timer > 0) continue;
      this.pendingRespawns.splice(i, 1);
      const record = this.spawnRecords.get(pending.entityId);
      if (!record) continue; // left the match while dead — no ghost respawns
      if (this.world.isAlive(pending.entityId)) continue; // already back (defensive)
      const sp = record.pad ?? this.selectRespawn(record.team, this.spawnRadiusFor(record.shipId));
      spawnShipFromConfig(
        this.world,
        this.configs,
        record.shipId,
        record.fitting,
        record.team,
        sp.position,
        sp.heading,
        sp.pitch ?? 0,
        pending.entityId,
      );
      this.enrollLaunch(pending.entityId, sp.position, sp.heading, SPAWN_HOLD_SEC);
    }

    for (const ev of this.world.events) {
      if (ev.type !== "entityDestroyed" || ev.isAsteroid) continue;
      if (!this.spawnRecords.has(ev.entityId)) continue;
      // One pending per entity: a host that skips a drain re-presents the same
      // event next tick, and a duplicate would try to restore a live id later.
      let alreadyPending = false;
      for (const pending of this.pendingRespawns) {
        if (pending.entityId === ev.entityId) {
          alreadyPending = true;
          break;
        }
      }
      if (alreadyPending || this.world.isAlive(ev.entityId)) continue;
      this.pendingRespawns.push({ entityId: ev.entityId, timer: respawn.delay });
    }
  }

  /**
   * One countdown tick: intake orders with zero integration, run the timer down,
   * announce each whole second, and flip to `live` at zero. See the class doc
   * for why this suspends the integration rather than rejecting the orders.
   *
   * `tickNo` advances (a processed tick is a processed tick) but `elapsed` does
   * not — match time, and therefore the `timeLimit` win condition, begins at GO.
   */
  private tickCountdown(dt: number): void {
    navigationSystem(this.world, 0);
    moduleSystem(this.world, 0);
    this.tickNo += 1;

    // A non-finite dt cannot be allowed to poison the timer into a match that
    // never starts; treat it as "no time passed".
    this.countdownRemaining = Math.max(0, this.countdownRemaining - (Number.isFinite(dt) ? dt : 0));
    if (this.countdownRemaining <= COUNTDOWN_EPSILON) {
      this.countdownRemaining = 0;
      this.phase = "live";
      this.world.emit({ type: "matchStarted" });
      return;
    }
    const shown = Math.ceil(this.countdownRemaining);
    if (shown !== this.lastCountdownAnnounced && this.countdownRemaining <= this.countdownBeats) {
      this.lastCountdownAnnounced = shown;
      this.world.emit({ type: "countdownTick", remaining: shown });
    }
  }

  private evaluateWinCondition(): void {
    // Tally destructions produced this tick (events not yet drained).
    for (const ev of this.world.events) {
      if (ev.type === "entityDestroyed" && !ev.isAsteroid) {
        this.destroyedShips += 1;
        // The killer's team scores. Environment and self deaths (boundary,
        // asteroid impact, boundary — `killerId: null`) and team-kills instead
        // credit the team OPPOSING the victim, so every ship death moves the
        // scoreboard (owner report 2026-07-31: a boundary death "did not
        // count"). Only decidable when the victim faces exactly one other team.
        let credit = ev.killerId !== null ? this.world.teams.get(ev.killerId)?.team : undefined;
        if (credit === undefined || credit === ev.team) {
          const others = [...this.teamsEverPresent].filter((t) => t !== ev.team);
          credit = others.length === 1 ? others[0] : undefined;
        }
        if (credit !== undefined) this.teamScores.set(credit, (this.teamScores.get(credit) ?? 0) + 1);
      }
    }
    if (this.phase === "ended") return;

    const wc = this.world.gamemode.winCondition;
    let ended = false;
    let winner: number | null = null;
    let reason: "winCondition" | "elimination" = "winCondition";

    if (wc.type === "destroyTargets") {
      if (this.destroyedShips >= wc.count) {
        ended = true;
        winner = this.topTeam();
      }
    } else if (wc.type === "fragLimit") {
      for (const [team, score] of this.teamScores) {
        if (score >= wc.count) {
          ended = true;
          winner = team;
          break;
        }
      }
    } else if (wc.type === "timeLimit") {
      if (this.elapsed >= wc.seconds) {
        ended = true;
        winner = this.topTeam();
      }
    } else if (wc.type === "captureLimit") {
      for (const [team, captures] of this.teamCaptures) {
        if (captures >= wc.count) {
          ended = true;
          winner = team;
          break;
        }
      }
    }

    // Hard time cap layered over ANY win condition (frag-limit modes need a
    // guaranteed end): whoever leads when it lands wins; a tie is a DRAW.
    const cap = this.world.gamemode.timeLimitCapSec;
    if (!ended && cap !== undefined && this.elapsed >= cap) {
      ended = true;
      winner = this.topTeam();
    }

    // Implicit elimination rule (default on): a fully-wiped team loses; the last
    // surviving team wins. This is what makes the *player* lose a practice match.
    if (!ended && this.world.gamemode.eliminationEndsMatch !== false) {
      const alive = new Set<number>();
      for (const id of this.world.shipIds()) alive.add(this.world.teams.get(id)!.team);
      let anyEliminated = false;
      for (const team of this.teamsEverPresent) {
        if (!alive.has(team)) anyEliminated = true;
      }
      if (anyEliminated) {
        ended = true;
        winner = alive.size === 1 ? [...alive][0]! : null;
        reason = "elimination";
      }
    }

    if (ended) {
      this.phase = "ended";
      this.winnerTeam = winner;
      this.world.emit({ type: "matchEnded", winnerTeam: winner, reason });
    }
  }

  /**
   * Who is ahead. In a capture-the-flag match that means CAPTURES — a team that
   * lost the fight but won the objective has won the match — with kills only as
   * the tiebreak. Everywhere else it is kills, as it always was. A genuine tie
   * returns null, which the caller reads as a draw.
   */
  private topTeam(): number | null {
    const isCtf = this.world.gamemode.ctf !== undefined;
    let best: number | null = null;
    let bestPrimary = -1;
    let bestSecondary = -1;
    let tie = false;
    for (const team of this.teamsEverPresent) {
      const kills = this.teamScores.get(team) ?? 0;
      const primary = isCtf ? (this.teamCaptures.get(team) ?? 0) : kills;
      const secondary = isCtf ? kills : 0;
      if (primary > bestPrimary || (primary === bestPrimary && secondary > bestSecondary)) {
        bestPrimary = primary;
        bestSecondary = secondary;
        best = team;
        tie = false;
      } else if (primary === bestPrimary && secondary === bestSecondary) {
        tie = true;
      }
    }
    return tie ? null : best;
  }

  getEvents(): SimEvent[] {
    return this.world.drainEvents();
  }

  get isEnded(): boolean {
    return this.phase === "ended";
  }

  /** Current match phase (countdown / live / ended). */
  get matchPhase(): MatchPhase {
    return this.phase;
  }

  /** Seconds left on the start countdown; 0 once live. */
  get countdown(): number {
    return this.countdownRemaining;
  }

  snapshot(): Snapshot {
    const w = this.world;
    const ships: ShipSnapshot[] = w.shipIds().map((id) => {
      const core = w.shipCores.get(id)!;
      const tf = w.transforms.get(id)!;
      const mods = w.modules.get(id)!;
      const ref = w.targets.get(id);
      const velocity = w.velocities.get(id)!;
      return {
        id,
        team: w.teams.get(id)!.team,
        pos: { x: tf.pos.x, y: tf.pos.y, z: tf.pos.z },
        colliderRadius: w.colliders.get(id)!.radius,
        ...(w.structures.has(id) && { structure: true as const }),
        heading: tf.heading,
        pitch: tf.pitch,
        up: { x: tf.up.x, y: tf.up.y, z: tf.up.z },
        hull: core.hull,
        hullMax: core.hullMax,
        targetId: ref?.targetId ?? null,
        launchHold: this.launchSequences.get(id)?.hold ?? 0,
        launchLocked: this.launchSequences.has(id),
        throttle: w.flightStates.get(id)?.throttle ?? 0,
        velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
        sensorRange: core.sensors.lockRange,
        // Normalized against the ship's own resolved lock time, so a module that
        // shortens lockTimeSec still reads as a full ring at full lock. A resolved
        // lockTimeSec of 0 (a passive strong enough to zero it out) locks
        // instantly, so report the flag rather than dividing by zero.
        lockProgress: lockFraction(core, ref),
        locked: ref?.locked ?? false,
        slowFactor: w.slows.get(id)?.factor ?? 0,
        cosmeticId: this.spawnRecords.get(id)?.cosmeticId,
        modules: mods.modules.map((m) => ({
          moduleId: m.moduleId,
          hardpointIndex: m.hardpointIndex,
          state: m.state,
          rounds: m.rounds,
          energy: m.energy,
          energyCapacity: m.energyCapacity,
          stateTimer: m.stateTimer,
          cycleTimer: m.cycleTimer,
          channeling: m.channeling,
          shieldPool: m.absorbs ? m.energy : 0,
        })),
      };
    });
    const asteroids: AsteroidSnapshot[] = w.asteroidIds().map((id) => {
      const tf = w.transforms.get(id)!;
      const tag = w.asteroids.get(id)!;
      return {
        id,
        configId: tag.configId,
        pos: { x: tf.pos.x, y: tf.pos.y, z: tf.pos.z },
        // The NOMINAL radius, which is what the renderer scales the shape mesh
        // by and what the radar draws. The two spheres below are the coarse
        // stand-ins snapshot-only consumers need.
        radius: tag.visualRadius,
        placementIndex: tag.placementIndex,
        rotationY: tag.baseRotationY,
        colliderRadius: tag.meanRadius,
        boundRadius: w.colliders.get(id)!.radius,
        state: tag.state,
      };
    });
    const projectiles: ProjectileSnapshot[] = w.projectileIds().map((id) => {
      const tf = w.transforms.get(id)!;
      const velocity = w.velocities.get(id)!;
      return {
        id,
        kind: w.projectiles.get(id)!.kind,
        pos: { x: tf.pos.x, y: tf.pos.y, z: tf.pos.z },
        heading: tf.heading,
        velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
      };
    });
    const decoys: DecoySnapshot[] = w.decoyIds().map((id) => {
      const tf = w.transforms.get(id)!;
      const d = w.decoys.get(id)!;
      return {
        id,
        team: d.team,
        pos: { x: tf.pos.x, y: tf.pos.y, z: tf.pos.z },
        radius: d.radius,
        lifeFraction: d.maxLifetime > 0 ? Math.max(0, Math.min(1, d.lifetime / d.maxLifetime)) : 0,
      };
    });
    const flags: FlagSnapshot[] = w.flagIds().map((id) => {
      const tf = w.transforms.get(id)!;
      const f = w.flags.get(id)!;
      return {
        id,
        team: f.team,
        state: f.state,
        carrierId: f.carrierId,
        pos: { x: tf.pos.x, y: tf.pos.y, z: tf.pos.z },
        home: { x: f.home.x, y: f.home.y, z: f.home.z },
        baseRadius: f.baseRadius,
        pickupRadius: f.pickupRadius,
        dropRemaining: f.state === "dropped" ? Math.max(0, f.dropTimer) : 0,
        trail: f.trail.map((p) => ({ x: p.x, y: p.y, z: p.z })),
      };
    });
    const teamScores: TeamScore[] = [...this.teamsEverPresent]
      .sort((a, b) => a - b)
      .map((team) => ({
        team,
        kills: this.teamScores.get(team) ?? 0,
        captures: this.teamCaptures.get(team) ?? 0,
      }));
    return {
      tick: this.tickNo,
      elapsed: this.elapsed,
      phase: this.phase,
      teamScores,
      countdownRemaining: this.countdownRemaining,
      winnerTeam: this.winnerTeam,
      ships,
      asteroids,
      projectiles,
      decoys,
      flags,
      ...(w.repairGates.length > 0 && {
        repairGates: w.repairGates.map(({ config, pos, patientId, stepsLeft, cooldown }): RepairGateSnapshot => ({
          pos: { ...pos },
          radius: config.radius,
          heading: config.heading ?? 0,
          team: config.team ?? null,
          patientId,
          charge: patientId !== null
            ? stepsLeft / repairSteps(config.overSec)
            : config.cooldownSec > 0 ? 1 - cooldown / config.cooldownSec : 1,
        })),
      }),
    };
  }
}

/** Lock progress as a 0..1 fraction of the ship's own resolved `lockTimeSec`. */
function lockFraction(core: ShipCore, ref: TargetRef | undefined): number {
  if (!ref) return 0;
  if (core.sensors.lockTimeSec <= 0) return ref.locked ? 1 : 0;
  return clamp(ref.lockProgress / core.sensors.lockTimeSec, 0, 1);
}
