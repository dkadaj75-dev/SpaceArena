import {
  Color3,
  HemisphericLight,
  Quaternion,
  TransformNode,
  Vector3,
  type AbstractMesh,
  type InstancedMesh,
  type Light,
  type Mesh,
  type Scene,
} from "@babylonjs/core";
import {
  createLogger,
  isFilmed,
  type ArenaConfig,
  type ConfigService,
  type MissionArrivals,
  type MissionFlyIn,
  type MissionOrbit,
  type MissionShot,
  type MissionTakeoff,
  type ShipConfig,
  type ShipSnapshot,
  type SimEvent,
  type ThemeConfig,
  type TutorialConfig,
  type TutorialStep,
  type Vec3,
} from "@space-arena/shared";
import type { AudioManager } from "../../audio/AudioManager.js";
import { HANGAR_LAUNCH_SOUNDS } from "../../audio/soundIds.js";
import { AssetRegistry } from "../../core/AssetRegistry.js";
import { takeHaze } from "../../core/haze.js";
import type { ViewManager } from "../EntityView.js";
import type { GameSession } from "../GameSession.js";
import { loadLandingGear } from "../landingGear.js";
import { juiceSettingsOf, type JuiceSettings } from "../juice/juiceSettings.js";
import { ShipSocketRig, type ParticleQuality } from "../ShipSocketRig.js";
import { findShip } from "../snapshotLookup.js";
import type { TacticalCamera } from "../TacticalCamera.js";
import type { TutorialDirector, TutorialOutcome, TutorialStepView } from "../tutorial/TutorialDirector.js";
import type { ProjectedPoint } from "../hud/flightHudLayout.js";
import { Anchor, RiftBeam } from "./Anchor.js";
import type { OrbitView } from "./OrbitView.js";
import { ContainmentField } from "./ContainmentField.js";
import { MissionScreen, type MissionScreenCallbacks } from "./MissionScreen.js";
import { Takeoff } from "./Takeoff.js";
import { Wormhole } from "./Wormhole.js";

const log = createLogger("Mission");

/** The rift's voice. Files rather than registered ids: only a mission ever loads them. */
const SFX = "sounds/sfx/";
const SOUND = {
  stir: `${SFX}rift_stir.mp3`,
  open: `${SFX}rift_open.mp3`,
  swell: `${SFX}rift_open.mp3`,
  shut: `${SFX}rift_shut.mp3`,
  pass: `${SFX}rift_pass.mp3`,
  drone: `${SFX}rift_loop.wav`,
  anchor: `${SFX}anchor_fall.mp3`,
} as const;
const DRONE_KEY = "mission.rift";

/** Seconds a shot fades up from black when the one before it was not a shot, and out to one that is not. */
const FADE_IN_SEC = 1.4;
const FADE_OUT_SEC = 0.5;
/** And the pilot's own view comes back over. */
const RETURN_SEC = 0.7;

/**
 * The ship leaves its bay: seconds the camera only watches it go, and seconds it
 * then takes to fall in behind it. It gets there as the pilot is given the stick.
 */
const AWAY = { watchSec: 0.4, chaseSec: 1.5, kick: 0.5 } as const;

/** A ship flying in is never quite still, and this many units from where it is headed it is taken to have arrived. */
const FLY_IN = { roll: 0.05, pitch: 0.012, y: 0.12, throttle: 0.85, there: 0.02 } as const;

/** A beam that stands up out of the ground, in slow pulses: its size, and seconds it takes to come up. */
const SIGNAL = { height: 900, width: 2.2, riseSec: 2.5 } as const;

/** What is standing in the way of the mission, or is being looked after in it. */
export type MissionTargets = Pick<TutorialDirector, "defendId" | "bossId" | "anchors">;

/** The opening is slower about it, and goes through black between its own shots too. */
const ORBIT_FADE_IN_SEC = 2.2;
const ORBIT_FADE_OUT_SEC = 1.3;

/** The world slows as the boss breaks up. */
const LAST_BLOW = { sec: 2.2, pace: 0.3 } as const;

/** Seconds a ship takes to come out of the rift and leave the frame, and between two of them. */
const ARRIVAL_SEC = 4.6;
const ARRIVAL_GAP_SEC = 1.3;
/** Share of the shot that has passed when the first one shows. */
const ARRIVAL_START = 0.08;

/** How dark the station is once the reactor has gone. */
const BLACKOUT = 0.45;

/** Cold light that only falls on the attackers: black hulls, under a sun that has gone out. */
const RAIDER_LIGHT = { intensity: 2, sky: new Color3(0.72, 0.84, 1), ground: new Color3(0.2, 0.16, 0.3) } as const;

/** The slow turn around what was lost, on a failed mission. */
const AFTERMATH = { distance: 52, height: 10, radPerSec: 0.045 } as const;
/** Or, when it was the pilot, the camera backing away from the wreck. */
const WRECK_RISE = 1.6;

export interface MissionStageDeps {
  scene: Scene;
  configs: ConfigService;
  camera: TacticalCamera;
  audio: Pick<AudioManager, "play" | "playLoop" | "stopLoop" | "preload">;
  arena: ArenaConfig;
  particles: ParticleQuality;
  /** The ships on screen. */
  view: Pick<ViewManager, "drawn" | "staged">;
  screen: MissionScreenCallbacks;
  /** What the opening is drawn with. Without it the mission must not be given a step in orbit. */
  globe?: OrbitView | null;
  /** The opening begins, with its own music, or is over. */
  onOpening?: (playing: boolean) => void;
  /** Where a point in the world is on the screen, in CSS pixels; false if there is no saying. */
  project: (x: number, y: number, z: number, out: ProjectedPoint) => boolean;
}

/** One of the mission's `anchors`: what is drawn, and the target that goes with it. */
interface Stake {
  id: string;
  name: string;
  view: Anchor;
  entity: number | null;
  /** Share of its hull that is left. */
  health: number;
}

interface Arrival {
  node: InstancedMesh;
  rig: ShipSocketRig;
  /** Quadratic curve: out of the rift, past the camera's shoulder, gone. */
  path: [Vector3, Vector3, Vector3];
  /** Seconds it takes over it. */
  sec: number;
  /** Seconds until it breaks the surface; negative once it has. */
  wait: number;
  out: boolean;
  /** Leaves smoke behind it; from right beside it, that is only fog on the lens. */
  smokes: boolean;
  /** Turn a point in the ship's own axes into one in the world. */
  aboard: (point: Vector3) => void;
}

const smooth = (t: number): number => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};
const vec = ({ x, y = 0, z }: Vec3): Vector3 => new Vector3(x, y, z);

/**
 * What a mission adds to a tutorial: the rift and what holds it open, the
 * containment field round the thing being defended, the camera shots, and the end card. The director decides
 * WHEN things happen; this draws them. It never touches the sim, except that the
 * frame loop holds the sim while {@link holding} is true, and that the player's
 * ship leaves it when the closing shots begin.
 *
 * Loaded with the mission, not with the game.
 */
export class MissionStage {
  private readonly screen: MissionScreen;
  private readonly rift: Wormhole | null = null;
  private readonly field: ContainmentField | null = null;
  private readonly fieldNode: TransformNode;
  private readonly assets: AssetRegistry;
  private readonly juice: JuiceSettings;
  private readonly metersPerUnit: number;
  private readonly lights: { light: Light; intensity: number }[];
  private readonly raiderLight: HemisphericLight;
  private shot: {
    move: MissionShot | null;
    orbit: MissionOrbit | null;
    takeoff: MissionTakeoff | null;
    flyIn: MissionFlyIn | null;
    /** The last one before the fight: it plays for as long as the countdown does, and then sees the ship off. */
    away: boolean;
    /** The next step is that one. */
    leaving: boolean;
    /** What is still to be said. */
    lines: { atSec: number; text: string }[];
    length: number;
    sec: number;
    /** How much of it has passed, 0–1. */
    share: number;
    fadeIn: boolean;
    fadeOut: boolean;
    closing: boolean;
  } | null = null;
  private opening = false;
  private arrivals: Arrival[] = [];
  private takeoff: Takeoff | null = null;
  /** How far the pilot's ship still is from where the sim has it, and how fast it is getting there. */
  private inbound: { behind: number; above: number; speed: number; coast: { behind: number; above: number; sec: number } | null } | null = null;
  private readonly stakes: Stake[];
  /** What answers from under the ground, once it does. */
  private signal: RiftBeam | null = null;
  private signalSec = 0;
  /** What the pilot is sent to: an anchor, by its id, or what they are defending. */
  private goal: { anchor: string } | "defend" | null = null;
  private readonly marked: ProjectedPoint = { x: 0, y: 0, behind: false };
  /** The landing gear of the pilot's ship. */
  private readonly gear: Promise<Mesh | null>;
  /** What is left of the match's countdown. */
  private countdown = 0;
  /** Seconds since the engines were lit. */
  private awaySec = 0;
  private aftermathSec = -1;
  private integrity = 1;
  /** How black the picture is, 0–1: the camera's own fades, being inside the rift, and the lamps going. */
  private fade = 0;
  private depth = 0;
  private blackout = 0;
  private bossId: number | null = null;
  /** The most hull the boss has been seen with: it may come damaged, and its bar still starts full. */
  private bossHull = 0;
  private pilot: ShipSnapshot | undefined;
  private sinceBoss = Infinity;
  /** Where the player's ship was last seen, and where it was launched from. */
  private readonly lastSeen = new Vector3();
  private readonly pad = new Vector3();
  private downed = false;
  /** The rift that was there from the start is. */
  private standing = false;
  private time = 0;
  /** Seconds since the rift last tore, for the shake and the lamps. */
  private sinceTear = Infinity;
  private readonly eye = new Vector3();
  private readonly target = new Vector3();

  constructor(private readonly config: TutorialConfig, private readonly deps: MissionStageDeps) {
    const { scene, configs, arena, particles } = deps;
    this.assets = new AssetRegistry(scene);
    const theme = configs.get<ThemeConfig>("theme", "theme.default");
    this.juice = juiceSettingsOf(theme);
    this.metersPerUnit = theme?.hud?.metersPerUnit ?? 1;
    this.screen = new MissionScreen(document.body, config.defend?.name, deps.screen);
    this.fade = config.steps[0] && isFilmed(config.steps[0]) ? 1 : 0;
    this.screen.setVeil(this.fade);

    const budget = particles.enabled ? particles.budgetMultiplier : 0;
    if (config.rift) {
      const sun = arena.render?.skybox.sun?.dir ?? [0, 1, 0];
      this.rift = new Wormhole(scene, {
        position: vec(config.rift.position),
        radius: config.rift.radius,
        groundY: arena.bounds.shape === "box" ? (arena.bounds.floorY ?? 0) : 0,
        sun: { x: sun[0]!, y: sun[1]!, z: sun[2]! },
        motes: Math.round(900 * budget),
        detail: budget >= 1 ? 40 : 20,
      });
    }
    const anchorSun = arena.render?.skybox.sun?.dir ?? [0, 1, 0];
    this.stakes = (config.rift ? (config.anchors ?? []) : []).map(({ id, name, position }) => ({
      id,
      name,
      view: new Anchor(scene, {
        position: vec(position),
        rift: vec(config.rift!.position),
        riftRadius: config.rift!.radius,
        sun: { x: anchorSun[0]!, y: anchorSun[1]!, z: anchorSun[2]! },
      }),
      entity: null,
      health: 1,
    }));
    this.fieldNode = new TransformNode("mission.field", scene);
    if (config.defend) {
      this.fieldNode.position = vec(config.defend.position);
      this.field = new ContainmentField(scene, this.fieldNode, config.defend.radius);
    }
    this.lights = scene.lights.filter((light) => light.isEnabled()).map((light) => ({ light, intensity: light.intensity }));
    this.raiderLight = new HemisphericLight("mission.raiders", new Vector3(-0.4, 0.8, -0.5), scene);
    this.raiderLight.intensity = RAIDER_LIGHT.intensity;
    this.raiderLight.diffuse = RAIDER_LIGHT.sky;
    this.raiderLight.groundColor = RAIDER_LIGHT.ground;
    this.raiderLight.includedOnlyMeshes = this.raiderHulls();
    const ship = config.steps.some((step) => step.takeoff) ? configs.get<ShipConfig>("ship", config.pilot.ship) : undefined;
    this.gear = ship ? loadLandingGear(this.assets, ship.render) : Promise.resolve(null);
    const cues = config.steps.flatMap((step) => (step.sound ? [step.sound] : []));
    const { anchor, ...rift } = SOUND;
    deps.audio.preload([...new Set([...Object.values(rift), ...(config.anchors ? [anchor] : []), ...cues])]);
  }

  /** The shared masters of every hull that flies against the player, at every level of detail. */
  private raiderHulls(): AbstractMesh[] {
    const { configs } = this.deps;
    const ids = this.config.steps.flatMap((step) => [...(step.wave ?? []), ...(step.arrivals ? [step.arrivals] : [])].map(({ ship }) => ship));
    return [...new Set(ids)].flatMap((id) => {
      const ship = configs.get<ShipConfig>("ship", id);
      if (!ship) return [];
      const hull: Mesh = this.assets.getShipMaster(ship.render);
      return [hull, ...hull.getLODLevels().flatMap((level) => (level.mesh ? [level.mesh] : []))];
    });
  }

  /** The mission has the camera: a shot is playing, or it is over. */
  get filming(): boolean {
    return this.shot !== null || this.aftermathSec >= 0;
  }

  /**
   * How fast the sim runs. It waits for a shot that ends with the pilot back at
   * the controls, and not for the closing ones: by then it is only scenery.
   */
  get pace(): number {
    const { shot } = this;
    if (shot && !shot.closing && !shot.away) {
      // The match counts down under the end of the lift-off, so that the ship leaves as it is over.
      return shot.leaving && this.countdown > 0 && shot.length - shot.sec <= this.countdown ? 1 : 0;
    }
    return this.sinceBoss < LAST_BLOW.sec ? LAST_BLOW.pace : 1;
  }

  /** Put a step's words on screen; the coach mark takes the ones that are not cinematic. */
  present(view: TutorialStepView | null): void {
    if (view?.cinematic) this.screen.showShot(view.instructor, view.title, view.text);
  }

  /** A step begins, or is cut past on the way to another one. */
  enter(step: TutorialStep, cut: boolean): void {
    const { audio } = this.deps;
    if (!cut) this.setOpening(step.orbit !== undefined);
    // Not while the camera is still over another world: the rift mirrors the place it is in.
    if (this.config.rift?.open && !step.orbit && !this.standing) {
      this.standing = true;
      this.rift?.enter("open", true);
    }
    const { condition } = step;
    this.goal = condition.kind === "anchor-destroyed" ? condition : (step.goal ?? null);
    if (step.rift && this.rift) {
      this.rift.enter(step.rift, cut);
      if (!cut) {
        audio.play(SOUND[step.rift]);
        if (step.rift !== "stir") this.sinceTear = 0;
      }
    }
    if (step.signal && !this.signal) {
      const from = vec(step.signal);
      this.signal = new RiftBeam(this.deps.scene, from, from.add(new Vector3(0, SIGNAL.height, 0)), SIGNAL.width);
    }
    if (cut) return;
    if (step.sound) audio.play(step.sound);
    if (step.wave?.some((ship) => !ship.at)) this.breach();
    this.clearArrivals();

    const last = this.shot;
    if (step.away) {
      this.seeOff(step);
      return;
    }
    if (!isFilmed(step) || step.condition.kind !== "dwell") {
      this.shot = null;
      this.dropTakeoff();
      this.screen.endShot();
      this.fade = last && !last.away ? 1 : 0;
      // The ship is flying and the camera on its way to it, if it is not there already.
      if (last?.away) this.deps.camera.glideBack(AWAY.chaseSec / 2);
      else if (last) this.deps.camera.setCinematicShot(null);
      return;
    }
    const rest = this.config.steps.slice(this.config.steps.indexOf(step) + 1);
    this.shot = {
      move: step.shot ?? null,
      orbit: step.orbit ?? null,
      takeoff: step.takeoff ?? null,
      flyIn: step.flyIn ?? null,
      away: false,
      leaving: rest[0]?.away === true,
      lines: [...(step.more ?? [])],
      length: step.condition.seconds,
      sec: 0,
      share: 0,
      fadeIn: !last || last.orbit !== null || step.orbit !== undefined,
      fadeOut: step.orbit !== undefined || (rest.length > 0 && !isFilmed(rest[0]!) && !rest[0]!.away),
      closing: rest.every((later) => isFilmed(later)),
    };
    if (!step.takeoff) this.dropTakeoff();
    if (step.cards) this.screen.showCards(step.cards);
    if (step.arrivals && step.shot && this.config.rift) this.stageArrivals(step.arrivals, step.shot, this.shot.length);
  }

  /**
   * The ship goes. Whoever skipped what came before has the countdown still to
   * sit out, and sees the end of the lift-off in that time.
   */
  private seeOff(step: TutorialStep): void {
    const { steps } = this.config;
    const before = steps.slice(0, steps.indexOf(step)).reverse().find((earlier) => earlier.takeoff ?? earlier.flyIn);
    const move = before?.shot ?? null;
    const last = this.shot;
    this.awaySec = 0;
    this.shot = {
      move,
      orbit: null,
      takeoff: before?.takeoff ?? null,
      flyIn: before?.flyIn ?? null,
      away: true,
      leaving: false,
      lines: [...(step.more ?? [])],
      length: Infinity,
      sec: 0,
      share: last && last.move === move ? last.share : 0,
      fadeIn: !last || last.orbit !== null,
      fadeOut: false,
      closing: false,
    };
    this.screen.lockSkip();
  }

  /** One frame of the pilot's ship standing in its bay, rising in it, or gone from it. */
  private updateTakeoff(dt: number, session: GameSession, player: ShipSnapshot | undefined): void {
    const { shot } = this;
    if (!shot?.takeoff || !player) return;
    if (!this.takeoff) {
      const { scene, particles, view } = this.deps;
      const { staticWorld } = session.sim.world;
      this.takeoff = new Takeoff(scene, view, this.gear, particles, (at, reach) => staticWorld.heightBelow(at, reach)?.y ?? null);
    }
    if (shot.away && this.countdown <= 0) this.takeoff.leave();
    const { rise, gear } = shot.takeoff;
    const at = ([from, to]: [number, number]): number => from + (to - from) * shot.share;
    this.takeoff.update(dt, player, { rise: at(rise), gear: at(gear) });
  }

  /**
   * One frame of the pilot's ship on its way in. The sim has it waiting where
   * this ends; once the sim lets go of it, the last stretch is flown while the
   * real one picks up speed, so that the ship on screen never stops.
   */
  private updateFlyIn(dt: number, player: ShipSnapshot | undefined): void {
    const { shot, deps } = this;
    if (!player || (!shot?.flyIn && !this.inbound)) return;
    const last = this.inbound;
    let { behind, above, speed } = last ?? { behind: 0, above: 0, speed: 0 };
    let coast = last?.coast ?? null;
    if (shot?.flyIn && !(shot.away && this.countdown <= 0)) {
      const at = ([from, to]: [number, number]): number => from + (to - from) * shot.share;
      const next = at(shot.flyIn.behind);
      if (last && shot.sec > dt && dt > 0) speed = (behind - next) / dt;
      behind = next;
      above = at(shot.flyIn.above);
    } else {
      coast ??= { behind, above, sec: 0 };
      coast.sec += dt;
      // It loses speed evenly, down to nothing as it arrives: twice as long as at full speed.
      const left = Math.max(0, 1 - (coast.sec * Math.max(8, speed)) / (2 * Math.max(0.01, coast.behind))) ** 2;
      behind = coast.behind * left;
      above = coast.above * left;
      if (behind < FLY_IN.there) {
        this.dropFlyIn();
        return;
      }
    }
    const sway = coast ? behind / coast.behind : 1;
    // Down along its path, and never quite still on it.
    const slope = shot?.flyIn ? Math.atan2(shot.flyIn.above[0] - shot.flyIn.above[1], Math.max(1, shot.flyIn.behind[0] - shot.flyIn.behind[1])) : 0;
    const tilt = Quaternion.RotationYawPitchRoll(
      0,
      sway * (slope + FLY_IN.pitch * Math.sin(this.time * 0.9)),
      sway * FLY_IN.roll * Math.sin(this.time * 0.62),
    );
    const lift = above + sway * FLY_IN.y * Math.sin(this.time * 1.3);
    const { view } = deps;
    const node = view.drawn(player.id)?.node;
    if (node && !view.staged) {
      // Kept by the view for the next frames, and put on now: this one has already been posed.
      node.position.addInPlaceFromFloats(-Math.cos(player.heading) * behind, lift, -Math.sin(player.heading) * behind);
      node.rotationQuaternion?.multiplyInPlace(tilt);
    }
    view.staged = { id: player.id, throttle: Math.max(player.throttle, FLY_IN.throttle * sway), lift, behind, tilt };
    this.inbound = { behind, above, speed, coast };
  }

  private dropFlyIn(): void {
    if (!this.inbound) return;
    this.inbound = null;
    this.deps.view.staged = null;
  }

  /** A point beside the pilot's ship, in the ship's own axes, in the world. Level, however the ship rolls. */
  private beside(point: Vector3): void {
    const { heading, id } = this.pilot!;
    const { x, y, z } = point;
    const at = this.deps.view.drawn(id)?.node.position ?? this.lastSeen;
    point.set(at.x + Math.cos(heading) * z + Math.sin(heading) * x, at.y + y, at.z + Math.sin(heading) * z - Math.cos(heading) * x);
  }

  private dropTakeoff(): void {
    this.takeoff?.dispose();
    this.takeoff = null;
  }

  /** The opening has the screen and the music, or gives both back. */
  private setOpening(playing: boolean): void {
    if (playing === this.opening) return;
    this.opening = playing;
    if (!playing) this.deps.globe?.hide();
    this.deps.onOpening?.(playing);
  }

  /** Something came through. */
  private breach(): void {
    this.rift?.surge();
    this.deps.audio.play(SOUND.pass);
  }

  consumeEvents(events: readonly SimEvent[], defendId: number | null): void {
    for (const ev of events) {
      if (ev.type === "damage") this.stakes.find(({ entity }) => entity === ev.targetId)?.view.hit();
      if (defendId === null) continue;
      if (ev.type === "damage" && ev.targetId === defendId) {
        if (ev.pos) this.field?.hit(ev.pos);
        this.screen.alarm();
      } else if (ev.type === "entityDestroyed" && ev.entityId === defendId) {
        this.integrity = 0;
        this.sinceTear = 0;
      } else if (ev.type === "entityDestroyed" && ev.entityId === this.bossId) {
        this.sinceBoss = 0;
      }
    }
  }

  /** One frame, after the chase rig and the launch sequence have had their say about the camera. */
  update(dtMs: number, session: GameSession, targets: MissionTargets | null): void {
    const { defendId = null, bossId = null } = targets ?? {};
    const dt = dtMs / 1000;
    this.time += dt;
    this.sinceTear += dt;
    this.sinceBoss += dt;
    this.bossId = bossId;
    // Nobody is flying it any more: it would drift through the closing shots, or be shot down in them.
    if (this.shot?.closing || this.aftermathSec >= 0) session.retirePlayer();
    const snapshot = session.curSnapshot;
    const defended = defendId === null ? undefined : findShip(snapshot, defendId);
    if (defended) this.integrity = defended.hull / defended.hullMax;
    let hostiles = 0;
    for (const ship of snapshot.ships) if (ship.team !== session.playerTeam && !ship.structure) hostiles++;
    this.screen.updateGauge(this.integrity, hostiles, dtMs);

    const player = findShip(snapshot, session.playerId);
    this.pilot = player;
    if (player) this.lastSeen.set(player.pos.x, player.pos.y, player.pos.z);
    if (this.shot?.takeoff && this.awaySec === 0) this.pad.copyFrom(this.lastSeen);
    this.countdown = snapshot.phase === "countdown" ? snapshot.countdownRemaining : 0;
    this.updateArrivals(dt, player);
    this.updateShot(dt);
    this.updateTakeoff(dt, session, player);
    this.updateFlyIn(dt, player);
    if (this.shot?.away && this.countdown <= 0) this.updateAway(dt, session.playerId);
    else this.updateCamera(dt);
    const eye = this.filming ? this.eye : this.deps.camera.camera.globalPosition;
    this.field?.update(dt, eye, this.integrity);
    this.updateStakes(dt, session, targets, eye);
    if (this.signal) {
      this.signalSec += dt;
      const pulse = 0.55 + 0.45 * Math.sin(this.signalSec * 2.1 - 1.6);
      this.signal.update(this.time, eye, { health: 1, struck: 0, broken: 0, strength: smooth(this.signalSec / SIGNAL.riseSec) * pulse });
    }
    const { goal } = this;
    const sent = goal && goal !== "defend" ? this.stakes.find(({ id }) => id === goal.anchor) : undefined;
    const boss = bossId === null || sent ? undefined : findShip(snapshot, bossId);
    if (boss) this.bossHull = Math.max(this.bossHull, boss.hull);
    if (this.filming) this.screen.updateBoss("", null);
    else if (sent && !sent.view.fallen) this.screen.updateBoss(sent.name, sent.health);
    else this.screen.updateBoss(session.displayNameFor(bossId ?? -1) ?? "", boss ? boss.hull / this.bossHull : null);
    this.updateGoal(sent && !sent.view.fallen ? sent.view.core : goal === "defend" ? this.fieldNode.position : null);
    if (this.rift) this.updateRift(dtMs, eye);

    // The lamps stutter as the rift tears, and go when the reactor does.
    const stutter = Math.max(0, 1 - this.sinceTear / 2.6);
    const flicker = stutter * (0.5 + 0.5 * Math.sin(this.time * 47) * Math.sin(this.time * 31));
    if (this.integrity <= 0) this.blackout = Math.min(BLACKOUT, this.blackout + dt * 0.4);
    this.screen.setVeil(1 - (1 - this.fade) * (1 - this.depth) * (1 - 0.4 * flicker) * (1 - this.blackout));
  }

  /** The anchors stand, flash as they are hit, and come down once their targets are gone. */
  private updateStakes(dt: number, session: GameSession, targets: MissionTargets | null, eye: Vector3): void {
    for (const stake of this.stakes) {
      if (targets && !stake.view.fallen) {
        if (stake.entity === null) for (const [entity, id] of targets.anchors) if (id === stake.id) stake.entity = entity;
        const target = stake.entity === null ? undefined : findShip(session.curSnapshot, stake.entity);
        if (target) stake.health = target.hull / target.hullMax;
        if (stake.entity !== null && !targets.anchors.has(stake.entity)) {
          stake.view.fall();
          this.sinceTear = 0;
          this.rift?.surge();
          this.deps.audio.play(SOUND.anchor);
        }
      }
      stake.view.update(dt, eye, stake.health, stake.entity !== null);
    }
  }

  /** Mark where the pilot is sent, wherever it is from here. */
  private updateGoal(at: Vector3 | null): void {
    const seen = at !== null && !this.filming && this.deps.project(at.x, at.y, at.z, this.marked);
    this.screen.updateGoal(seen ? this.marked : null, at ? Vector3.Distance(at, this.lastSeen) * this.metersPerUnit : 0);
  }

  private updateRift(dtMs: number, eye: Vector3): void {
    const { audio } = this.deps;
    const rift = this.rift!;
    rift.update(dtMs, eye);

    // The sun goes out by degrees; the base's own lamps stay lit.
    for (const { light, intensity } of this.lights) light.intensity = intensity * (1 - this.config.rift!.gloom * rift.pose.gloom);

    this.depth = 0;
    if (rift.pose.size > 0.05) {
      const near = Math.max(0, 1 - Vector3.Distance(eye, rift.root.position) / 260);
      audio.playLoop(DRONE_KEY, SOUND.drone, 0.12 + 0.75 * near * near);
      // Inside it there is nothing to see.
      if (!this.filming) {
        const depth = 1 - Vector3.Distance(eye, rift.root.position) / (rift.pose.size * this.config.rift!.radius);
        this.depth = smooth(depth * 6);
      }
    } else {
      audio.stopLoop(DRONE_KEY);
    }
  }

  /** The shot's own clock, and what is said by it. */
  private updateShot(dt: number): void {
    const { shot } = this;
    if (!shot) return;
    shot.sec += dt;
    while (shot.lines[0] && shot.sec >= shot.lines[0].atSec) this.screen.say(shot.lines.shift()!.text);
    if (!shot.away) shot.share = Math.min(1, shot.sec / shot.length);
    else if (this.countdown > dt) shot.share += ((1 - shot.share) * dt) / this.countdown;
    else shot.share = 1;
  }

  /** The engines are lit: watch the ship go, then fall in behind it. */
  private updateAway(dt: number, playerId: number): void {
    const { camera, audio, view } = this.deps;
    const move = this.shot!.move;
    if (this.shot!.flyIn) {
      // Already flying: ease from beside the ship to behind it, at the speed it has.
      if (this.awaySec === 0) {
        const { heading } = this.pilot ?? { heading: 0 };
        const speed = 0.6 * (this.inbound?.speed ?? 0);
        camera.glideBack(AWAY.chaseSec, { x: Math.cos(heading) * speed, y: 0, z: Math.sin(heading) * speed });
      }
      this.awaySec += dt;
      this.fade = Math.max(0, this.fade - dt / RETURN_SEC);
      this.eye.copyFrom(camera.camera.globalPosition);
      return;
    }
    if (this.awaySec === 0) audio.play(HANGAR_LAUNCH_SOUNDS.thrust);
    const waiting = this.awaySec < AWAY.watchSec;
    this.awaySec += dt;
    this.fade = Math.max(0, this.fade - dt / RETURN_SEC);
    if (!waiting) {
      this.eye.copyFrom(camera.camera.globalPosition);
      return;
    }
    if (this.awaySec >= AWAY.watchSec) {
      camera.glideBack(AWAY.chaseSec);
      return;
    }
    // Over the shot's own framing, so that nothing jumps as the ship starts to move.
    const ship = view.drawn(playerId)?.node.position ?? this.lastSeen;
    if (move) {
      this.eye.copyFrom(vec(move.to ?? move.from));
      this.target.copyFrom(vec(move.lookTo ?? move.lookAt));
      this.target.z += ship.z - this.pad.z;
      this.target.x += ship.x - this.pad.x;
    } else {
      this.target.copyFrom(ship);
    }
    const kick = AWAY.kick * 0.1 * (1 - this.awaySec / AWAY.watchSec);
    this.target.x += kick * Math.sin(this.time * 61);
    this.target.y += kick * Math.sin(this.time * 47);
    const fov = move?.fovTo ?? move?.fov;
    camera.setCinematicShot(this.eye, this.target, fov === undefined ? undefined : this.lens(fov, true));
  }

  /** Degrees to radians. On an upright phone, `whole` widens the lens to keep a ship in the picture from nose to tail. */
  private lens(degrees: number, whole: boolean): number {
    const half = Math.tan((degrees * Math.PI) / 360);
    const engine = this.deps.scene.getEngine();
    const aspect = engine.getRenderWidth() / Math.max(1, engine.getRenderHeight());
    return 2 * Math.atan(half * (whole ? Math.min(2.1, Math.max(1, 0.95 / aspect)) : 1));
  }

  private updateCamera(dt: number): void {
    const { camera } = this.deps;
    const { shot } = this;
    let fov: number | undefined;
    if (shot) {
      const orbiting = shot.orbit !== null;
      const inSec = orbiting ? ORBIT_FADE_IN_SEC : FADE_IN_SEC;
      const outSec = orbiting ? ORBIT_FADE_OUT_SEC : FADE_OUT_SEC;
      const fadeIn = shot.fadeIn ? 1 - smooth(shot.sec / inSec) : 0;
      const fadeOut = shot.fadeOut ? smooth((shot.sec - shot.length + outSec) / outSec) : 0;
      this.fade = Math.max(fadeIn, fadeOut);
      if (shot.orbit) {
        this.deps.globe?.show(shot.orbit, shot.sec, shot.length, this.time);
        return;
      }
      if (!shot.move) return;
      const eased = smooth(shot.share);
      const { from, to = from, lookAt, lookTo = lookAt, fov: lens, fovTo = lens } = shot.move;
      Vector3.LerpToRef(vec(from), vec(to), eased, this.eye);
      Vector3.LerpToRef(vec(lookAt), vec(lookTo), eased, this.target);
      if (shot.move.ride) {
        for (const point of [this.eye, this.target]) {
          if (this.arrivals[0]) this.arrivals[0].aboard(point);
          else if (this.pilot) this.beside(point);
        }
      }
      if (lens !== undefined) fov = this.lens(lens + (fovTo! - lens) * eased, shot.takeoff !== null || shot.flyIn !== null);
    } else if (this.aftermathSec >= 0 && this.downed) {
      this.aftermathSec += dt;
      this.target.copyFrom(this.lastSeen);
      this.eye.y += dt * WRECK_RISE;
      this.fade = 0;
    } else if (this.aftermathSec >= 0 && this.config.defend) {
      this.aftermathSec += dt;
      const turn = this.aftermathSec * AFTERMATH.radPerSec - 2.2;
      this.target.copyFrom(this.fieldNode.position);
      this.eye.copyFrom(this.target);
      this.eye.x += Math.cos(turn) * AFTERMATH.distance;
      this.eye.y += AFTERMATH.height;
      this.eye.z += Math.sin(turn) * AFTERMATH.distance;
      this.fade = 0;
    } else {
      this.fade = Math.max(0, this.fade - dt / RETURN_SEC);
      return;
    }
    // Someone is holding this camera, and the ground is moving. A long lens shows it more.
    const shake = (0.05 + 0.5 * Math.max(0, 1 - this.sinceTear / 3.5) ** 2) * (fov === undefined ? 1 : 0.35);
    this.target.x += shake * Math.sin(this.time * (shake > 0.1 ? 41 : 0.9));
    this.target.y += shake * Math.sin(this.time * (shake > 0.1 ? 53 : 1.3) + 1);
    camera.setCinematicShot(this.eye, this.target, fov);
  }

  // --- ships coming through ---------------------------------------------------

  /**
   * Drawn, not simulated: during a shot the sim is held and the pilot is still in
   * the bay. The real attackers are waiting where these are headed.
   */
  private stageArrivals({ ship: shipId, count, to, sec = ARRIVAL_SEC, headStart }: MissionArrivals, move: MissionShot, length: number): void {
    const { scene, configs, particles } = this.deps;
    const ship = configs.get<ShipConfig>("ship", shipId);
    if (!ship || !this.config.rift) {
      log.warn(`no ship ${shipId} to bring through the rift`);
      return;
    }
    const centre = vec(this.config.rift.position);
    const goal = to ? vec(to) : Vector3.Lerp(centre, vec(move.to ?? move.from), 1.5);
    const out = goal.subtract(centre);
    out.y = 0;
    out.normalize();
    const side = new Vector3(-out.z, 0, out.x);
    for (let i = 0; i < count; i++) {
      const hull = this.assets.getShipMaster(ship.render);
      takeHaze(hull);
      const node = hull.createInstance(`mission.arrival.${i}`);
      node.rotationQuaternion = Quaternion.Identity();
      node.isPickable = false;
      node.setEnabled(false);
      const spread = i - (count - 1) / 2;
      const { radius } = this.config.rift;
      const start = centre.add(side.scale(spread * radius * 0.4)).add(out.scale(radius * 0.4));
      // Past the camera, unless told where to go: close enough to see what they are.
      const bend = Vector3.Lerp(centre, goal, 0.4).add(side.scale(spread * radius * 0.5));
      const end = goal.add(side.scale(to ? spread * radius : spread * 16 || 8));
      this.arrivals.push({
        node,
        // Weapons run out, as close to the lens as the pilot's own.
        rig: new ShipSocketRig(scene, configs, this.assets, ship, node, ship.defaultFitting, particles, this.juice, { hull }),
        path: [start, bend, end],
        sec,
        wait: (headStart === undefined ? length * ARRIVAL_START : -headStart) + i * ARRIVAL_GAP_SEC,
        out: false,
        smokes: !move.ride,
        aboard: (point) => void point.applyRotationQuaternionInPlace(node.rotationQuaternion!).addInPlace(node.position),
      });
    }
  }

  private updateArrivals(dt: number, like: ShipSnapshot | undefined): void {
    for (const arrival of this.arrivals) {
      arrival.wait -= dt;
      const t = -arrival.wait / arrival.sec;
      const flying = t > 0 && t < 1;
      arrival.node.setEnabled(flying);
      if (!flying || !like) continue;
      if (!arrival.out) {
        arrival.out = true;
        this.breach();
      }
      // Slow out of the surface, as if it did not want to let go, then gone.
      const s = 0.45 * t + 0.55 * t ** 4;
      const [a, b, c] = arrival.path;
      const at = curve(a, b, c, s);
      const heading = curve(a, b, c, Math.min(1, s + 0.01)).subtract(at).normalize();
      arrival.node.position.copyFrom(at);
      const bank = new Vector3(0, 1, 0).add(Vector3.Cross(heading, Vector3.Up()).scale(0.5 * Math.sin(t * 3))).normalize();
      Quaternion.FromLookDirectionRHToRef(heading, bank, arrival.node.rotationQuaternion!);
      const pose: ShipSnapshot = {
        ...like,
        id: -1,
        pos: at,
        throttle: 1,
        velocity: heading.scale(30),
        modules: [],
      };
      if (arrival.smokes) arrival.rig.updateEmitters(pose, pose, performance.now());
      arrival.rig.updatePlumes(pose, pose, dt * 1000);
      arrival.rig.updateModules(pose.modules, null, dt * 1000);
    }
  }

  private clearArrivals(): void {
    for (const { rig, node } of this.arrivals) {
      rig.dispose();
      node.dispose();
    }
    this.arrivals = [];
  }

  // --- the end ----------------------------------------------------------------

  /**
   * The run is over: hold the last picture and show how it went. A pilot who was
   * shot down gets their own wreck instead, seen from where the camera was then.
   */
  conclude(outcome: TutorialOutcome, score: { kills: number; seconds: number }, shotDownFrom: Vec3 | null = null): void {
    const failed = outcome === "failed";
    const downed = shotDownFrom !== null;
    this.downed = downed;
    if (shotDownFrom) this.eye.copyFrom(vec(shotDownFrom));
    this.screen.endShot();
    if (failed) this.shot = null;
    else if (this.shot) this.shot.fadeOut = false;
    if (!this.shot) this.aftermathSec = 0;
    this.screen.showResult(
      outcome,
      downed ? "Shot down" : failed ? (this.config.defend?.lostTitle ?? "Mission failed") : this.config.name ?? "Mission complete",
      (downed ? this.config.pilot.lostText : failed ? this.config.defend?.lostText : this.config.completeToast) ?? "",
      { ...score, integrity: this.integrity },
    );
  }

  dispose(): void {
    const { audio, camera } = this.deps;
    this.setOpening(false);
    this.deps.globe?.dispose();
    this.clearArrivals();
    this.dropTakeoff();
    this.dropFlyIn();
    for (const { view } of this.stakes) view.dispose();
    this.signal?.dispose();
    this.rift?.dispose();
    this.field?.dispose();
    this.fieldNode.dispose();
    this.raiderLight.dispose();
    this.screen.dispose();
    audio.stopLoop(DRONE_KEY);
    for (const { light, intensity } of this.lights) light.intensity = intensity;
    camera.setCinematicShot(null);
  }
}

function curve(a: Vector3, b: Vector3, c: Vector3, t: number): Vector3 {
  const u = 1 - t;
  return a.scale(u * u).addInPlace(b.scale(2 * u * t)).addInPlace(c.scale(t * t));
}
