import { describe, expect, it } from "vitest";
import type { ActionConfig, ModuleConfig, SimEvent, ThemeConfig } from "@space-arena/shared";
import {
  actionIdsForEvent,
  audioSettingsOf,
  cueSoundFor,
  distanceGain,
  moduleHookFor,
  resolveSoundId,
  soundRequestFromAction,
  soundSourceEntity,
  spatialize,
  SOUND_FULL_VOLUME_DISTANCE,
  SOUND_SILENCE_DISTANCE,
} from "./soundIds.js";

const PLAYER = 1;
const ENEMY = 2;

function action(partial: Partial<ActionConfig>): ActionConfig {
  return {
    id: "action.test",
    type: "action",
    version: 1,
    name: "Test",
    kind: "play_sound",
    ...partial,
  } as ActionConfig;
}

describe("resolveSoundId", () => {
  it("accepts both the bare id and the [SOUND: x] placeholder form", () => {
    expect(resolveSoundId("laser_fire")).toBe("laser_fire");
    expect(resolveSoundId("[SOUND: laser_fire]")).toBe("laser_fire");
    expect(resolveSoundId("[SOUND:laser_fire]")).toBe("laser_fire");
    expect(resolveSoundId("  [SOUND:  explosion_ship ]  ")).toBe("explosion_ship");
  });

  it("returns null for anything that isn't a usable id", () => {
    expect(resolveSoundId(undefined)).toBeNull();
    expect(resolveSoundId(null)).toBeNull();
    expect(resolveSoundId(42)).toBeNull();
    expect(resolveSoundId("")).toBeNull();
    expect(resolveSoundId("   ")).toBeNull();
    expect(resolveSoundId("[SOUND: ]")).toBeNull();
  });
});

describe("soundRequestFromAction", () => {
  it("reads id + volume from a play_sound action", () => {
    const request = soundRequestFromAction(
      action({ params: { sound: "[SOUND: kinetic_fire]", volume: 0.75 } }),
    );
    expect(request).toEqual({ id: "kinetic_fire", volume: 0.75 });
  });

  it("defaults the volume and clamps out-of-range values", () => {
    expect(soundRequestFromAction(action({ params: { sound: "laser_fire" } }))?.volume).toBe(1);
    expect(soundRequestFromAction(action({ params: { sound: "laser_fire", volume: 4 } }))?.volume).toBe(1);
    expect(soundRequestFromAction(action({ params: { sound: "laser_fire", volume: -1 } }))?.volume).toBe(0);
  });

  it("ignores non-play_sound actions and missing sounds", () => {
    expect(soundRequestFromAction(undefined)).toBeNull();
    expect(
      soundRequestFromAction(action({ kind: "show_notification", params: { notification: "x" } })),
    ).toBeNull();
    expect(soundRequestFromAction(action({ params: { volume: 1 } }))).toBeNull();
  });
});

describe("moduleHookFor", () => {
  it("maps module-driven events to their action hook", () => {
    expect(moduleHookFor({ type: "projectileFired", ownerId: 1, hardpointIndex: 0, moduleId: "m", kind: "beam", targetId: null })).toBe("onFire");
    expect(
      moduleHookFor({ type: "moduleStateChanged", entityId: 1, hardpointIndex: 0, moduleId: "m", from: "retracted", to: "deploying" }),
    ).toBe("onActivate");
    expect(
      moduleHookFor({ type: "moduleStateChanged", entityId: 1, hardpointIndex: 0, moduleId: "m", from: "active", to: "retracting" }),
    ).toBe("onDeactivate");
  });

  it("returns null for everything else", () => {
    expect(moduleHookFor({ type: "damage", targetId: 1, sourceId: 2, amount: 5, damageType: "energy", isAsteroid: false })).toBeNull();
  });
});

describe("actionIdsForEvent", () => {
  const laser = {
    id: "module.laser-mk1",
    onFire: ["action.play-sound-laser"],
    
  } as unknown as ModuleConfig;
  const lookup = (id: string): ModuleConfig | undefined => (id === "module.laser-mk1" ? laser : undefined);

  it("prefers the action ids the sim stamped on the event (offline path)", () => {
    const event: SimEvent = {
      type: "projectileFired",
      ownerId: PLAYER,
      hardpointIndex: 0,
      moduleId: "module.laser-mk1",
      kind: "beam",
      targetId: ENEMY,
      actions: ["action.custom"],
    };
    expect(actionIdsForEvent(event, lookup)).toEqual(["action.custom"]);
  });

  it("re-derives them from the module config when absent (online path)", () => {
    const event: SimEvent = {
      type: "projectileFired",
      ownerId: PLAYER,
      hardpointIndex: 0,
      moduleId: "module.laser-mk1",
      kind: "beam",
      targetId: ENEMY,
    };
    expect(actionIdsForEvent(event, lookup)).toEqual(["action.play-sound-laser"]);
  });

  it("is empty for unknown modules and non-module events", () => {
    const unknownModule: SimEvent = { type: "projectileFired", ownerId: PLAYER, hardpointIndex: 0, moduleId: "module.nope", kind: "beam", targetId: null };
    expect(actionIdsForEvent(unknownModule, lookup)).toEqual([]);
    const damage: SimEvent = { type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 5, damageType: "energy", isAsteroid: false };
    expect(actionIdsForEvent(damage, lookup)).toEqual([]);
  });
});

describe("distanceGain", () => {
  it("is full volume out to the near radius and silent past the far one", () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(SOUND_FULL_VOLUME_DISTANCE)).toBe(1);
    expect(distanceGain(SOUND_SILENCE_DISTANCE)).toBe(0);
    expect(distanceGain(10_000)).toBe(0);
  });

  it("fades linearly between the two radii", () => {
    expect(distanceGain(350)).toBeCloseTo(0.75, 6);
    expect(distanceGain(400)).toBeCloseTo(0.5, 6);
    expect(distanceGain(450)).toBeCloseTo(0.25, 6);
  });

  it("treats an unmeasurable distance as here rather than as far away", () => {
    expect(distanceGain(Number.NaN)).toBe(1);
    expect(distanceGain(-5)).toBe(1);
  });
});

describe("soundSourceEntity", () => {
  it("names the ship a module sound should be heard from", () => {
    expect(
      soundSourceEntity({ type: "projectileFired", ownerId: ENEMY, hardpointIndex: 0, moduleId: "m", kind: "beam", targetId: PLAYER }),
    ).toBe(ENEMY);
    expect(
      soundSourceEntity({
        type: "moduleStateChanged",
        entityId: ENEMY,
        hardpointIndex: 0,
        moduleId: "m",
        from: "retracted",
        to: "active",
      }),
    ).toBe(ENEMY);
  });

  it("is null for events that belong to no single ship", () => {
    expect(soundSourceEntity({ type: "countdownTick", remaining: 3 })).toBeNull();
    expect(soundSourceEntity({ type: "matchStarted" })).toBeNull();
  });
});

describe("audioSettingsOf", () => {
  it("defaults every field when the theme has no audio block", () => {
    const settings = audioSettingsOf(undefined);
    expect(settings.enabled).toBe(true);
    expect(settings.defaultMasterVolume).toBe(0.8);
    expect(settings.defaultSfxVolume).toBe(0.8);
    expect(settings.music.defaultVolume).toBe(0.5);
    expect(settings.music.screens.match).toBeNull();
    expect(settings.cues.playerDamaged).toBeNull();
  });

  it("resolves placeholder cue ids to bare ids", () => {
    const theme = {
      audio: {
        enabled: true,
        maxVoices: 4,
        retriggerGapMs: 10,
        cues: { playerDamaged: "[SOUND: hit_thud]", playerKill: "kill_confirm" },
      },
    } as unknown as ThemeConfig;
    const settings = audioSettingsOf(theme);
    expect(settings.cues.playerDamaged).toBe("hit_thud");
    expect(settings.cues.playerKill).toBe("kill_confirm");
    expect(settings.maxVoices).toBe(4);
    expect(settings.retriggerGapMs).toBe(10);
  });

  it("fully defaults the authored music library and screen routing", () => {
    const theme = {
      audio: {
        music: {
          fadeInSec: 0.25,
          tracks: { menu: { src: "custom/menu.wav", license: "internal" } },
          screens: { boot: "menu", menu: "menu", shop: null },
        },
      },
    } as unknown as ThemeConfig;
    const music = audioSettingsOf(theme).music;
    expect(music.fadeInSec).toBe(0.25);
    expect(music.fadeOutSec).toBe(1);
    expect(music.tracks.menu).toEqual({ src: "custom/menu.wav", volume: 1, loop: true, license: "internal" });
    expect(music.screens).toEqual({ boot: "menu", menu: "menu", hangar: null, shop: null, opening: null, "opening-mars": null, "opening-europa": null, match: null });
  });
});

describe("cueSoundFor", () => {
  const cues = {
    playerDamaged: "hit_thud",
    shieldAbsorb: "shield_hit",
    playerKill: "kill_confirm",
    playerDeath: "explosion_heavy",
    repairStarted: "repair_pulse",
    boundaryWarning: "boundary_warn",
    lockAcquired: "lock_acquired",
    lockLost: "lock_lost",
    fireBlocked: "fire_blocked",
    countdownTick: "countdown_tick",
    countdownGo: "countdown_go",
  };

  it("fires player-feedback cues only for the local player", () => {
    expect(cueSoundFor({ type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 4, damageType: "energy", isAsteroid: false }, PLAYER, cues)).toBe("hit_thud");
    expect(cueSoundFor({ type: "damage", targetId: ENEMY, sourceId: PLAYER, amount: 4, damageType: "energy", isAsteroid: false }, PLAYER, cues)).toBeNull();
    expect(cueSoundFor({ type: "shieldAbsorb", targetId: PLAYER, sourceId: ENEMY, hardpointIndex: 0, amount: 3, hullAvoided: 1.5, damageType: "energy" }, PLAYER, cues)).toBe("shield_hit");
  });

  it("separates a kill from the player's own death", () => {
    expect(cueSoundFor({ type: "entityDestroyed", entityId: ENEMY, killerId: PLAYER, isAsteroid: false }, PLAYER, cues)).toBe("kill_confirm");
    expect(cueSoundFor({ type: "entityDestroyed", entityId: PLAYER, killerId: ENEMY, isAsteroid: false }, PLAYER, cues)).toBe("explosion_heavy");
    // Asteroids never produce a player cue — their explosion effect owns the sound.
    expect(cueSoundFor({ type: "entityDestroyed", entityId: 7, killerId: PLAYER, isAsteroid: true }, PLAYER, cues)).toBeNull();
  });

  it("marks a repair gate taking the player on, and nobody else", () => {
    expect(cueSoundFor({ type: "repairStarted", entityId: PLAYER, gateId: "repair-1" }, PLAYER, cues)).toBe("repair_pulse");
    expect(cueSoundFor({ type: "repairStarted", entityId: ENEMY, gateId: "repair-1" }, PLAYER, cues)).toBeNull();
  });

  it("ignores harmless boundary bounces", () => {
    expect(cueSoundFor({ type: "boundaryHit", entityId: PLAYER, rule: "bounce" }, PLAYER, cues)).toBeNull();
    expect(cueSoundFor({ type: "boundaryHit", entityId: PLAYER, rule: "warning" }, PLAYER, cues)).toBe("boundary_warn");
  });

  // FLIGHT.md §2/§4: both lock directions get a cue (unlike the haptic, which
  // only fires on acquire), and neither reacts to another ship's lock.
  it("cues both directions of the local player's lock", () => {
    expect(cueSoundFor({ type: "lockAcquired", entityId: PLAYER, targetId: ENEMY }, PLAYER, cues)).toBe("lock_acquired");
    expect(cueSoundFor({ type: "lockLost", entityId: PLAYER }, PLAYER, cues)).toBe("lock_lost");
    expect(cueSoundFor({ type: "lockAcquired", entityId: ENEMY, targetId: PLAYER }, PLAYER, cues)).toBeNull();
    expect(cueSoundFor({ type: "lockLost", entityId: ENEMY }, PLAYER, cues)).toBeNull();
  });

  it("stays silent for cues the theme leaves unset", () => {
    const silent = { ...cues, playerDamaged: null };
    expect(cueSoundFor({ type: "damage", targetId: PLAYER, sourceId: ENEMY, amount: 4, damageType: "energy", isAsteroid: false }, PLAYER, silent)).toBeNull();
  });
});

describe("spatialize", () => {
  const ears = { x: 0, y: 0, z: 0 };
  const right = { x: 1, y: 0, z: 0 };
  it("is clear up close, fully muffled past weapon range, and pans toward the source", () => {
    expect(spatialize({ x: 5, y: 0, z: 0 }, ears).muffle).toBe(0);
    expect(spatialize({ x: 0, y: 0, z: 400 }, ears, right)).toEqual({ muffle: 1, pan: 0 });
    expect(spatialize({ x: 100, y: 0, z: 0 }, ears, right).pan).toBeCloseTo(0.7);
    expect(spatialize({ x: -100, y: 0, z: 0 }, ears, right).pan).toBeCloseTo(-0.7);
    expect(spatialize(ears, ears, right)).toEqual({ muffle: 0, pan: 0 });
  });
});
