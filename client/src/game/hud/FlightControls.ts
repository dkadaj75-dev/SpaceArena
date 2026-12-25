import {
  AIM_SETTLE_SEC,
  createLogger,
  facingVec,
  interpolateFrame,
  resolveShipStats,
  tankReady,
  type ConfigService,
  type EntityId,
  type FrameAttitude,
  type ModuleConfig,
  type ModuleSnapshot,
  type RepairGateSnapshot,
  type ShipConfig,
  type ShipSnapshot,
  type SimEvent,
  type Snapshot,
  type TuningConfig,
} from "@space-arena/shared";
import { TURN_SIGN_FOR_SCREEN_RIGHT } from "../chaseCamera.js";
import type { GameSession } from "../GameSession.js";
import { findShip } from "../snapshotLookup.js";
import { AimHelp } from "./AimHelp.js";
import { Cruise } from "./Cruise.js";
import { FlightButtons } from "./FlightButtons.js";
import { FlightMarks } from "./FlightMarks.js";
import { LockReticle } from "./LockReticle.js";
import { EnemyArrows } from "./EnemyArrows.js";
import { MouseAim, type CameraAxes } from "./MouseAim.js";
import { SpeedReadout } from "./SpeedReadout.js";
import { SteerStick } from "./SteerStick.js";
import { inputMode, type InputMode } from "./inputMode.js";
import {
  FLIGHT_ORDER_BUDGET_SHARE,
  orderMinIntervalMs,
  reticleRadiusPx,
  type CameraView,
  type FlightHudLayout,
  type ProjectedPoint,
} from "./flightHudLayout.js";
import { clamp, dot, flightKeyOf, keyHeld, numberKeyOf, type Direction, type FlightInputState } from "./flightInput.js";
import { FlightOrderSender, type FlightOrderPolicy } from "./flightOrders.js";

const log = createLogger("FlightControls");
const DEFAULT_MAX_ORDERS_PER_SEC = 20;

/**
 * How far ahead of the ship (world units) the nose and aim marks are drawn: about the
 * range she fights at, so a shot lands where the cross is.
 */
const MARK_DISTANCE = 120;

/** Turned back by the edge of the arena, she flies on the way it sent her for at least this long. */
const BOUNCE_MS = 400;
/** Skimming along the edge she touches it again and again: that long, the pilot steers between two bounces. */
const NEXT_BOUNCE_MS = 1000;
/** Cosine between the nose and the view once the camera has come round behind her again. */
const VIEW_SETTLED = 0.86;

/** An afterburner order needs a moment to show up in the snapshot; asking again meanwhile would undo it. */
const BOOST_ANSWER_MS = 250;

/** Array index of the first fitted module with an afterburner, or -1. */
export function firstBoostModuleIndex(
  configs: Pick<ConfigService, "get">,
  modules: readonly ModuleSnapshot[],
): number {
  return modules.findIndex((m) => configs.get<ModuleConfig>("module", m.moduleId)?.boost !== undefined);
}

/**
 * Whether `id` is currently carrying a CTF flag. A carrier gets NO afterburner —
 * the sim refuses the speed multiplier outright (`resolveBoostMult` in
 * shared/src/sim/systems/NavigationSystem.ts), which is what turns a flag run
 * into a fight rather than a sprint. The HUD reads the same fact off the
 * snapshot so the BOOST control can say so instead of silently doing nothing.
 */
export function carriesFlag(snapshot: Pick<Snapshot, "flags">, id: EntityId): boolean {
  for (let i = 0; i < snapshot.flags.length; i++) {
    if (snapshot.flags[i]!.carrierId === id) return true;
  }
  return false;
}

/** A pilot under this share of hull is shown the way to a repair gate. */
const REPAIR_CUE_BELOW = 0.7;

/** The closest gate that would take this ship on right now. */
export function nearestRepairGate(gates: readonly RepairGateSnapshot[], ship: Pick<ShipSnapshot, "pos" | "team">): RepairGateSnapshot | null {
  let best: RepairGateSnapshot | null = null;
  let bestDistance = Infinity;
  for (const gate of gates) {
    if (gate.charge < 1 || gate.patientId !== null || (gate.team !== null && gate.team !== ship.team)) continue;
    const distance = Math.hypot(gate.pos.x - ship.pos.x, gate.pos.y - ship.pos.y, gate.pos.z - ship.pos.z);
    if (distance < bestDistance) [best, bestDistance] = [gate, distance];
  }
  return best;
}

/**
 * What the flight HUD needs from the 3D layer, injected by `main.ts` so the HUD
 * never imports Babylon (and so every widget below stays testable in jsdom).
 */
export interface FlightHudBinding {
  /** Live game canvas: where a click takes the mouse and a thumb steers. */
  inputSurface: HTMLElement;
  /**
   * World position → CSS px inside the HUD root, written into `out`. Returns
   * false only when the point is genuinely UNPROJECTABLE (no canvas yet, or the
   * point sitting on the camera plane where the projection blows up).
   *
   * A point behind the camera still projects — mirrored through the screen
   * centre — and comes back with `out.behind = true` (BUBBLE.md §C). Consumers
   * that want a marker ON the thing hide it; the off-screen arrows need the
   * mirrored direction, which is why the flag replaced the old "behind ⇒ false".
   */
  project(x: number, y: number, z: number, out: ProjectedPoint): boolean;
  /** Fill `out` with the live chase-camera geometry. Called once per frame — must not allocate. */
  cameraView(out: CameraView): void;
  /** Fill `out` with where the camera looks. Same rule. */
  cameraAxes(out: CameraAxes): void;
}

/** The player's own control settings. */
export interface ControlSettings {
  invertPitch: boolean;
  mouseSensitivity: number;
  touchSensitivity: number;
  /** Pushing a stick or a key, she steadies herself on a target (see {@link AimHelp}). */
  aimHelp: boolean;
  /** On a touch screen the guns fire while a target is locked. */
  autoFire: boolean;
  /** She rolls back upright by herself. */
  keepLevel: boolean;
}

/**
 * Flying the ship: reads the mouse, the thumbs and the keys, turns them into `flight`
 * orders, and draws the lock reticle, the arrows and the marks.
 *
 * ## The rules of it
 *
 *  - **She flies forward by herself** from the moment the pilot takes the controls.
 *    There is no throttle to mind: hold BOOST to go faster, hold BRAKE to stop, and
 *    through a hard turn she eases off by herself ({@link Cruise}).
 *  - **Point where you want to go.** With a mouse the ship turns to the mark you move.
 *    With a thumb, the stick turns her as hard as you push it. Keys do the same.
 *  - Until the pilot has the controls she waits. With a mouse that is also what
 *    Escape does: it hands the cursor back, and the ship stops.
 *
 * It owns the aggregation, not the feel: thresholds and dimensions come through the
 * resolved {@link FlightHudLayout}, and what is locked or how fast the ship turns is
 * the sim's business.
 */
export class FlightControls {
  private readonly container: HTMLDivElement;
  private readonly mouse: MouseAim;
  private readonly stick: SteerStick;
  private readonly buttons: FlightButtons;
  private readonly marks: FlightMarks;
  private readonly reticle: LockReticle;
  private readonly enemyArrows: EnemyArrows;
  private readonly speedReadout: SpeedReadout;
  private readonly sender: FlightOrderSender;
  private readonly aimHelp = new AimHelp();
  private readonly cruise = new Cruise();

  private layout: FlightHudLayout;
  private mode: InputMode = inputMode();
  private settings: ControlSettings = {
    invertPitch: false,
    mouseSensitivity: 1,
    touchSensitivity: 1,
    aimHelp: true,
    autoFire: true,
    keepLevel: true,
  };
  private enabled = false;
  /** Keys down, by `KeyboardEvent.code`. */
  private readonly keysDown = new Set<string>();
  /** A finger has been on the controls this match. */
  private touched = false;
  private launching = false;
  /** She points another way than the pilot left her, and the view is still coming round. */
  private thrown = false;
  private bouncedAt = -Infinity;
  private seekersPulled = false;
  /** The afterburner has been lit since the pilot's last press, and has gone out again by itself. */
  private boostLit = false;
  private boostSpent = false;
  private boostAskedAt = -Infinity;

  // Per-frame scratch — this runs every render frame, so nothing here allocates.
  private readonly input: FlightInputState = {
    throttle: 0,
    turn: 0,
    pitchStick: 0,
    aim: null,
    level: true,
    boost: false,
    triggers: 0,
  };
  private readonly view: CameraView = { fovRad: 0.8, betaRad: Math.PI / 2 };
  private readonly camera: CameraAxes = {
    right: { x: 0, y: 0, z: 1 },
    up: { x: 0, y: 1, z: 0 },
    forward: { x: 1, y: 0, z: 0 },
    tanX: 1,
    tanY: 1,
  };
  private readonly projected: ProjectedPoint = { x: 0, y: 0, behind: false };
  private readonly frame: FrameAttitude = { heading: 0, pitch: 0, up: { x: 0, y: 1, z: 0 } };
  private readonly nose: Direction = { x: 1, y: 0, z: 0 };

  // Reticle geometry is recomputed only when one of its inputs moves (see
  // `updateZone`). Compared field by field rather than through a composite key:
  // this runs every frame, and a template string would allocate on all of them.
  private zoneCone = Number.NaN;
  private zoneFov = Number.NaN;
  private zoneBeta = Number.NaN;
  private zoneWidth = Number.NaN;
  private zoneHeight = Number.NaN;
  /** What the hull can do, cached against the fit that produced it (see `resolveHull`). */
  private readonly hull = { coneDeg: 0, turnRate: 0 };
  private hullShipId: string | null = null;
  private hullModuleCount = -1;

  constructor(
    private readonly root: HTMLElement,
    private readonly configs: ConfigService,
    private readonly session: GameSession,
    private readonly playerId: EntityId,
    private readonly binding: FlightHudBinding,
    layout: FlightHudLayout,
    /** A missile was asked for with nothing locked. */
    private readonly onBlockedFire: (() => void) | null = null,
  ) {
    this.layout = layout;
    this.container = document.createElement("div");
    this.container.className = "hud-flight hidden";
    root.appendChild(this.container);

    this.stick = new SteerStick(this.container, binding.inputSurface, layout);
    this.buttons = new FlightButtons(root, configs, session, layout);
    this.mouse = new MouseAim(binding.inputSurface);
    this.reticle = new LockReticle(this.container, layout);
    this.enemyArrows = new EnemyArrows(this.container, layout);
    this.speedReadout = new SpeedReadout(this.container);
    this.marks = new FlightMarks(root);
    this.sender = new FlightOrderSender((order) => this.session.order(order), this.orderPolicy(layout));
    session.onFlightInputLost = () => this.sender.resync();
    this.applyLayout(layout);

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
  }

  /** Adopt a freshly resolved layout (theme hot-reload, rotation, resize). */
  applyLayout(layout: FlightHudLayout): void {
    this.layout = layout;
    this.root.dataset["input"] = this.mode;
    this.stick.applyLayout(layout);
    this.buttons.applyLayout(layout, this.mode);
    this.reticle.applyLayout(layout);
    this.enemyArrows.applyLayout(layout);
    this.speedReadout.applyLayout(layout);
    this.sender.setPolicy(this.orderPolicy(layout));
    // Viewport/scale feed the reticle size — force a recompute on the next frame.
    this.zoneCone = Number.NaN;
  }

  /**
   * Drop the cached stat resolution (ship/module config hot-reload). Cheap: the
   * next frame re-resolves and the reticle re-sizes itself.
   */
  refresh(): void {
    this.hullShipId = null;
    this.hullModuleCount = -1;
    this.zoneCone = Number.NaN;
  }

  setSettings(settings: ControlSettings): void {
    this.settings = settings;
    this.mouse.setInverted(settings.invertPitch);
    this.mouse.setSensitivity(settings.mouseSensitivity);
    this.stick.setInverted(settings.invertPitch);
    this.stick.setSensitivity(settings.touchSensitivity);
  }

  /** Orders emitted so far this match — debug overlays and the rate-limit test. */
  get ordersSent(): number {
    return this.sender.sentCount;
  }

  /** The state last handed to the sim (debug / tests). */
  get lastSent(): Readonly<FlightInputState> {
    return this.sender.lastSent;
  }

  /**
   * One render frame. `alpha` is the render-loop interpolation factor, used so the
   * marks and the bracket track the same interpolated ships the 3D view draws
   * rather than juddering at the sim rate.
   */
  update(cur: Snapshot, prev: Snapshot, alpha: number, dtMs: number, nowMs: number): void {
    if (this.mode !== inputMode()) {
      this.mode = inputMode();
      this.applyLayout(this.layout);
    }
    const ship = findShip(cur, this.playerId);
    const live = cur.phase === "live";
    // Taken during the countdown already, so GO is not spent reaching for the mouse.
    const playing = live || cur.phase === "countdown";
    this.mouse.setEnabled(playing);
    this.setEnabled(ship !== undefined && live);
    if (ship) this.buttonsFor(ship, cur, live ? this.input.triggers : 0);
    this.marks.invite(playing && ship !== undefined && this.mode === "mouse" && !this.mouse.engaged);
    if (!this.enabled || !ship) return;

    this.steer(cur, prev, alpha, ship, dtMs, nowMs);
    const boosting = this.driveBoost(cur, ship, nowMs);
    const braking = this.buttons.brakeHeld || keyHeld(this.keysDown, "brake");
    const cruising = this.cruise.throttle(this.turning(ship), dtMs);
    this.input.throttle = !this.flying || braking ? 0 : boosting ? 1 : cruising;
    this.input.level = this.settings.keepLevel;
    this.input.boost = boosting;
    this.input.triggers = this.triggers(ship);
    this.sender.update(this.input, nowMs);

    this.reticle.updateFeedback(dtMs);
    this.updateReticle(cur, prev, alpha, ship);
    this.updateEnemyArrows(cur, prev, alpha, ship);
    this.speedReadout.update(ship, nowMs);
  }

  /** Results screen and shutdown: let go of the mouse and everything held. */
  release(): void {
    this.mouse.setEnabled(false);
    this.marks.invite(false);
    this.setEnabled(false);
  }

  /**
   * Whether the pilot has the controls. A mouse has them while it is captured. Fingers
   * take them with their first touch, and keep them: there is nothing to let go of.
   */
  private get flying(): boolean {
    return this.mode === "mouse" ? this.mouse.engaged : this.touched;
  }

  private setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.container.classList.toggle("hidden", !enabled);
    this.stick.setEnabled(enabled);
    this.buttons.setEnabled(enabled);
    // Nobody starts a life shooting, whatever they were holding at the end of the last.
    this.mouse.letGo();
    if (enabled) {
      // A new hull (or a new life) starts with no held input at all, and from its own nose.
      this.thrown = true;
      this.sender.resync();
      return;
    }
    // Steering keys stay: keyup is always listened for, so whatever is in here is
    // genuinely still held.
    for (const code of this.keysDown) if (isTriggerKey(code)) this.keysDown.delete(code);
    this.launching = false;
    this.input.triggers = 0;
    this.enemyArrows.clear();
    this.marks.nose(null);
    this.marks.aim(null);
  }

  /** Where the pilot wants to go this frame, from whichever control they are using. */
  private steer(cur: Snapshot, prev: Snapshot, alpha: number, ship: ShipSnapshot, dtMs: number, nowMs: number): void {
    const was = findShip(prev, ship.id) ?? ship;
    interpolateFrame(was.heading, was.pitch, was.up, ship.heading, ship.pitch, ship.up, alpha, this.frame);
    facingVec(this.frame.heading, this.frame.pitch, this.nose);

    // The sim flies her out of the bay itself and drops our orders meanwhile, so it
    // has to be told where we stand once it lets go.
    if (this.launching && !ship.launchLocked) this.sender.resync();
    this.launching = ship.launchLocked === true;

    const held = (key: Parameters<typeof keyHeld>[1]): number => (keyHeld(this.keysDown, key) ? 1 : 0);
    const turn = (held("right") - held("left")) * TURN_SIGN_FOR_SCREEN_RIGHT;
    const pitch = (held("up") - held("down")) * (this.settings.invertPitch ? -1 : 1);
    const byKeys = turn !== 0 || pitch !== 0;
    if (this.stick.held || (byKeys && this.mode === "touch")) this.touched = true;

    this.binding.cameraAxes(this.camera);
    if (this.thrown && nowMs - this.bouncedAt >= BOUNCE_MS) {
      this.thrown = dot(this.camera.forward, this.nose) < VIEW_SETTLED;
    }
    const aiming = this.mode === "mouse" && this.mouse.engaged && !byKeys && !this.launching && !this.thrown;
    if (aiming) {
      this.mouse.update(this.camera);
    } else {
      this.mouse.recentre(this.nose);
    }
    this.input.aim = aiming ? this.mouse.aim : null;
    this.input.turn = byKeys ? turn : this.stick.turn;
    this.input.pitchStick = byKeys ? pitch : this.stick.pitch;
    if (!aiming && this.settings.aimHelp) {
      const target = ship.targetId === null ? undefined : findShip(cur, ship.targetId);
      this.aimHelp.steer(this.input, ship, target, (this.resolveHull(ship).coneDeg * Math.PI) / 360, dtMs);
    }

    const x = was.pos.x + (ship.pos.x - was.pos.x) * alpha;
    const y = was.pos.y + (ship.pos.y - was.pos.y) * alpha;
    const z = was.pos.z + (ship.pos.z - was.pos.z) * alpha;
    const at = (to: Direction): ProjectedPoint | null =>
      this.binding.project(x + to.x * MARK_DISTANCE, y + to.y * MARK_DISTANCE, z + to.z * MARK_DISTANCE, this.projected)
        ? this.projected
        : null;
    this.marks.nose(at(this.nose));
    this.marks.aim(aiming ? at(this.mouse.aim) : null);
  }

  /** How hard she is told to turn, where 1 is all this hull can do. */
  private turning(ship: ShipSnapshot): number {
    const { aim, turn, pitchStick } = this.input;
    if (!aim) return Math.hypot(turn, pitchStick);
    const { turnRate } = this.resolveHull(ship);
    return turnRate > 0 ? Math.acos(clamp(dot(aim, this.nose), -1, 1)) / (turnRate * AIM_SETTLE_SEC) : 0;
  }

  /**
   * The edge of the arena turned her back inside. Where the pilot was pointing is outside,
   * and the view needs a moment to come round: until it has, she flies on the way she was
   * sent, or she would turn straight back into the wall.
   */
  consumeEvents(events: readonly SimEvent[], nowMs: number): void {
    if (nowMs - this.bouncedAt < NEXT_BOUNCE_MS) return;
    for (const event of events) {
      if (event.type !== "boundaryHit" || event.entityId !== this.playerId) continue;
      if (event.rule !== "bounce" && event.rule !== "damageAndBounce") continue;
      this.bouncedAt = nowMs;
      this.thrown = true;
    }
  }

  /** One of the pilot's shots landed. */
  hit(): void {
    this.marks.hit();
  }

  /** Hardpoint bits of every weapon to fire this frame. */
  private triggers(ship: ShipSnapshot): number {
    const { guns, seekers } = this.buttons;
    let mask = this.buttons.triggers;
    if (mask !== 0) this.touched = true;
    if (this.mouse.guns || keyHeld(this.keysDown, "guns")) mask |= guns;
    if (this.mouse.missiles || keyHeld(this.keysDown, "missiles")) mask |= seekers;
    // Two thumbs cannot steer, boost and shoot at once. The sim still holds fire while
    // the target is out of range or behind a rock.
    if (this.mode === "touch" && this.settings.autoFire && ship.locked) mask |= guns;
    const pulled = (mask & seekers) !== 0;
    if (pulled && !this.seekersPulled && !ship.locked) {
      this.reticle.flashNoLock();
      this.onBlockedFire?.();
    }
    this.seekersPulled = pulled;
    return mask;
  }

  /**
   * Hold to boost. The afterburner is a module with a switch, so this works the switch
   * to match the pilot's finger. Returns whether it is burning.
   *
   * Run dry, it stays off until the next press: held down, it would otherwise cough
   * along on every drop the tank regains.
   */
  private driveBoost(cur: Snapshot, ship: ShipSnapshot, nowMs: number): boolean {
    const module = ship.modules[firstBoostModuleIndex(this.configs, ship.modules)];
    if (!module) return false;
    const held = this.buttons.boostHeld || keyHeld(this.keysDown, "boost");
    const lit = module.state === "active" || module.state === "deploying";
    if (held) this.touched = true;
    if (!held) this.boostLit = this.boostSpent = false;
    else if (lit) this.boostLit = true;
    const wanted = held && !this.boostSpent && !carriesFlag(cur, ship.id);
    if (wanted !== lit && nowMs - this.boostAskedAt >= BOOST_ANSWER_MS) {
      if (wanted && this.boostLit) {
        this.boostSpent = true;
      } else if (!wanted || tankReady(module, this.configs.get<ModuleConfig>("module", module.moduleId))) {
        this.boostAskedAt = nowMs;
        this.session.order({ kind: "moduleToggle", hardpointIndex: module.hardpointIndex });
      }
    }
    return module.state === "active";
  }

  private buttonsFor(ship: ShipSnapshot, cur: Snapshot, firing: number): void {
    this.buttons.update(ship, {
      firing,
      boosting: this.input.boost,
      boostBlocked: carriesFlag(cur, ship.id),
      braking: this.buttons.brakeHeld || keyHeld(this.keysDown, "brake"),
    });
  }

  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (isTextEntry(ev.target) || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.code === "Escape") {
      this.mouse.release();
      return;
    }
    const number = numberKeyOf(ev.code);
    if (number !== null) {
      if (!ev.repeat) this.buttons.tap(number);
      return;
    }
    if (!flightKeyOf(ev.code)) return;
    // Arrows and Space would scroll the page, or press whatever has the focus.
    ev.preventDefault();
    if (ev.repeat) return;
    // Held through "3-2-1" and the respawn wait, a key bites on GO. Never a trigger.
    if (!this.enabled && isTriggerKey(ev.code)) return;
    this.keysDown.add(ev.code);
    this.mouse.engage();
  };

  private readonly onKeyUp = (ev: KeyboardEvent): void => {
    this.keysDown.delete(ev.code);
  };

  /**
   * Alt-tab, a focus steal or the settings overlay opening must not leave a key
   * stuck down — a jammed "D" would fly the ship in a circle while the player is
   * looking at another window.
   */
  private readonly onBlur = (): void => {
    this.keysDown.clear();
  };

  /** Zone circle + target bracket for this frame. */
  private updateReticle(cur: Snapshot, prev: Snapshot, alpha: number, ship: ShipSnapshot): void {
    this.binding.cameraView(this.view);
    this.updateZone(ship);

    const targetId = ship.targetId;
    if (targetId === null) {
      this.reticle.update(false, 0, 0, 0, false);
      return;
    }
    const curTarget = findShip(cur, targetId);
    if (!curTarget) {
      this.reticle.update(false, 0, 0, 0, false);
      return;
    }
    const prevTarget = findShip(prev, targetId) ?? curTarget;
    const x = prevTarget.pos.x + (curTarget.pos.x - prevTarget.pos.x) * alpha;
    const y = prevTarget.pos.y + (curTarget.pos.y - prevTarget.pos.y) * alpha;
    const z = prevTarget.pos.z + (curTarget.pos.z - prevTarget.pos.z) * alpha;
    // Bracket the hull centre — which in the bubble is at the ship's own
    // altitude, not on a plane (BUBBLE.md §C). A candidate behind the camera
    // projects mirrored, so the bracket hides and the arrow takes over.
    const projected = this.binding.project(x, y, z, this.projected);
    const onScreen = projected && !this.projected.behind;
    const distance = Math.hypot(x - ship.pos.x, y - ship.pos.y, z - ship.pos.z);
    this.reticle.update(
      onScreen,
      this.projected.x,
      this.projected.y,
      ship.lockProgress,
      ship.locked,
      distance,
      this.session.displayNameFor(curTarget.id),
    );
  }

  /**
   * Off-screen enemy arrows (BUBBLE.md §C). One pass over the snapshot's ships:
   * enemies of the player's team get offered to the pool, which decides for each
   * whether it is far enough outside the safe rect (or behind the camera) to
   * deserve an arrow. Allied ships and the player never get one — the feature
   * answers "where is the thing shooting at me", not "where is everyone".
   */
  private updateEnemyArrows(cur: Snapshot, prev: Snapshot, alpha: number, ship: ShipSnapshot): void {
    this.enemyArrows.begin();
    if (this.layout.enemyArrows.enabled) {
      const px = ship.pos.x;
      const py = ship.pos.y;
      const pz = ship.pos.z;
      for (let i = 0; i < cur.ships.length; i++) {
        const enemy = cur.ships[i]!;
        if (enemy.team === ship.team) continue;
        const p = findShip(prev, enemy.id) ?? enemy;
        const x = p.pos.x + (enemy.pos.x - p.pos.x) * alpha;
        const y = p.pos.y + (enemy.pos.y - p.pos.y) * alpha;
        const z = p.pos.z + (enemy.pos.z - p.pos.z) * alpha;
        if (!this.binding.project(x, y, z, this.projected)) continue;
        // True 3D distance: the fade is about how far away the contact is, and in
        // a bubble a planar distance would call an enemy 200 units overhead close.
        const distance = Math.hypot(x - px, y - py, z - pz);
        this.enemyArrows.place(this.projected, distance, enemy.id === ship.targetId);
      }
      // CTF flags and delivery bases get separate reserved pools. Unlike ships,
      // objectives are never lock candidates; their projected markers remain
      // visible in the central play area as well as on the directional track.
      if (cur.flags.length > 0) {
        for (let i = 0; i < cur.flags.length; i++) {
          const flag = cur.flags[i]!;
          if (!this.binding.project(flag.pos.x, flag.pos.y, flag.pos.z, this.projected)) continue;
          const distance = Math.hypot(flag.pos.x - px, flag.pos.y - py, flag.pos.z - pz);
          this.enemyArrows.placeFlag(this.projected, distance, flag.team === ship.team);
        }
        for (let i = 0; i < cur.flags.length; i++) {
          const flag = cur.flags[i]!;
          // At home, the flag and its base occupy the same point. The pennant
          // owns that HUD cue so the two symbols never stack into an illegible
          // blob; once it moves, its delivery location is independently shown.
          if (flag.state === "home") continue;
          if (!this.binding.project(flag.home.x, flag.home.y, flag.home.z, this.projected)) continue;
          const distance = Math.hypot(flag.home.x - px, flag.home.y - py, flag.home.z - pz);
          this.enemyArrows.placeBase(this.projected, distance, flag.team === ship.team);
        }
      }
      if (cur.repairGates && ship.hull < ship.hullMax * REPAIR_CUE_BELOW) {
        const gate = nearestRepairGate(cur.repairGates, ship);
        if (gate && this.binding.project(gate.pos.x, gate.pos.y, gate.pos.z, this.projected)) {
          this.enemyArrows.placeRepair(this.projected, Math.hypot(gate.pos.x - px, gate.pos.y - py, gate.pos.z - pz));
        }
      }
    }
    this.enemyArrows.finish();
  }

  /**
   * Re-derive the zone circle when (and only when) something it depends on
   * moved: the resolved cone, the camera's fov/tilt, or the viewport. The
   * projection is a handful of trig calls, but it also allocates a result object.
   */
  private updateZone(ship: ShipSnapshot): void {
    const cone = this.resolveHull(ship).coneDeg;
    const viewport = this.layout.viewport;
    // The ship pitch handed to `reticleRadiusPx` is ZERO, deliberately. It sizes the lock cone from the angle
    // between the camera axis and the nose, which it computes as
    // `view.betaRad - shipPitchRad`. The chase rig rolls with the ship
    // (BUBBLE.md §A), so its orbit beta is now expressed in the SHIP's frame,
    // where the nose is level by construction — the ship's pitch is already
    // accounted for by the frame itself and subtracting it again would
    // double-count. That makes the effective tilt constant, which is exactly the
    // behaviour `reticleRadiusPx` documents for a rig that looks down the nose:
    // the ring no longer breathes at all through a climb or a loop.
    if (
      cone === this.zoneCone &&
      this.view.fovRad === this.zoneFov &&
      this.view.betaRad === this.zoneBeta &&
      viewport.width === this.zoneWidth &&
      viewport.height === this.zoneHeight
    ) {
      return;
    }
    this.zoneCone = cone;
    this.zoneFov = this.view.fovRad;
    this.zoneBeta = this.view.betaRad;
    this.zoneWidth = viewport.width;
    this.zoneHeight = viewport.height;
    const size = reticleRadiusPx(cone, this.view, viewport, this.layout.reticle, 0);
    this.reticle.setZone(size.radiusPx, size.clamped);
  }

  /**
   * The player's resolved lock cone and turn rate — ship class through the same
   * {@link resolveShipStats} stack the sim uses, so a module that widens the
   * sensor cone widens the drawn zone with no HUD change at all.
   *
   * Cached against ship id + module count: a fitting is fixed for a match, and
   * the count is what changes on a respawn into a different hull. DB upgrade
   * levels are deliberately not applied here — the client does not know them
   * offline, and the reticle is a zone hint, not a firing solution.
   */
  private resolveHull(ship: ShipSnapshot): { readonly coneDeg: number; readonly turnRate: number } {
    const shipId = this.session.shipConfigIdFor(this.playerId);
    if (!shipId) return this.hull;
    if (shipId === this.hullShipId && ship.modules.length === this.hullModuleCount) return this.hull;
    this.hullShipId = shipId;
    this.hullModuleCount = ship.modules.length;
    const cfg = this.configs.get<ShipConfig>("ship", shipId);
    if (!cfg) {
      log.warn(`unknown ship config ${shipId} — reticle keeps its last cone`);
      return this.hull;
    }
    const fittedModuleIds: string[] = [];
    for (let i = 0; i < ship.modules.length; i++) fittedModuleIds.push(ship.modules[i]!.moduleId);
    const { sensors, engine } = resolveShipStats(cfg, this.configs, { fittedModuleIds });
    this.hull.coneDeg = sensors.coneDeg;
    this.hull.turnRate = engine.turnRate;
    return this.hull;
  }

  /**
   * The theme's order floor, raised if it would spend more than the flight
   * sender's share of the server's `tuning.maxOrdersPerSec` (FLIGHT.md §4 —
   * flight input must stay comfortably inside the rate limit).
   */
  private resolvedMinInterval(layout: FlightHudLayout): number {
    const tuning = this.configs.getAll<TuningConfig>("tuning")[0];
    return orderMinIntervalMs(layout, tuning?.maxOrdersPerSec);
  }

  private orderPolicy(layout: FlightHudLayout): FlightOrderPolicy {
    const tuning = this.configs.getAll<TuningConfig>("tuning")[0];
    return {
      ...layout.orders,
      minIntervalMs: this.resolvedMinInterval(layout),
      maxOrdersPerSec: tuning?.maxOrdersPerSec ?? DEFAULT_MAX_ORDERS_PER_SEC,
      budgetShare: FLIGHT_ORDER_BUDGET_SHARE,
    };
  }

  dispose(): void {
    this.session.onFlightInputLost = null;
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.mouse.dispose();
    this.stick.dispose();
    this.buttons.dispose();
    this.marks.dispose();
    this.reticle.dispose();
    this.enemyArrows.dispose();
    this.speedReadout.dispose();
    this.container.remove();
    delete this.root.dataset["input"];
  }
}

function isTriggerKey(code: string): boolean {
  const key = flightKeyOf(code);
  return key === "guns" || key === "missiles";
}

/**
 * True when a keystroke belongs to a text field — the settings overlay and the
 * dev editor both sit over the HUD, and typing "was" in one of them must not
 * throttle up.
 */
export function isTextEntry(target: unknown): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
