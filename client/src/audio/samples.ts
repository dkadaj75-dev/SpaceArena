import { createLogger } from "@space-arena/shared";

/**
 * ROADMAP §10 5.7 — the authored-sample layer: **sound id → recorded file**.
 *
 * This sits beside {@link import("./synths.js").SOUND_SYNTHS} and shares its
 * vocabulary: an id listed here is the SAME id content already references, so
 * giving a weapon a real recording is one entry in {@link SOUND_SAMPLES} and no
 * call-site change at all. The synth for that id stays registered and becomes
 * its fallback — a sample that has not finished decoding (or that failed to
 * load) must never make the game go quiet mid-fight.
 *
 * Files are fetched exactly the way music is (see `MusicController`): a plain
 * content-relative path decoded once into an AudioBuffer and cached forever.
 * `AudioManager.preload` pulls the set (about 1.5 MB) when a match is created, and
 * anything still missing loads on first use. Only the countdowns
 * ({@link COUNTDOWN_SOUND_IDS}) are fetched before that, with the first tap.
 */

const log = createLogger("Audio");

export interface SampleSpec {
  /** Content-relative path, served from the repo `content/` tree like music. */
  src: string;
  /**
   * True for the recording of a CHANNEL rather than of a shot: it is started as
   * a looping source when the weapon starts firing and stopped when it stops,
   * so its length is the file's, not the weapon's. Such an id is never played
   * as a one-shot once its file is decoded — see
   * {@link import("./AudioManager.js").AudioManager.playLoop}.
   */
  loop?: boolean;
  /** Nothing plays in its place while the file is missing: a beep that is not this one is worse than none. */
  noStandIn?: boolean;
  /**
   * Number of recorded takes: `src` then names `<file>_1` … `<file>_N` through a
   * `*`, and each shot plays one at random, never the same twice running.
   */
  takes?: number;
  /** Random playback-rate spread per shot, ± this fraction. */
  jitter?: number;
}

/** Pitch variation for anything fired repeatedly, so a burst never sounds like one file on repeat. */
const COMBAT_JITTER = 0.05;

function shot(id: string, takes = 1): SampleSpec {
  return takes > 1
    ? { src: `content/sounds/sfx/${id}_*.mp3`, jitter: COMBAT_JITTER, takes }
    : { src: `content/sounds/sfx/${id}.mp3`, jitter: COMBAT_JITTER };
}

/** Every file behind a sample, one per take. */
export function sampleFiles(spec: SampleSpec): string[] {
  return Array.from({ length: spec.takes ?? 1 }, (_, i) => spec.src.replace("*", String(i + 1)));
}

/** Console sounds carry meaning in their pitch, so they are never varied. */
function console_(id: string): SampleSpec {
  return { src: `content/sounds/sfx/${id}.mp3` };
}

/**
 * id → authored sample, rendered by `tools/sounds/build_sounds.py`. Every id
 * here must also exist in `SOUND_SYNTHS`, which is what plays until the file is
 * decoded — except the ones marked `noStandIn`
 * (`AudioManager.test.ts` asserts both).
 */
export const SOUND_SAMPLES: Record<string, SampleSpec> = {
  laser_fire: shot("laser_fire", 4),
  kinetic_fire: shot("kinetic_fire", 4),
  missile_fire: shot("missile_fire", 2),
  hit_thud: shot("hit_thud", 3),
  shield_hit: shot("shield_hit", 3),
  shield_up: shot("shield_up"),
  shield_down: shot("shield_down"),
  tether_fire: shot("tether_fire"),
  repair_pulse: shot("repair_pulse"),
  boost_engage: shot("boost_engage"),
  boost_disengage: shot("boost_disengage"),
  flares: shot("flares"),
  explosion_light: shot("explosion_light", 3),
  explosion_ship: shot("explosion_ship", 3),
  explosion_heavy: shot("explosion_heavy", 2),
  explosion_rock: shot("explosion_rock", 2),
  launch_thrust: shot("launch_thrust"),
  lock_acquired: console_("lock_acquired"),
  lock_lost: console_("lock_lost"),
  fire_blocked: console_("fire_blocked"),
  kill_confirm: console_("kill_confirm"),
  boundary_warn: console_("boundary_warn"),
  countdown_tick: { ...console_("countdown_tick"), noStandIn: true },
  countdown_go: { ...console_("countdown_go"), noStandIn: true },
  hangar_countdown_tick: { ...console_("hangar_countdown_tick"), noStandIn: true },
  hangar_countdown_go: { ...console_("hangar_countdown_go"), noStandIn: true },
  /** Sustained Beam — looped for as long as the beam is channelling. */
  beam_fire: { src: "content/sounds/sfx/beam_fire.wav", loop: true },
  /** Own-ship reactor drone and thruster roar; see `AudioFeedback.syncEngine`. */
  engine_hum: { src: "content/sounds/sfx/engine_hum.wav", loop: true, noStandIn: true },
  engine_thrust: { src: "content/sounds/sfx/engine_thrust.wav", loop: true, noStandIn: true },
};

/** `sounds/laser.ogg` — content naming a file outright instead of a registered id. `…_loop.wav` is a loop. */
const SOUND_FILE = /^(?:content\/)?(sounds\/[^:]+\.(?:mp3|ogg|wav))$/i;

/** The sample behind a sound reference: a registered id, or a file under `content/sounds`. */
export function sampleSpecFor(id: string): SampleSpec | undefined {
  const registered = SOUND_SAMPLES[id];
  if (registered) return registered;
  const file = SOUND_FILE.exec(id);
  return file && !id.includes("..") ? { src: `content/${file[1]!}`, loop: id.endsWith("_loop.wav") } : undefined;
}

/** Three beats a second apart leave no time to load one: these are asked for as soon as there is sound. */
export const COUNTDOWN_SOUND_IDS: readonly string[] = [
  "countdown_tick", "countdown_go", "hangar_countdown_tick", "hangar_countdown_go",
];

/** Every id backed by an authored sample (used by tests and the dev probe). */
export const SAMPLED_SOUND_IDS: readonly string[] = Object.keys(SOUND_SAMPLES);

/** Binary loader seam for tests; production fetches the authored content path. */
export type SampleLoader = (src: string) => Promise<ArrayBuffer>;

export interface SampleLibraryOptions {
  load?: SampleLoader;
  logger?: Pick<typeof log, "warn">;
}

/**
 * Lazily fetches and decodes {@link SOUND_SAMPLES}, one AudioBuffer per take.
 * {@link SampleLibrary.preload} asks for the whole set ahead of a match.
 *
 * {@link bufferFor} is deliberately synchronous and non-blocking: it returns the
 * decoded buffer or `null`, and `null` means "use the synth this time". The
 * first `null` kicks the fetch off in the background, so the very first shot of
 * a match is synthesized and every later one is the real recording.
 */
export class SampleLibrary {
  /** Decoded takes per id, in whatever order they finished. */
  private readonly buffers = new Map<string, AudioBuffer[]>();
  private readonly lastTake = new Map<string, AudioBuffer>();
  private readonly pending = new Set<string>();
  /** Ids whose fetch/decode failed — never retried, warned about exactly once. */
  private readonly failed = new Set<string>();
  private readonly load: SampleLoader;
  private readonly logger: Pick<typeof log, "warn">;

  constructor(options: SampleLibraryOptions = {}) {
    this.load = options.load ?? loadBinary;
    this.logger = options.logger ?? log;
  }

  /**
   * A decoded take of `id`, or null while there is none (starts the load). One
   * decoded take is enough to play; the rest join the rotation as they arrive.
   */
  bufferFor(id: string, ctx: BaseAudioContext): AudioBuffer | null {
    const ready = this.buffers.get(id);
    if (ready) return this.pickTake(id, ready);
    const spec = sampleSpecFor(id);
    if (!spec || this.pending.has(id) || this.failed.has(id)) return null;
    this.pending.add(id);
    const loads = sampleFiles(spec).map((src) =>
      this.load(src)
        .then((bytes) => ctx.decodeAudioData(bytes.slice(0)))
        .then((buffer) => {
          const takes = this.buffers.get(id);
          if (takes) takes.push(buffer);
          else this.buffers.set(id, [buffer]);
        })
        .catch((error: unknown) => {
          this.logger.warn(`sound sample "${id}" failed to load from "${src}"`, { error });
        }),
    );
    void Promise.all(loads).then(() => {
      // No take at all: its synth stands in for good. One without a synth is tried again.
      if (!this.buffers.has(id) && !spec.noStandIn) this.failed.add(id);
      this.pending.delete(id);
    });
    return null;
  }

  private pickTake(id: string, takes: readonly AudioBuffer[]): AudioBuffer {
    if (takes.length === 1) return takes[0]!;
    const last = this.lastTake.get(id);
    const fresh = takes.filter((take) => take !== last);
    const pick = fresh[Math.floor(Math.random() * fresh.length)]!;
    this.lastTake.set(id, pick);
    return pick;
  }

  /** Start loading every registered sample (or `ids`), so a match opens on the real recordings. */
  preload(ctx: BaseAudioContext, ids: readonly string[] = SAMPLED_SOUND_IDS): void {
    for (const id of ids) this.bufferFor(id, ctx);
  }

  /** True once `id`'s file is decoded and ready (dev probe/tests). */
  isLoaded(id: string): boolean {
    return this.buffers.has(id);
  }

  /** Drop every decoded buffer — the context they were decoded against is gone. */
  clear(): void {
    this.buffers.clear();
    this.lastTake.clear();
    this.pending.clear();
    this.failed.clear();
  }
}

async function loadBinary(src: string): Promise<ArrayBuffer> {
  const response = await fetch(src, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.arrayBuffer();
}
