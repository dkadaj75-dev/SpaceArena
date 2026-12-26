import { z } from "zod";
import { baseShape, configId } from "./base.js";
import { moduleFamily, vec3 } from "./common.js";
import { musicScreenSchema } from "./theme.js";

/**
 * A TUTORIAL: the onboarding flow authored as data, not as a switch statement in
 * the client (owner 2026-08-08 — "everything is content").
 *
 * The shape is a flat, ordered list of {@link tutorialStep}s. Each step says
 * three things and nothing else:
 *
 *   - WHERE it happens (`stage`: the arena, the lobby, the hangar, the shop),
 *   - WHAT the instructor says (`title`/`text`/`hint`, plus an optional
 *     `highlight` naming a control to ring),
 *   - WHEN it is over (`condition`, a typed completion test).
 *
 * A step may additionally `spawn` a scripted actor — the practice hulk, then the
 * live drone. Spawns are deliberately per-STEP rather than a gamemode roster: a
 * tutorial that put both targets in the arena at once would be teaching the
 * player to fight two ships before it had taught them to shoot one.
 *
 * A tutorial may also be a MISSION: the same list of steps with a camera, a hole
 * in the sky and something to defend. Those are the optional fields further down
 * (`shot`, `rift`, `wave`, `defend`, …); a plain lesson uses none of them.
 *
 * The client half is `client/src/game/tutorial/` — {@link TutorialDirector}
 * walks this list, `tutorialConditions.ts` evaluates the tests, and the overlay
 * draws the coach mark. Nothing in there knows the flow; it only knows how to
 * run one.
 */

/** Where a step takes place. A change of stage IS the instruction to navigate. */
export const tutorialStage = z.enum(["flight", "lobby", "hangar", "shop"]);
export type TutorialStage = z.infer<typeof tutorialStage>;

/** Which scripted actor a step spawns / asks the player to kill. */
export const tutorialActorRole = z.enum(["dummy", "bot", "raider", "boss"]);
export type TutorialActorRole = z.infer<typeof tutorialActorRole>;

/**
 * A LOGICAL control to ring with a coach mark, never a CSS selector: content
 * names the affordance ("the afterburner"), the client owns which node that is
 * today. A selector in a content pack would break the moment a widget's class
 * changed, and content must not be able to break on a refactor.
 */
export const tutorialHighlight = z.enum([
  "steer",
  "speed",
  "boost",
  "fire",
  "modules",
  "minimap",
  "lobby-hangar",
  "lobby-shop",
  "hangar-slots",
  "hangar-modules",
  "shop-tabs",
  "shop-buy",
]);
export type TutorialHighlight = z.infer<typeof tutorialHighlight>;

/**
 * When a step is done. Every member is a fact the client can OBSERVE — from the
 * sim snapshot, from a drained `SimEvent`, or from a screen the player opened —
 * so a step can never complete on a timer the player did not earn (except
 * `dwell`, which is exactly a "read this beat" pause and says so).
 */
export const tutorialCondition = z.discriminatedUnion("kind", [
  /** Throttle reached `value` (0..1). She sets off at `theme.hud.flight.throttle.start` by herself. */
  z.object({ kind: z.literal("throttle-above"), value: z.number().min(0).max(1) }),
  /** The player took the throttle down to `value` or under. */
  z.object({ kind: z.literal("throttle-below"), value: z.number().min(0).max(1) }),
  /** Total attitude change accumulated during the step, in radians. */
  z.object({ kind: z.literal("heading-changed"), radians: z.number().positive() }),
  /** The player's weapons fired at least `shots` times. */
  z.object({ kind: z.literal("fired"), shots: z.number().int().positive() }),
  /**
   * The player brought a module up. `family` narrows it to one kind of module
   * (the shield, for the energy lesson); omitted ⇒ any module at all.
   */
  z.object({ kind: z.literal("module-toggled"), family: moduleFamily.optional() }),
  /** The sim reported a completed lock for the player's ship. */
  z.object({ kind: z.literal("lock-acquired") }),
  /** A scripted actor died. `any` accepts either. */
  z.object({ kind: z.literal("kill"), target: z.union([tutorialActorRole, z.literal("any")]) }),
  /** Every scripted actor spawned so far is dead. */
  z.object({ kind: z.literal("wave-cleared") }),
  /** One of the mission's `anchors` has been destroyed, during this step or before it. */
  z.object({ kind: z.literal("anchor-destroyed"), anchor: z.string() }),
  /** The same for several that can be shot in any order: `count` of them, or all. */
  z.object({ kind: z.literal("anchors-destroyed"), anchors: z.array(z.string()).min(2), count: z.number().int().positive().optional() }),
  /** The player's ship has been within `radius` of a place, which is pointed at on the way. */
  z.object({ kind: z.literal("reach"), at: vec3, radius: z.number().positive() }),
  /** The player's ship is out of its bay and answering the stick. */
  z.object({ kind: z.literal("launched") }),
  /** The player opened a screen (this is how the menu steps are taught). */
  z.object({ kind: z.literal("screen-visited"), screen: tutorialStage }),
  /** The hangar's working loadout changed — a module was fitted, swapped or cleared. */
  z.object({ kind: z.literal("loadout-changed") }),
  /** The ownership ledger recorded a purchase (hull, module or paint). */
  z.object({ kind: z.literal("purchase-made") }),
  /** A pure beat: hold the line on screen for `seconds`, then move on. */
  z.object({ kind: z.literal("dwell"), seconds: z.number().positive() }),
  /** The player pressed the coach mark's confirm button. */
  z.object({ kind: z.literal("acknowledged") }),
]);
export type TutorialCondition = z.infer<typeof tutorialCondition>;

/**
 * A scripted actor placed in front of the player when its step begins.
 *
 * `profile` is what separates the two targets the tutorial needs: WITH one the
 * actor gets a bot driver and fights back, WITHOUT one it is an inert hulk — no
 * driver, no orders, no trigger — which is the disarmed target the shipped pack
 * no longer has a gamemode for.
 */
export const tutorialSpawn = z.object({
  role: tutorialActorRole,
  ship: configId,
  /** Positional fitting (index = hardpoint index, `null` = empty). Default: nothing fitted. */
  fitting: z.array(z.string().nullable()).optional(),
  /** Bot profile to drive it. Omitted ⇒ an inert, disarmed hulk. */
  profile: configId.optional(),
  /** Placed this many world units along the player's nose. */
  aheadDistance: z.number().positive().default(45),
  /**
   * Starting hull. The point of a TUTORIAL target is that it dies inside a
   * lesson, and the shipped hulls are balanced for an 8–45 s duel — so the hulk
   * comes in pre-wrecked rather than at full health. Omitted ⇒ full hull.
   */
  hull: z.number().positive().optional(),
  /** Team it joins. Anything but the player's team is an enemy. */
  team: z.number().int().nonnegative().default(1),
  /** Name shown on the reticle and in the kill feed. */
  callsign: z.string().optional(),
  /**
   * World position to appear at, nose toward what the mission defends. Omitted
   * ⇒ a `wave` ship comes out of the rift and a `spawn` goes on the player's nose.
   */
  at: vec3.optional(),
});
export type TutorialSpawn = z.infer<typeof tutorialSpawn>;

/** One camera move, played over the whole step. World units; the ends are eased. */
export const missionShot = z.object({
  from: vec3,
  /** Where the camera ends up. Omitted ⇒ it holds. */
  to: vec3.optional(),
  lookAt: vec3,
  lookTo: vec3.optional(),
  /**
   * A close-up: all four points are measured from the first arriving ship, or
   * from the pilot's own during a `flyIn`, in its own axes (x to its right, y up,
   * z ahead), so the camera flies with it.
   */
  ride: z.boolean().optional(),
  /** Vertical field of view in degrees, for a longer lens than the game's own. */
  fov: z.number().min(8).max(80).optional(),
  /** Eased to by the end. */
  fovTo: z.number().min(8).max(80).optional(),
});
export type MissionShot = z.infer<typeof missionShot>;

const share = z.number().min(0).max(1);

/**
 * The pilot's ship during a `shot` in its bay: how far it has risen from the
 * deck, where it stands on its landing gear, to its launch pad, and how far in
 * the legs are. Each as the shot begins and as it ends.
 */
export const missionTakeoff = z.object({
  rise: z.tuple([share, share]),
  gear: z.tuple([share, share]),
});
export type MissionTakeoff = z.infer<typeof missionTakeoff>;

/**
 * The pilot's ship flying in, during a `shot` in place of a takeoff: how far it
 * still is behind its spawn point, along its own nose, and how far above it.
 * Each as the shot begins and as it ends. It flies at an even speed, and what
 * is left at the end is flown while the sim's own ship picks up speed.
 */
export const missionFlyIn = z.object({
  behind: z.tuple([z.number(), z.number()]),
  above: z.tuple([z.number(), z.number()]).default([0, 0]),
});
export type MissionFlyIn = z.infer<typeof missionFlyIn>;

/** A place over the Moon, Mars or Europa, in degrees, and kilometres above the ground (under it if negative; the centres are at -1737, -3396 and -1561). */
const orbitPlace = z.object({
  lon: z.number().min(-360).max(360),
  lat: z.number().min(-90).max(90),
  km: z.number().min(-3396).max(20_000).default(0),
});
export type OrbitPlace = z.infer<typeof orbitPlace>;

/** What a shot looks at: half of the Moon, Mars or its great canyon, Europa or the ice round Conamara. Each is a set of pictures made by `tools/moon-kit`. */
export const orbitSide = z.enum(["near-side", "far-side", "mars", "valles", "europa", "conamara"]);
export type OrbitSide = z.infer<typeof orbitSide>;
/** The world each is on, and the folder under `content/textures` that its pictures are in. */
export const ORBIT_WORLD = {
  "near-side": "moon",
  "far-side": "moon",
  mars: "mars",
  valles: "mars",
  europa: "europa",
  conamara: "europa",
} as const satisfies Record<OrbitSide, string>;

/** A shot from high above one of those worlds, played over the whole step in place of the arena. It drifts at an even speed. */
export const missionOrbit = z.object({
  side: orbitSide,
  from: orbitPlace,
  /** Where the camera ends up. Omitted ⇒ it holds. */
  to: orbitPlace.optional(),
  lookAt: orbitPlace,
  lookTo: orbitPlace.optional(),
  /** What is up in the picture: north, or away from the ground, for a level skyline. */
  up: z.enum(["north", "horizon"]).default("north"),
  /** Vertical field of view in degrees, on a wide screen. */
  fov: z.number().min(4).max(80),
  fovTo: z.number().min(4).max(80).optional(),
  /** How long the camera exposes for, 1 being right for the full sunlight of the wide shots. */
  exposure: z.number().positive().max(4).default(1),
  /** A light on the ground that nobody put there, from `atSec` on. */
  glint: z.object({ lon: z.number(), lat: z.number(), atSec: z.number().nonnegative() }).optional(),
  /** Seconds into the shot at which the lights on the ground fail for a moment. */
  flickerSec: z.array(z.number().nonnegative()).optional(),
});
export type MissionOrbit = z.infer<typeof missionOrbit>;

/** Ships shown coming out of the rift during a shot. Drawn, not simulated. */
export const missionArrivals = z.object({
  ship: configId,
  count: z.number().int().min(1).max(6),
  /** Where they fly to. Omitted ⇒ straight past the camera. */
  to: vec3.optional(),
  /** Seconds each takes to get there. */
  sec: z.number().positive().optional(),
  /** Seconds of that already behind the first one as the shot begins; less than nothing, and it is that late. */
  headStart: z.number().optional(),
});
export type MissionArrivals = z.infer<typeof missionArrivals>;

/** What the ring over the ice does when a step begins: lay its heart open, or come down. */
export const missionRingCue = z.enum(["open", "fall"]);
export type MissionRingCue = z.infer<typeof missionRingCue>;

/**
 * Something the pilot has to stay ahead of. It comes up along `route`, from
 * `headStart` units behind them, at `speed` units a second, and never falls more
 * than `leash` behind. Being caught fails the mission.
 */
export const missionChase = z.object({
  route: z.array(vec3).min(2),
  speed: z.number().positive(),
  headStart: z.number().positive(),
  leash: z.number().positive(),
  lostTitle: z.string().min(1),
  lostText: z.string().min(1),
});
export type MissionChase = z.infer<typeof missionChase>;

/** A great light that goes by under the ground during a shot. */
export const missionDeepLight = z.object({
  from: vec3,
  to: vec3,
  /** Half its length. It is a third as wide. */
  size: z.number().positive(),
  /** Seconds into the shot at which it comes, and seconds it takes. */
  atSec: z.number().nonnegative().default(0),
  sec: z.number().positive(),
});
export type MissionDeepLight = z.infer<typeof missionDeepLight>;

/** What the rift does when a step begins. It stays that way until told otherwise. */
export const missionRiftCue = z.enum(["stir", "open", "swell", "shut"]);
export type MissionRiftCue = z.infer<typeof missionRiftCue>;

export const tutorialStep = z.object({
  /** Slug, unique within the tutorial. Used by tests and telemetry, never shown. */
  id: z.string().regex(/^[a-z][a-z0-9-]*$/, "step id must be a lowercase slug"),
  stage: tutorialStage,
  /** Short all-caps banner ("GUNS"). */
  title: z.string(),
  /** The instructor's line. Keep it to a breath — this is a coach mark, not a manual. */
  text: z.string().min(1),
  /** Who says it. Omitted ⇒ the tutorial's `instructor`; empty ⇒ a narrator, who is not named. */
  speaker: z.string().optional(),
  /** Optional second line, quieter: the concrete "do this" when `text` is a joke. */
  hint: z.string().optional(),
  /** The same for a player using their thumbs. Omitted ⇒ `hint` is true for both. */
  hintTouch: z.string().optional(),
  highlight: tutorialHighlight.optional(),
  condition: tutorialCondition,
  spawn: tutorialSpawn.optional(),
  /** Linger this long after the condition fires, so the beat lands. */
  holdMs: z.number().nonnegative().optional(),
  /** MISSION. A cinematic step: the sim is held and `text` becomes a subtitle. Needs a `dwell`. */
  shot: missionShot.optional(),
  /** MISSION. A cinematic step seen from orbit instead of in the arena. Needs a `dwell`. */
  orbit: missionOrbit.optional(),
  /** MISSION. What is said later in the same shot, by the same speaker. */
  more: z.array(z.object({ atSec: z.number().positive(), text: z.string().min(1) })).min(1).optional(),
  /** MISSION. Facts set beside the picture during a shot, each from its own moment on. */
  cards: z.array(z.object({ atSec: z.number().nonnegative(), title: z.string().min(1), lines: z.array(z.string().min(1)).min(1).max(3) })).min(1).max(4).optional(),
  /** MISSION. The pilot's ship standing in its bay, or lifting off, during this step's `shot`. */
  takeoff: missionTakeoff.optional(),
  /** MISSION. From this step on, a beam of the same light as the anchors' stands up out of the ground here. */
  signal: vec3.optional(),
  /** MISSION. Put the pilot's ship here, behind the back of this step's `shot`, on a level course. */
  place: z.object({ at: vec3, heading: z.number() }).optional(),
  /** MISSION. Whatever still flies against the pilot is gone. */
  clear: z.literal(true).optional(),
  /** MISSION. The mission's `gaze` is on the pilot during this step. */
  watched: z.literal(true).optional(),
  /** MISSION. The pilot is being chased during this step. */
  chase: missionChase.optional(),
  /** MISSION. Something passes under the ground during this step's `shot`. */
  deepLight: missionDeepLight.optional(),
  /** MISSION. Change the ring's state. */
  ring: missionRingCue.optional(),
  /** MISSION. Point the pilot at what they are defending. An anchor they are sent to destroy is pointed at anyway. */
  goal: z.literal("defend").optional(),
  /** MISSION. The pilot's ship on its way to where the player gets it, during this step's `shot`. */
  flyIn: missionFlyIn.optional(),
  /**
   * MISSION. The ship leaves the bay, or flies on, by itself, and that is still on film: the
   * camera falls in behind it and is the pilot's by the time the ship is. Needs
   * the `launched` condition.
   */
  away: z.literal(true).optional(),
  /** MISSION. Change the rift's state. */
  rift: missionRiftCue.optional(),
  /** MISSION. Ships to show coming out of the rift during this step's `shot`. */
  arrivals: missionArrivals.optional(),
  /** MISSION. Attackers that enter the fight with this step. */
  wave: z.array(tutorialSpawn).min(1).optional(),
  /** MISSION. Played once as the step begins: a sound id, or a file under `content/sounds`. */
  sound: z.string().optional(),
});
export type TutorialStep = z.infer<typeof tutorialStep>;

export const tutorialSchema = z.object({
  ...baseShape("tutorial"),
  /** The gamemode its flight stage runs in. */
  gamemode: configId,
  /** Arena override; omitted ⇒ the gamemode's `defaultArena`. */
  arena: configId.optional(),
  /**
   * What the player flies for the lesson — authored, NOT the hangar loadout.
   * The flow teaches a specific energy ring, so it has
   * to know a weapon and a shield are actually fitted.
   */
  pilot: z.object({
    ship: configId,
    fitting: z.array(z.string().nullable()).min(1),
    /** The arena spawn point to start (and restart) from. Omitted ⇒ the team's first free one. */
    spawnPoint: z.string().optional(),
    /** MISSION. Shown when the pilot is shot down in a gamemode without respawns. */
    lostText: z.string().optional(),
  }),
  /** Who is talking. Shown on every coach mark. */
  instructor: z.string().default("ARENA COMMAND"),
  /** Toast raised when the last step completes. */
  completeToast: z.string().min(1),
  /** Its place in the campaign on the menu's Solo page. Without one it is reached as the Tutorial. */
  menu: z.object({ label: z.string().min(1), blurb: z.string().default(""), order: z.number().default(0) }).optional(),
  /** What the loading screen says while it is being set up. */
  loading: z.string().optional(),
  /** MISSION. The screen of the theme's `music` that scores its film. */
  score: musicScreenSchema.default("opening"),
  /** MISSION. Where the attackers come from. */
  rift: z
    .object({
      position: vec3,
      radius: z.number().positive(),
      /** It has been there since before the mission began. */
      open: z.boolean().optional(),
      /** Share of the sunlight it swallows while it is open. */
      gloom: z.number().min(0).max(1).default(0.78),
    })
    .optional(),
  /**
   * MISSION. What the attackers are after: a stationary target on the player's
   * side, `radius` across its containment field. Losing it fails the mission.
   */
  defend: z
    .object({
      name: z.string().min(1),
      position: vec3,
      radius: z.number().positive(),
      hull: z.number().positive(),
      /** Shown when it is lost. */
      lostTitle: z.string().min(1).default("Station lost"),
      lostText: z.string().min(1),
    })
    .optional(),
  /**
   * MISSION. What the attackers have built, and the player has to destroy: each
   * stands on the ground at `position` and is tied to the rift by a beam. It can
   * be shot at once a step ends with it (`anchor-destroyed`), and not before.
   */
  anchors: z
    .array(z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      position: vec3,
      hull: z.number().positive(),
      /** A `stake` stands on the ground at `position`. The others hang in the air there, and are parts of the `ring`. */
      form: z.enum(["stake", "eye", "heart"]).default("stake"),
    }))
    .min(1)
    .max(6)
    .optional(),
  /** MISSION. A ring of blades that hangs in the air under the rift and burns down into the ground at `cutsAt`. Its eyes and its heart are `anchors`. */
  ring: z.object({ position: vec3, radius: z.number().positive(), cutsAt: vec3 }).optional(),
  /** MISSION. Vents that steam the whole time. */
  vents: z.array(z.object({ position: vec3, height: z.number().positive(), width: z.number().positive() })).max(6).optional(),
  /**
   * MISSION. What is left of something that is being cut away while the pilot
   * flies: `from` at first, and `perSec` less each second. Every one of the
   * `anchors` that is destroyed slows it, and with none left it stops. At
   * nothing the mission has failed.
   */
  clock: z
    .object({
      name: z.string().min(1),
      unit: z.string().min(1),
      from: z.number().positive(),
      perSec: z.number().positive(),
      lostTitle: z.string().min(1),
      lostText: z.string().min(1),
    })
    .optional(),
  /**
   * MISSION. What a pilot risks who flies higher than `above` in a step that is
   * `watched`: a warning for `graceSec`, and after it `damage` every `everySec`.
   */
  gaze: z
    .object({
      above: z.number(),
      graceSec: z.number().positive(),
      damage: z.number().positive(),
      everySec: z.number().positive(),
      warning: z.string().min(1),
    })
    .optional(),
  steps: z.array(tutorialStep).min(1),
}).superRefine((config, ctx) => {
  config.steps.forEach((step, i) => {
    const refuse = (field: string, message: string): void =>
      ctx.addIssue({ code: "custom", path: ["steps", i, field], message });
    if (step.shot && (step.stage !== "flight" || step.condition.kind !== "dwell")) {
      refuse("shot", "a shot needs `stage: flight` and a `dwell` condition, which is its length");
    }
    if (step.orbit && (step.stage !== "flight" || step.condition.kind !== "dwell" || step.shot)) {
      refuse("orbit", "an orbit needs `stage: flight` and a `dwell` condition, and no `shot`");
    }
    if ((step.more ?? step.cards) && !isFilmed(step)) refuse("more", "`more` and `cards` belong to a `shot` or an `orbit`");
    if (!step.title && !step.orbit) refuse("title", "only a step in orbit can do without a title");
    if (step.arrivals && !step.shot) refuse("arrivals", "arrivals are only seen during a `shot`");
    if (step.takeoff && !step.shot) refuse("takeoff", "a takeoff is only seen during a `shot`");
    if (step.flyIn && (!step.shot || step.takeoff)) refuse("flyIn", "a fly-in is only seen during a `shot`, and not with a takeoff");
    if (step.away && (step.condition.kind !== "launched" || isFilmed(step))) {
      refuse("away", "`away` needs the `launched` condition, and brings its own camera");
    }
    if (step.shot?.ride && !step.arrivals?.to && !step.flyIn) refuse("shot", "a `ride` needs `arrivals` with a `to`, or a `flyIn`, to fly along with");
    const { condition } = step;
    for (const anchor of anchorsOf(condition)) {
      if (!config.anchors?.some(({ id }) => id === anchor)) refuse("condition", `the tutorial authors no anchor "${anchor}"`);
    }
    if (step.watched && !config.gaze) refuse("watched", "the tutorial authors no `gaze`");
    if (step.ring && !config.ring) refuse("ring", "the tutorial authors no `ring`");
    if (step.chase && condition.kind !== "reach") refuse("chase", "a chase needs a `reach` condition, which is where it ends");
    if ((step.place ?? step.deepLight) && !step.shot) refuse("place", "`place` and `deepLight` belong to a `shot`");
    if ((step.rift || step.arrivals) && !config.rift) refuse("rift", "the tutorial authors no `rift`");
    if (step.wave?.some((ship) => !ship.at) && !config.rift) refuse("wave", "a wave ship without `at` needs a `rift`");
  });
});

export type TutorialConfig = z.infer<typeof tutorialSchema>;

/** The anchors a condition is about. */
export function anchorsOf(condition: TutorialCondition): readonly string[] {
  return condition.kind === "anchor-destroyed" ? [condition.anchor] : condition.kind === "anchors-destroyed" ? condition.anchors : [];
}

/** Whether a step is a camera shot, with subtitles, rather than something for the player to do. */
export function isFilmed(step: Pick<TutorialStep, "shot" | "orbit">): boolean {
  return step.shot !== undefined || step.orbit !== undefined;
}

/** The canonical onboarding flow shipped with the default pack. */
export const BASICS_TUTORIAL_ID = "tutorial.basics";

/** Whether a tutorial is a mission: staged, scored, and possible to lose. */
export function isMission(config: Pick<TutorialConfig, "rift" | "defend">): boolean {
  return config.rift !== undefined || config.defend !== undefined;
}

/** The missions on the menu, in the order they are played. */
export function campaignOf(tutorials: readonly TutorialConfig[]): TutorialConfig[] {
  return tutorials.filter((each) => each.menu).sort((a, b) => a.menu!.order - b.menu!.order);
}
