import {
  anchorsOf,
  angleDelta,
  createLogger,
  isFilmed,
  isMission,
  type ConfigService,
  type EntityId,
  type GamemodeConfig,
  type ModuleConfig,
  type SimEvent,
  type Snapshot,
  type TutorialActorRole,
  type TutorialConfig,
  type TutorialSpawn,
  type TutorialStage,
  type TutorialStep,
} from "@space-arena/shared";
import type { GameSession, ScriptedSpawn } from "../GameSession.js";
import { findShip } from "../snapshotLookup.js";
import { conditionMet, emptySignals, needsAcknowledgement, type MutableStepSignals } from "./tutorialConditions.js";

const log = createLogger("Tutorial");

/** What the coach mark is asked to draw for the step currently running. */
export interface TutorialStepView {
  stepId: string;
  /** 1-based, for the "STEP 3 / 11" counter. */
  index: number;
  total: number;
  instructor: string;
  title: string;
  text: string;
  hint: string | undefined;
  /** What a player using their thumbs is told instead. */
  hintTouch: string | undefined;
  highlight: TutorialStep["highlight"];
  stage: TutorialStage;
  /** True ⇒ the mark shows its confirm button (see `needsAcknowledgement`). */
  confirmable: boolean;
  /** True ⇒ `text` is a subtitle over a camera shot, not a coach mark. */
  cinematic: boolean;
}

/** How a run ended. `failed` is a mission's alone: what it was defending is gone. */
export type TutorialOutcome = "completed" | "skipped" | "failed";

/**
 * Everything the director cannot do for itself. Injected rather than imported so
 * the whole flow is testable with four fakes and no DOM, no Babylon and no sim.
 */
export interface TutorialHost {
  /** Put the player in front of a stage (end the match, open the hangar, …). */
  navigate(stage: TutorialStage): void;
  /** Draw the coach mark, or clear it when passed `null`. */
  present(view: TutorialStepView | null): void;
  /** Run ended. The host clears its director and raises the completion toast. */
  finish(outcome: TutorialOutcome, config: TutorialConfig): void;
  /**
   * A mission step begins in a live match: play its camera shot, move its rift.
   * `cut` ⇒ the step is being skipped over, so only what it leaves changed matters.
   */
  stage?(step: TutorialStep, cut: boolean): void;
}

/** An anchor as a target: its core, over the ground a stake stands on (as `solo/Anchor` draws it), and how far round that a shot counts. */
export const ANCHOR = { middle: 17, radius: 9 } as const;
/** A pilot who gets back under cover is forgotten this many times faster than they were noticed. */
const FORGET = 1.6;
/** What chases the pilot catches up this much faster while it is further behind than its leash. */
const LEASH_PULL = 2.5;
/** Seconds it takes to get up to its speed: a pilot fresh out of a film first has to find the stick. */
const CHASE_WINDUP_SEC = 4;
const ENEMY_TEAM = 1;

/** Once the boss is gone the rest of its wave follows: ms until the first, and between two. */
const SCUTTLE_DELAY_MS = 700;
const SCUTTLE_GAP_MS = 450;

/** How far inside the rift's surface a wave starts, as a share of its radius. */
const RIFT_SPAWN_RING = 0.45;

/**
 * Walks a {@link TutorialConfig}: shows the current step, watches the world for
 * its completion condition, spawns whatever the next step needs, and moves on.
 *
 * It owns NO game logic. Every lesson is a fact it observes — a throttle value
 * in a snapshot, a `lockAcquired` event, a screen the host says was opened — so
 * a step can never claim the player did something the sim disagrees with.
 *
 * Lifecycle: constructed when the player presses TUTORIAL, told about a match
 * with {@link attachMatch} once one exists (and again after each stage change),
 * fed {@link update} and {@link consumeEvents} every frame, and disposed by
 * {@link skip} or by the last step completing.
 */
export class TutorialDirector {
  private readonly steps: readonly TutorialStep[];
  private index = -1;
  private signals: MutableStepSignals = emptySignals();
  private session: GameSession | null = null;
  /** Living actors this run has spawned. */
  private readonly actors = new Map<EntityId, TutorialActorRole>();
  private spawned = 0;
  /** The current step was entered before there was a match to act on. */
  private unstaged = false;
  /** What a mission defends, once it is in the arena. */
  defendId: EntityId | null = null;
  /** The ship the mission turns on, while it lives. */
  bossId: EntityId | null = null;
  /** It has been destroyed, during whichever step that was. */
  private bossDown = false;
  /** Which of the mission's `anchors` can be shot at, by their targets: one is only a target once a step sends the pilot there. */
  readonly anchors = new Map<EntityId, string>();
  private readonly fallen = new Set<string>();
  /** A mission failed because its pilot was shot down. */
  downed = false;
  /** Why it failed, when that was not the defended target or the pilot being shot down. */
  loss: { title: string; text: string } | null = null;
  /** What is left of the mission's `clock`, 1 to 0. */
  clockLeft = 1;
  /** How sure the mission's `gaze` is of the pilot, 0 to 1, and how often it has struck. */
  stare = 0;
  strikes = 0;
  private strikeInSec = 0;
  /** What the pilot is running from: how far along its route it is, and how far behind them. */
  chase: { route: Route; front: number; gap: number } | null = null;
  /** Ships about to go the way of the boss. */
  private doomed: { id: EntityId; inMs: number }[] = [];
  /** Actors destroyed, and seconds spent flying: the mission's score. */
  kills = 0;
  flightSec = 0;
  /** `holdMs` left to run on a step whose condition has already fired. */
  private holdRemainingMs = 0;
  private awaitingHold = false;
  private finished = false;

  constructor(
    readonly config: TutorialConfig,
    private readonly configs: Pick<ConfigService, "get">,
    private readonly host: TutorialHost,
  ) {
    this.steps = config.steps;
  }

  /** The step on screen, or null before {@link begin} / after the run ends. */
  get currentStep(): TutorialStep | undefined {
    return this.steps[this.index];
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** Start, at step 0 unless told to `skipOpening`. Safe to call once; later calls are ignored. */
  begin(skipOpening = false): void {
    if (this.index >= 0 || this.finished) return;
    this.enter(skipOpening ? this.afterOpening : 0);
  }

  /** The first step that takes place where the player does. */
  private get afterOpening(): number {
    return Math.max(0, this.steps.findIndex((step) => !step.orbit));
  }

  /** The opening cannot be shown: begin with what comes after it. */
  dropOpening(): void {
    if (!this.finished && this.currentStep?.orbit) this.enter(this.afterOpening);
  }

  /**
   * Adopt the live match. Called when the tutorial's flight stage starts, and
   * with `null` when it ends — the menu stages have no session, and every
   * snapshot-driven signal simply goes quiet rather than needing a guard at
   * each read site.
   */
  attachMatch(session: GameSession | null): void {
    this.session = session;
    if (!session || this.finished) return;
    const { defend } = this.config;
    if (defend) this.defendId = session.spawnStructure(defend.name, defend.position, defend.radius, defend.hull);
    const step = this.currentStep;
    if (!this.unstaged || !step) return;
    // Said again: whoever draws a mission's shots only exists once its match does.
    this.host.present(this.viewOf(step, this.index));
    this.act(step);
  }

  /**
   * One render frame. Ticks on EVERY frame, match or no match: the hangar and
   * shop lessons have no sim to read and would otherwise never advance.
   *
   * `cur`/`prev` are the render loop's interpolation pair — present only while a
   * match is live, which is why they are optional. Passing them is what lets the
   * accumulated attitude change be measured on sim steps rather than on frames.
   */
  update(dtMs: number, cur?: Snapshot, prev?: Snapshot): void {
    if (this.finished || this.index < 0) return;
    const step = this.currentStep;
    // A shot must not play itself out behind the loading screen.
    if (!step || (isFilmed(step) && this.unstaged)) return;
    this.signals.elapsedSec += dtMs / 1000;
    if (this.session && !isFilmed(step)) this.flightSec += dtMs / 1000;

    if (this.session && cur && prev) this.sampleShip(cur, prev);
    this.scuttle(dtMs);
    if (this.session && cur && !isFilmed(step) && this.press(step, dtMs / 1000, cur)) return;
    this.signals.noneLeft = this.spawned > 0 && this.actors.size === 0;

    if (this.awaitingHold) {
      this.holdRemainingMs -= dtMs;
      if (this.holdRemainingMs <= 0) this.advance();
      return;
    }
    if (!conditionMet(step.condition, this.signals)) return;
    this.holdRemainingMs = step.holdMs ?? 0;
    if (this.holdRemainingMs > 0) {
      this.awaitingHold = true;
      return;
    }
    this.advance();
  }

  /** What the mission does to a pilot who takes too long, flies too high or is too slow. True if that was the end of it. */
  private press(step: TutorialStep, dt: number, cur: Snapshot): boolean {
    const { clock, gaze, anchors = [] } = this.config;
    const session = this.session!;
    const ship = findShip(cur, session.playerId);
    if (!ship || cur.phase !== "live") return false;
    if (clock) {
      const standing = anchors.length === 0 ? 1 : anchors.filter(({ id }) => !this.fallen.has(id)).length / anchors.length;
      this.clockLeft = Math.max(0, this.clockLeft - (clock.perSec * standing * dt) / clock.from);
      if (this.clockLeft <= 0) {
        this.loss = { title: clock.lostTitle, text: clock.lostText };
        this.end("failed");
        return true;
      }
    }
    if (gaze) {
      const seen = step.watched === true && !ship.launchLocked && ship.pos.y > gaze.above;
      this.stare = Math.min(1, Math.max(0, this.stare + (seen ? dt : -dt * FORGET) / gaze.graceSec));
      this.strikeInSec = this.stare < 1 ? 0 : this.strikeInSec - dt;
      if (this.stare >= 1 && this.strikeInSec <= 0) {
        this.strikeInSec = gaze.everySec;
        this.strikes++;
        session.strike(session.playerId, gaze.damage);
      }
    }
    if (step.chase && this.chase) {
      const { route } = this.chase;
      const at = route.project(ship.pos);
      const pull = this.chase.gap > step.chase.leash ? LEASH_PULL : 1;
      this.chase.front += step.chase.speed * pull * Math.min(1, this.signals.elapsedSec / CHASE_WINDUP_SEC) * dt;
      this.chase.gap = at - this.chase.front;
      if (this.chase.gap <= 0) {
        // Its end is the pilot's: the ship breaks up, and the event of that ends the mission.
        this.loss = { title: step.chase.lostTitle, text: step.chase.lostText };
        this.chase.gap = 0;
        this.chase.front = at;
        if (session.sim.hasShip(session.playerId)) session.scuttle(session.playerId);
      }
    }
    return false;
  }

  /** Read this frame's snapshot facts off the player's ship. */
  private sampleShip(cur: Snapshot, prev: Snapshot): void {
    const session = this.session;
    if (!session) return;
    const ship = findShip(cur, session.playerId);
    if (!ship) return;
    this.signals.launched = cur.phase === "live" && !ship.launchLocked;
    // On the launch rail the sim holds the throttle open; that is not the pilot's doing.
    if (!ship.launchLocked) {
      this.signals.throttle = Math.max(this.signals.throttle, ship.throttle);
      this.signals.slowest = Math.min(this.signals.slowest, ship.throttle);
    }
    const condition = this.currentStep?.condition;
    if (condition?.kind === "reach") {
      const { x, y = 0, z } = condition.at;
      if (Math.hypot(ship.pos.x - x, ship.pos.y - y, ship.pos.z - z) < condition.radius) this.signals.reached = true;
    }
    const before = findShip(prev, session.playerId);
    if (before && before !== ship) {
      this.signals.turned +=
        Math.abs(angleDelta(before.heading, ship.heading)) + Math.abs(ship.pitch - before.pitch);
    }
  }

  /** Sim events drained this frame (same array the HUD consumes). */
  consumeEvents(events: readonly SimEvent[]): void {
    if (this.finished || this.index < 0) return;
    const session = this.session;
    if (!session) return;
    const playerId = session.playerId;
    for (const ev of events) {
      switch (ev.type) {
        case "projectileFired":
          if (ev.ownerId === playerId) this.signals.shots++;
          break;
        case "lockAcquired":
          if (ev.entityId === playerId) this.signals.locked = true;
          break;
        case "moduleStateChanged":
          // "Brought it up", not "touched it": a module going down teaches the
          // other half of the lesson but is not the instruction that was given.
          if (ev.entityId === playerId && (ev.to === "active" || ev.to === "deploying")) {
            const family = this.configs.get<ModuleConfig>("module", ev.moduleId)?.family;
            if (family) this.signals.toggled.add(family);
          }
          break;
        case "entityDestroyed": {
          const role = this.actors.get(ev.entityId);
          if (role) {
            this.actors.delete(ev.entityId);
            this.signals.killed.add(role);
            this.kills++;
          }
          const anchor = this.anchors.get(ev.entityId);
          if (anchor !== undefined) {
            this.anchors.delete(ev.entityId);
            this.fallen.add(anchor);
          }
          if (ev.entityId === this.bossId) {
            this.bossId = null;
            this.bossDown = true;
            this.doomed = [...this.actors.keys()].map((id, i) => ({ id, inMs: SCUTTLE_DELAY_MS + i * SCUTTLE_GAP_MS }));
          }
          if (ev.entityId === this.defendId) {
            this.end("failed");
            return;
          }
          // A mission is over with its pilot. In a lesson the student dying is
          // not something we authored: cut to the wrap-up rather than leaving
          // them staring at a step they can no longer do — unless the mode is
          // about to put them back in a ship.
          if (ev.entityId === playerId && !this.respawns) {
            if (!isMission(this.config)) this.bailOutOfFlight();
            else {
              this.downed = true;
              this.end("failed");
              return;
            }
          }
          break;
        }
        default:
          break;
      }
    }
  }

  private scuttle(dtMs: number): void {
    this.doomed = this.doomed.filter((ship) => {
      ship.inMs -= dtMs;
      if (ship.inMs > 0) return true;
      this.session?.scuttle(ship.id);
      return false;
    });
  }

  private get respawns(): boolean {
    return this.configs.get<GamemodeConfig>("gamemode", this.config.gamemode)?.respawn?.enabled ?? false;
  }

  /** The player opened a screen (lobby, hangar, shop). */
  noteScreen(stage: TutorialStage): void {
    if (this.finished || this.index < 0) return;
    this.signals.visited.add(stage);
  }

  /** The hangar's working loadout changed. */
  noteLoadoutChanged(): void {
    this.signals.loadoutChanged = true;
  }

  /** The ownership ledger recorded a purchase. */
  notePurchase(): void {
    this.signals.purchased = true;
  }

  /** The coach mark's confirm button was pressed. */
  acknowledge(): void {
    this.signals.acknowledged = true;
  }

  /** SKIP TUTORIAL. Always available, at every step, on every stage. */
  skip(): void {
    if (this.finished) return;
    log.info("skipped", { step: this.currentStep?.id });
    this.end("skipped");
  }

  /** Cut from a camera shot to the next step that is not one. */
  skipShot(): void {
    if (this.finished || !this.currentStep || !isFilmed(this.currentStep)) return;
    for (let i = this.index + 1; i < this.steps.length; i++) {
      const step = this.steps[i]!;
      if (!isFilmed(step)) {
        this.enter(i);
        return;
      }
      this.rearrange(step);
      this.host.stage?.(step, true);
    }
    this.end("completed");
  }

  private advance(): void {
    let next = this.index + 1;
    // No order to shoot down what the pilot has shot down on the way here.
    const { condition, wave } = this.steps[next] ?? {};
    if (condition?.kind === "wave-cleared" && !wave && this.spawned > 0 && this.actors.size === 0) next++;
    if (next >= this.steps.length) {
      this.end("completed");
      return;
    }
    this.enter(next);
  }

  /** Show step `index`: navigate if its stage changed, spawn what it asks for. */
  private enter(index: number): void {
    const previous = this.currentStep;
    const step = this.steps[index];
    if (!step) return;
    this.index = index;
    this.signals = { ...emptySignals(), fallen: this.fallen };
    if (this.bossDown) this.signals.killed.add("boss");
    this.awaitingHold = false;
    this.holdRemainingMs = 0;
    // A change of stage IS the navigation instruction — content never names a
    // screen twice. Entering the first step navigates unconditionally, because
    // nothing has established where the player is yet.
    if (!previous || previous.stage !== step.stage) this.host.navigate(step.stage);
    log.info("step", { id: step.id, index: index + 1, of: this.steps.length });
    this.host.present(this.viewOf(step, index));
    this.unstaged = step.stage === "flight" && this.session === null;
    if (!this.unstaged) this.act(step);
  }

  /** Do what a step does to the world. Waits for the match, on a step that opens one. */
  private act(step: TutorialStep): void {
    this.unstaged = false;
    anchorsOf(step.condition).forEach((anchor) => this.wakeAnchor(anchor));
    this.rearrange(step);
    this.chase = null;
    if (step.chase && this.session) {
      const route = new Route(step.chase.route);
      const ship = findShip(this.session.curSnapshot, this.session.playerId);
      this.chase = { route, front: (ship ? route.project(ship.pos) : 0) - step.chase.headStart, gap: step.chase.headStart };
    }
    if (step.spawn) this.spawn(step.spawn);
    step.wave?.forEach((ship, i, wave) => this.spawn(ship, ship.at ?? this.riftExit(i, wave.length)));
    this.host.stage?.(step, false);
  }

  /** What a step does behind the back of its shot. It has to be done even if the shot is skipped. */
  private rearrange({ clear, place }: TutorialStep): void {
    if (clear) this.doomed = [...this.actors.keys()].map((id, i) => ({ id, inMs: i * SCUTTLE_GAP_MS }));
    if (place) this.session?.placePlayer(place.at, place.heading);
  }

  /** The anchor a step is about becomes a target, in the order of the story and not of who flies past which one first. */
  private wakeAnchor(which: string): void {
    const anchor = this.config.anchors?.find(({ id }) => id === which);
    if (!anchor || !this.session || this.fallen.has(which) || [...this.anchors.values()].includes(which)) return;
    const { x, y = 0, z } = anchor.position;
    const middle = anchor.form === "stake" ? ANCHOR.middle : 0;
    this.anchors.set(this.session.spawnStructure(anchor.name, { x, y: y + middle, z }, ANCHOR.radius, anchor.hull, ENEMY_TEAM), which);
  }

  /** Ship `i` of `n` starts inside the rift, fanned out so none is on top of another. */
  private riftExit(i: number, n: number): { x: number; y: number; z: number } | undefined {
    const { rift } = this.config;
    if (!rift) return undefined;
    const turn = (i / n) * 2 * Math.PI + this.spawned;
    const out = rift.radius * RIFT_SPAWN_RING;
    const { x, y = 0, z } = rift.position;
    return { x: x + Math.cos(turn) * out, y: y - out / 2, z: z + Math.sin(turn) * out };
  }

  private viewOf(step: TutorialStep, index: number): TutorialStepView {
    return {
      stepId: step.id,
      index: index + 1,
      total: this.steps.length,
      instructor: step.speaker ?? this.config.instructor,
      title: step.title,
      text: step.text,
      hint: step.hint,
      hintTouch: step.hintTouch,
      highlight: step.highlight,
      stage: step.stage,
      confirmable: needsAcknowledgement(step.condition),
      cinematic: isFilmed(step) || step.away === true,
    };
  }

  private spawn(spawn: TutorialSpawn, at?: TutorialSpawn["at"]): void {
    const session = this.session;
    if (!session) {
      log.warn(`step wants a ${spawn.role} but there is no live match`);
      return;
    }
    const request: ScriptedSpawn = {
      shipId: spawn.ship,
      team: spawn.team,
      aheadDistance: spawn.aheadDistance,
    };
    if (spawn.fitting) request.fitting = spawn.fitting;
    if (spawn.profile) request.profile = spawn.profile;
    if (spawn.hull !== undefined) request.hull = spawn.hull;
    if (spawn.callsign) request.displayName = spawn.callsign;
    if (at) {
      const { x, y = 0, z } = at;
      // Out of the rift means away from its middle; anywhere else, nose on the target.
      const rift = spawn.at ? undefined : this.config.rift?.position;
      const goal = this.config.defend?.position ?? { x: 0, y: 0, z: 0 };
      const dx = rift ? x - rift.x : goal.x - x;
      const dz = rift ? z - rift.z : goal.z - z;
      const dy = (goal.y ?? 0) - y;
      request.at = { x, y, z, heading: Math.atan2(dz, dx), pitch: rift ? -0.2 : Math.atan2(dy, Math.hypot(dx, dz)) };
    }
    const id = session.spawnScripted(request);
    if (id === null) return;
    this.actors.set(id, spawn.role);
    if (spawn.role === "boss") {
      this.bossId = id;
      this.bossDown = false;
    }
    this.spawned++;
  }

  /**
   * The player died mid-lesson. Jump straight to the first non-flight step so
   * the run still reaches the hangar and the shop; a tutorial that dead-ends on
   * a death is a tutorial the player quits.
   */
  private bailOutOfFlight(): void {
    const next = this.steps.findIndex((s, i) => i > this.index && s.stage !== "flight");
    log.info("player down mid-tutorial — skipping to the wrap-up");
    if (next < 0) this.end("completed");
    else this.enter(next);
  }

  private end(outcome: TutorialOutcome): void {
    this.finished = true;
    this.host.present(null);
    this.host.finish(outcome, this.config);
  }

  /** Tear down without notifying the host (page unload, hard reset). */
  dispose(): void {
    this.finished = true;
    this.session = null;
    this.host.present(null);
  }
}

/** A line through the arena, and how far along it something is. */
export class Route {
  readonly length: number;
  private readonly points: { x: number; y: number; z: number; at: number }[];

  constructor(points: NonNullable<TutorialStep["chase"]>["route"]) {
    let at = 0;
    this.points = points.map(({ x, y = 0, z }, i) => {
      const last = points[i - 1];
      if (last) at += Math.hypot(x - last.x, y - (last.y ?? 0), z - last.z);
      return { x, y, z, at };
    });
    this.length = at;
  }

  /** How far along it the point nearest to `pos` is. */
  project(pos: { x: number; y: number; z: number }): number {
    let nearest = Infinity;
    let along = 0;
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i - 1]!;
      const b = this.points[i]!;
      const run = b.at - a.at;
      const t = Math.min(1, Math.max(0, ((pos.x - a.x) * (b.x - a.x) + (pos.y - a.y) * (b.y - a.y) + (pos.z - a.z) * (b.z - a.z)) / run ** 2));
      const off = Math.hypot(a.x + (b.x - a.x) * t - pos.x, a.y + (b.y - a.y) * t - pos.y, a.z + (b.z - a.z) * t - pos.z);
      if (off < nearest) {
        nearest = off;
        along = a.at + run * t;
      }
    }
    return along;
  }

  /** The point `along` units from its beginning. */
  point(along: number): { x: number; y: number; z: number } {
    const i = Math.max(1, this.points.findIndex((p, k) => k > 0 && p.at >= along));
    const [a, b] = along >= this.length ? this.points.slice(-2) : [this.points[i - 1]!, this.points[i]!];
    const t = Math.min(1, Math.max(0, (along - a!.at) / (b!.at - a!.at)));
    return { x: a!.x + (b!.x - a!.x) * t, y: a!.y + (b!.y - a!.y) * t, z: a!.z + (b!.z - a!.z) * t };
  }
}
