import type {
  ActionConfig,
  ConfigService,
  EntityId,
  ModuleConfig,
  ShipSnapshot,
  SimEvent,
  ThemeConfig,
} from "@space-arena/shared";
import type { AudioManager, SoundSpace } from "./AudioManager.js";
import {
  actionIdsForEvent,
  audioSettingsOf,
  cueSoundFor,
  distanceGain,
  ENGINE_SOUNDS,
  soundRequestFromAction,
  soundSourceEntity,
  spatialize,
  type AudioSettings,
} from "./soundIds.js";

const THEME_ID = "theme.default";

const ENGINE_HUM_KEY = "engine:hum";
const ENGINE_THRUST_KEY = "engine:thrust";
/** Time constants for the drive following the stick, and for boost kicking in. */
const ENGINE_SPOOL_MS = 450;
const ENGINE_BOOST_MS = 160;

interface FrameRequest {
  volume: number;
  space: SoundSpace | undefined;
}

/** Any world-space point — a snapshot `pos` or a Babylon `Vector3` both fit. */
export interface AudioPoint {
  x: number;
  y: number;
  z: number;
}

/**
 * How the feedback layer places sounds in the world. Both hooks are optional:
 * without them every sound plays at its authored volume, which is exactly what
 * the unit tests (and any non-match use) want.
 */
export interface AudioFeedbackOptions {
  /** The local player's ears — own ship position, or the camera when it is gone. */
  listenerPosition?: () => AudioPoint | null | undefined;
  /** The camera's unit right axis, for panning; without it sounds stay centred. */
  listenerRight?: () => AudioPoint | null | undefined;
  /** A sim entity's current world position, or null/undefined when unplaceable. */
  entityPosition?: (id: EntityId) => AudioPoint | null | undefined;
}

/**
 * ROADMAP §10 5.7 — the sim-event → sound consumer, same shape as
 * {@link import("../game/hud/Haptics.js").Haptics}: drained events in, config-resolved
 * sound ids out. It holds no sound knowledge of its own.
 *
 * Two data paths, in this order:
 *  1. **Module action hooks** — `module.onFire/onActivate/onDeactivate`
 *     name `action` configs; every `kind: "play_sound"` action contributes its
 *     `params.sound` id and `params.volume`. Works offline (the sim stamps the
 *     action ids onto the event) and online (re-derived from `moduleId`).
 *  2. **Theme cues** — `theme.audio.cues`, the handful of local-player feedback
 *     sounds no module or effect owns (own damage taken, shield absorb, kill).
 *
 * Explosions are deliberately absent: the view layer already picks an explosion
 * effect per ship class and plays that effect config's own `sound`.
 *
 * Each distinct sound id fires at most once per drained frame, so four lasers
 * cycling on the same tick is one zap, and a cue that happens to name the same
 * id as a module action does not double up. Because that one voice may stand in
 * for several ships, ids are collected with their LOUDEST volume of the frame
 * and flushed at the end — the nearest of four lasers is the one you hear.
 *
 * Distance (requirement §1): a sound made by another ship is attenuated by how
 * far its ship is from the local player (see {@link distanceGain}) and dropped
 * entirely past the silence radius. The local player's own module sounds and
 * every theme cue — which are all about the local player by construction —
 * always play at their authored volume, dry and centred. Everyone else's are
 * also muffled and panned by where their ship is (see {@link spatialize}).
 */
export class AudioFeedback {
  private settings: AudioSettings;
  /** This frame's sound id → loudest request for it (closest source). */
  private readonly frameVolumes = new Map<string, FrameRequest>();
  /** Smoothed engine state; a throttle key is instant, a drive is not. */
  private engineThrottle = 0;
  private engineBoost = 0;
  private engineBoostCued = false;
  private engineRunning = false;
  /** Loop keys started by {@link syncChannels} and not yet stopped. */
  private readonly channelLoops = new Set<string>();
  /** Scratch set for the current frame's channels; reused to avoid per-frame allocation. */
  private readonly liveChannelLoops = new Set<string>();
  /** Set by {@link dispose}; every further event is dropped. */
  private disposed = false;

  constructor(
    private readonly configs: ConfigService,
    private readonly playerId: EntityId,
    private readonly audio: AudioManager,
    private readonly options: AudioFeedbackOptions = {},
  ) {
    this.settings = audioSettingsOf(this.configs.get<ThemeConfig>("theme", THEME_ID));
  }

  /** Re-read the theme's audio block (config hot-reload) and push it at the manager. */
  refresh(): void {
    this.settings = audioSettingsOf(this.configs.get<ThemeConfig>("theme", THEME_ID));
    this.audio.applySettings(this.settings);
  }

  /** The theme-resolved audio settings currently in force. */
  get audioSettings(): AudioSettings {
    return this.settings;
  }

  /**
   * Match teardown (main.ts `MatchRuntime.dispose`). This layer holds no
   * subscriptions today — it is driven by `consumeEvents` from the render loop —
   * but the AudioManager it feeds outlives every match, so it neutralizes
   * itself: a late `consumeEvents` after teardown must not synthesize a voice
   * on the menu. Idempotent, and the hook is here so a future listener/timer
   * added to this class is torn down with the runtime rather than leaking.
   */
  dispose(): void {
    this.disposed = true;
    this.frameVolumes.clear();
    this.stopAllChannels();
    this.stopEngine();
  }

  consumeEvents(events: readonly SimEvent[]): void {
    // Torn down, muted, or not yet unlocked: skip the whole resolution pass,
    // not just playback.
    if (this.disposed || this.audio.effectiveVolume <= 0) return;
    this.frameVolumes.clear();
    // One listener lookup per frame, not per event: every source is measured
    // against the same ears. Null (no provider, or no ship and no camera yet)
    // means "unplaceable" and disables attenuation rather than muting the world.
    const listener = this.options.listenerPosition?.() ?? null;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      const actionIds = actionIdsForEvent(ev, (id) => this.configs.get<ModuleConfig>("module", id));
      if (actionIds.length > 0) {
        // Out of earshot: skip the action/config resolution too, not just the voice.
        const gain = this.gainFor(ev, listener);
        if (gain > 0) {
          for (let a = 0; a < actionIds.length; a++) {
            const request = soundRequestFromAction(this.configs.get<ActionConfig>("action", actionIds[a]!));
            if (request) this.requestSound(request.id, request.volume * gain, this.spaceFor(soundSourceEntity(ev), listener));
          }
        }
      }
      // Cues are local-player feedback by definition — never attenuated.
      const cue = cueSoundFor(ev, this.playerId, this.settings.cues);
      if (cue) this.requestSound(cue, 1);
    }
    for (const [id, { volume, space }] of this.frameVolumes) {
      if (space) this.audio.play(id, volume, space);
      else this.audio.play(id, volume);
    }
  }

  /**
   * Per-frame: keep one looping voice alive per weapon that is CHANNELLING, and
   * stop the ones that no longer are. Called with this frame's snapshot right
   * after {@link consumeEvents} (main.ts render loop).
   *
   * Why the snapshot and not the event stream: a `fire.mode: "continuous"`
   * weapon emits ONE `projectileFired` when the channel opens and nothing
   * afterwards (`CombatSystem.channelStep`), and emits nothing at all when it
   * closes — so events can say when a beam started but never when it stopped.
   * What the sim does replicate is `ModuleSnapshot.channeling`, set for exactly
   * the ticks the beam is burning and cleared instantly on release, lock loss,
   * target death or retract. It is already what the view layer draws the beam
   * from ({@link import("../game/EntityView.js").EntityView} `syncChannelBeams`), so
   * driving the sound from the same flag means the beam you SEE and the beam
   * you HEAR can never disagree — including on a remote ship, whose channel
   * arrives over the wire as that same flag.
   *
   * The loop key is per firing source — ship + hardpoint + sound — so two ships
   * beaming, or one ship beaming from two hardpoints, are two loops, while the
   * same weapon re-acquiring a new target is one continuous loop and never a
   * restart. A source whose distance has faded it to silence is stopped rather
   * than left running inaudibly.
   */
  syncChannels(ships: readonly ShipSnapshot[]): void {
    if (this.disposed) return;
    if (this.audio.effectiveVolume <= 0) {
      this.stopAllChannels();
      return;
    }
    this.liveChannelLoops.clear();
    const listener = this.options.listenerPosition?.() ?? null;
    for (let s = 0; s < ships.length; s++) {
      const ship = ships[s]!;
      for (let i = 0; i < ship.modules.length; i++) {
        const m = ship.modules[i]!;
        if (!m.channeling) continue;
        const module = this.configs.get<ModuleConfig>("module", m.moduleId);
        const actionIds = module?.onFire;
        if (!actionIds || actionIds.length === 0) continue;
        const gain = this.gainForEntity(ship.id, listener);
        if (gain <= 0) continue;
        const space = this.spaceFor(ship.id, listener);
        for (let a = 0; a < actionIds.length; a++) {
          const request = soundRequestFromAction(this.configs.get<ActionConfig>("action", actionIds[a]!));
          if (!request) continue;
          const key = `${ship.id}:${m.hardpointIndex}:${request.id}`;
          // False = this id is not a looping sample (or its file has not
          // decoded yet); the fire event's one-shot covers that case, so the
          // key is not tracked and there is nothing to stop later.
          if (this.audio.playLoop(key, request.id, request.volume * gain, space)) this.liveChannelLoops.add(key);
        }
      }
    }
    for (const key of this.channelLoops) {
      if (!this.liveChannelLoops.has(key)) this.audio.stopLoop(key);
    }
    this.channelLoops.clear();
    for (const key of this.liveChannelLoops) this.channelLoops.add(key);
  }

  /**
   * Per-frame: the local ship's own engine — a drone that is always there and a
   * roar that comes up with throttle and boost. Pass null while there is no ship
   * to hear (dead, paused), which stops both.
   *
   * Only the local hull has one. Every other ship's would be a permanent layer
   * of low noise under the fight that says nothing about where anyone is.
   */
  syncEngine(ship: Pick<ShipSnapshot, "throttle" | "modules"> | null, dtMs: number): void {
    if (this.disposed || !ship || this.audio.effectiveVolume <= 0) {
      this.stopEngine();
      return;
    }
    this.engineRunning = true;
    const throttle = Math.max(0, Math.min(1, ship.throttle));
    this.engineThrottle += (throttle - this.engineThrottle) * (1 - Math.exp(-dtMs / ENGINE_SPOOL_MS));
    this.engineBoost += ((this.isBoosting(ship) ? 1 : 0) - this.engineBoost) * (1 - Math.exp(-dtMs / ENGINE_BOOST_MS));
    // A nearly empty tank stutters boost on and off, so the ignition cue arms
    // again only once the smoothed value has really fallen.
    if (!this.engineBoostCued && this.engineBoost > 0.4) {
      this.engineBoostCued = true;
      this.audio.play(ENGINE_SOUNDS.boost, 0.6);
    } else if (this.engineBoostCued && this.engineBoost < 0.1) {
      this.engineBoostCued = false;
    }
    const drive = this.engineThrottle;
    const boost = this.engineBoost;
    this.audio.playLoop(ENGINE_HUM_KEY, ENGINE_SOUNDS.hum, 0.2 + 0.12 * drive, undefined, 0.86 + 0.24 * drive + 0.1 * boost);
    this.audio.playLoop(
      ENGINE_THRUST_KEY,
      ENGINE_SOUNDS.thrust,
      // Never quite 0: the manager reads that as "stop", and would restart it.
      0.001 + 0.2 * drive * drive + 0.22 * boost,
      undefined,
      0.8 + 0.25 * drive + 0.25 * boost,
    );
  }

  /** The sim's own test for boost: a boost module that is active and has charge. */
  private isBoosting(ship: Pick<ShipSnapshot, "throttle" | "modules">): boolean {
    if (ship.throttle <= 0) return false;
    return ship.modules.some(
      (m) =>
        m.state === "active" &&
        m.energy > 0 &&
        this.configs.get<ModuleConfig>("module", m.moduleId)?.boost !== undefined,
    );
  }

  /** Cut the engine and let it spool up from cold next time (respawn). */
  private stopEngine(): void {
    if (!this.engineRunning) return;
    this.engineRunning = false;
    this.audio.stopLoop(ENGINE_HUM_KEY);
    this.audio.stopLoop(ENGINE_THRUST_KEY);
    this.engineThrottle = 0;
    this.engineBoost = 0;
    this.engineBoostCued = false;
  }

  /**
   * End every channel loop this layer owns. Called on teardown and by the
   * render loop while the sim is PAUSED: the frozen snapshot still says the
   * beam is channelling (the beam mesh stays drawn behind the settings
   * overlay), and unlike a one-shot tail a loop would drone there forever.
   */
  stopChannels(): void {
    this.stopAllChannels();
  }

  /** End every channel loop this layer owns (teardown, mute, match end). */
  private stopAllChannels(): void {
    for (const key of this.channelLoops) this.audio.stopLoop(key);
    this.channelLoops.clear();
  }

  /**
   * Distance gain for one event's sounds. Always 1 for the local player's own
   * ship, for match-wide events that name no ship, and whenever either end of
   * the measurement is unplaceable this frame.
   */
  private gainFor(event: SimEvent, listener: AudioPoint | null): number {
    return this.gainForEntity(soundSourceEntity(event), listener);
  }

  /** The same measurement for a source named directly (a channelling ship). */
  private gainForEntity(sourceId: EntityId | null, listener: AudioPoint | null): number {
    if (sourceId === null || sourceId === this.playerId || !listener) return 1;
    const source = this.options.entityPosition?.(sourceId);
    if (!source) return 1;
    return distanceGain(
      Math.hypot(source.x - listener.x, source.y - listener.y, source.z - listener.z),
    );
  }

  /** Muffle/pan for a source, or undefined for the local ship and the unplaceable. */
  private spaceFor(sourceId: EntityId | null, listener: AudioPoint | null): SoundSpace | undefined {
    if (sourceId === null || sourceId === this.playerId || !listener) return undefined;
    const source = this.options.entityPosition?.(sourceId);
    return source ? spatialize(source, listener, this.options.listenerRight?.()) : undefined;
  }

  /** Keep the loudest (nearest) request per id; the flush plays one voice each. */
  private requestSound(id: string, volume: number, space?: SoundSpace): void {
    if (volume <= 0) return;
    const previous = this.frameVolumes.get(id);
    // Inside the full-volume radius every volume ties, so the clearer one wins:
    // the pilot's own shot must not be muffled by a distant one on the same tick.
    const nearer =
      previous === undefined ||
      volume > previous.volume ||
      (volume === previous.volume && (space?.muffle ?? 0) < (previous.space?.muffle ?? 0));
    if (nearer) this.frameVolumes.set(id, { volume, space });
  }
}
