import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { collectReferences, validateConfig, type ConfigRef } from "./index.js";
import { gamemodeSchema } from "./gamemode.js";
import { hardpointsOf, shipSchema } from "./ship.js";
import { moduleSchema, type ModuleConfig } from "./module.js";
import { arenaSchema } from "./arena.js";
import { propSchema } from "./prop.js";
import { StaticWorld } from "../collision/staticWorld.js";
import { botprofileSchema } from "./botprofile.js";
import { BASICS_TUTORIAL_ID, campaignOf, isMission, tutorialSchema, type TutorialConfig } from "./tutorial.js";

const CONTENT_ROOT = fileURLToPath(new URL("../../../content/", import.meta.url));

function load(relPath: string): unknown {
  return JSON.parse(readFileSync(CONTENT_ROOT + relPath, "utf8")) as unknown;
}

/** The smallest thing the schema will accept — every test below mutates a clone. */
function minimal(): Record<string, unknown> {
  return {
    id: "tutorial.minimal",
    type: "tutorial",
    version: 1,
    gamemode: "gamemode.tutorial",
    pilot: { ship: "ship.interceptor", fitting: ["module.laser-mk1"] },
    completeToast: "Done.",
    steps: [
      {
        id: "throttle",
        stage: "flight",
        title: "THROTTLE",
        text: "Push it up.",
        condition: { kind: "throttle-above", value: 0.5 },
      },
    ],
  };
}

describe("tutorial schema", () => {
  it("accepts a minimal tutorial through the type registry", () => {
    const result = validateConfig(minimal());
    expect(result.success).toBe(true);
    expect(result.type).toBe("tutorial");
  });

  it("defaults the instructor so a pack never has to name one", () => {
    expect(tutorialSchema.parse(minimal()).instructor).toBe("ARENA COMMAND");
  });

  it("rejects a tutorial with no steps at all", () => {
    const empty = { ...minimal(), steps: [] };
    expect(tutorialSchema.safeParse(empty).success).toBe(false);
  });

  it("rejects a step id that is not a slug", () => {
    const draft = minimal();
    (draft["steps"] as Record<string, unknown>[])[0]!["id"] = "Step One";
    expect(tutorialSchema.safeParse(draft).success).toBe(false);
  });

  it("rejects an unknown completion condition", () => {
    const draft = minimal();
    (draft["steps"] as Record<string, unknown>[])[0]!["condition"] = { kind: "vibes" };
    expect(tutorialSchema.safeParse(draft).success).toBe(false);
  });

  it("rejects a highlight the client has no control for", () => {
    const draft = minimal();
    (draft["steps"] as Record<string, unknown>[])[0]!["highlight"] = ".hud-stick";
    expect(tutorialSchema.safeParse(draft).success).toBe(false);
  });

  it("defaults a spawn's distance and team so content only says what it means", () => {
    const draft = minimal();
    (draft["steps"] as Record<string, unknown>[])[0]!["spawn"] = { role: "dummy", ship: "ship.support" };
    const parsed = tutorialSchema.parse(draft);
    expect(parsed.steps[0]!.spawn).toMatchObject({ aheadDistance: 45, team: 1 });
  });
});

describe("tutorial references", () => {
  function refsOf(config: TutorialConfig): ConfigRef[] {
    return collectReferences(config);
  }

  it("resolves the mode, the hull, every fitted module and every spawn", () => {
    const draft = minimal();
    draft["arena"] = "arena.ring-nebula";
    (draft["steps"] as Record<string, unknown>[])[0]!["spawn"] = {
      role: "bot",
      ship: "ship.brawler",
      profile: "bot.tutorial",
      fitting: ["module.laser-mk1", null],
    };
    const refs = refsOf(tutorialSchema.parse(draft));
    expect(refs).toContainEqual({ path: "gamemode", id: "gamemode.tutorial", expects: "gamemode" });
    expect(refs).toContainEqual({ path: "arena", id: "arena.ring-nebula", expects: "arena" });
    expect(refs).toContainEqual({ path: "pilot.ship", id: "ship.interceptor", expects: "ship" });
    expect(refs).toContainEqual({ path: "pilot.fitting[0]", id: "module.laser-mk1", expects: "module" });
    expect(refs).toContainEqual({ path: "steps[0].spawn.ship", id: "ship.brawler", expects: "ship" });
    expect(refs).toContainEqual({ path: "steps[0].spawn.profile", id: "bot.tutorial", expects: "botprofile" });
    expect(refs).toContainEqual({ path: "steps[0].spawn.fitting[0]", id: "module.laser-mk1", expects: "module" });
  });

  it("does not emit a reference for an empty fitting slot", () => {
    const draft = minimal();
    draft["pilot"] = { ship: "ship.interceptor", fitting: [null, "module.laser-mk1"] };
    const paths = refsOf(tutorialSchema.parse(draft)).map((r) => r.path);
    expect(paths).not.toContain("pilot.fitting[0]");
    expect(paths).toContain("pilot.fitting[1]");
  });
});

/**
 * The shipped flow, checked against the pack it flies in. A tutorial is the one
 * content config whose failure mode is invisible to the schema AND to reference
 * resolution: a fitting that the hull's sockets refuse throws at spawn, and a
 * lesson about a shield on a ship with no shield simply cannot be completed.
 */
describe("shipped tutorial — flight school", () => {
  const parsed = tutorialSchema.safeParse(load("tutorials/basics.json"));
  expect(parsed.success, "tutorials/basics.json must validate").toBe(true);
  if (!parsed.success) throw parsed.error;
  const tutorial = parsed.data;

  it("is the id the client reaches for", () => {
    expect(tutorial.id).toBe(BASICS_TUTORIAL_ID);
  });

  it("is the shipped offline gamemode", () => {
    const mode = gamemodeSchema.parse(load("gamemodes/tutorial.json"));
    expect(mode.launch).toBe("offline");
    // No roster: every ship in flight school is spawned by the step that needs it.
    expect(mode.bots?.roster ?? []).toHaveLength(0);
    // No rewards, no clock, and nothing that can end the match under the
    // director's feet.
    expect(mode.rewards).toEqual({ win: 0, loss: 0, perKill: 0 });
    expect(mode.timeLimitCapSec).toBeUndefined();
    expect(mode.eliminationEndsMatch).toBe(false);
    expect(mode.respawn.enabled).toBe(false);
  });

  it("puts the student in a fitting the hull actually accepts", () => {
    const ship = shipSchema.parse(load("ships/interceptor.json"));
    expect(tutorial.pilot.ship).toBe(ship.id);
    const hardpoints = hardpointsOf(ship);
    expect(tutorial.pilot.fitting.length).toBeLessThanOrEqual(hardpoints.length);
    tutorial.pilot.fitting.forEach((moduleId, index) => {
      if (!moduleId) return;
      const slug = moduleId.slice("module.".length);
      const mod = moduleSchema.parse(load(`modules/${slug}.json`)) as ModuleConfig;
      expect(hardpoints[index]!.accepts, `${moduleId} in slot ${index}`).toContain(mod.family);
    });
  });

  it("actually fits what its lessons talk about", () => {
    const families = tutorial.pilot.fitting
      .filter((id): id is string => Boolean(id))
      .map((id) => moduleSchema.parse(load(`modules/${id.slice("module.".length)}.json`)).family);
    // The gunnery lesson needs a weapon, the energy lesson a shield.
    expect(families).toContain("laser");
    expect(families).toContain("shield");
  });

  it("teaches one control at a time: steering, speed, boost, guns, energy, lock", () => {
    const lessons = tutorial.steps.map(({ condition }) =>
      condition.kind === "module-toggled" ? `toggled ${condition.family}` : condition.kind,
    );
    expect(lessons.slice(0, 6)).toEqual([
      "heading-changed", "throttle-below", "toggled engine", "fired", "toggled shield", "lock-acquired",
    ]);
  });

  it("tells a thumb what to do wherever it tells a mouse", () => {
    // A key or a click in the hint means nothing on a phone.
    for (const step of tutorial.steps) {
      if (/click|mouse|press|shift/i.test(step.hint ?? "")) expect(step.hintTouch, step.id).toBeDefined();
      expect(step.hintTouch ?? "", step.id).not.toMatch(/click|mouse|press|shift|key/i);
    }
  });

  it("spawns the disarmed hulk first and the live drone second", () => {
    const spawns = tutorial.steps.flatMap((s) => (s.spawn ? [s.spawn] : []));
    expect(spawns.map((s) => s.role)).toEqual(["dummy", "bot"]);
    // The hulk is disarmed by ABSENCE: no profile means no driver, and no
    // driver means it never manoeuvres and never pulls a trigger.
    expect(spawns[0]!.profile).toBeUndefined();
    expect(spawns[0]!.fitting).toBeUndefined();
    expect(spawns[1]!.profile).toBe("bot.tutorial");
    // Both come in pre-wrecked: the shipped hulls are balanced for an 8–45 s
    // duel, which is longer than the whole tutorial is meant to be.
    for (const spawn of spawns) expect(spawn.hull).toBeLessThan(60);
  });

  it("ends on the shop, and only the last step can be clicked past", () => {
    const last = tutorial.steps[tutorial.steps.length - 1]!;
    expect(last.stage).toBe("shop");
    expect(last.condition.kind).toBe("acknowledged");
    const clickable = tutorial.steps.filter((s) => s.condition.kind === "acknowledged");
    expect(clickable).toHaveLength(1);
  });

  it("walks the stages forward: flight, then the menu, the hangar and the shop", () => {
    const stages = [...new Set(tutorial.steps.map((s) => s.stage))];
    expect(stages).toEqual(["flight", "lobby", "hangar", "shop"]);
  });

  it("stays short — every step is a beat, not a syllabus", () => {
    expect(tutorial.steps.length).toBeLessThanOrEqual(12);
    for (const step of tutorial.steps) {
      expect(step.text.length, `${step.id} instruction`).toBeLessThanOrEqual(180);
    }
  });
});

describe("mission fields", () => {
  const at = { x: 0, y: 10, z: 0 };
  const parse = (step: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const draft = { ...minimal(), ...extra };
    draft["steps"] = [{ ...(minimal()["steps"] as Record<string, unknown>[])[0], ...step }];
    return tutorialSchema.safeParse(draft).success;
  };
  const shot = { from: at, lookAt: at };
  const dwell = { kind: "dwell", seconds: 4 };
  const rift = { rift: { position: at, radius: 10 } };

  it("films only a flight step that ends on its own", () => {
    expect(parse({ shot, condition: dwell })).toBe(true);
    expect(parse({ shot })).toBe(false);
    expect(parse({ shot, condition: dwell, stage: "hangar" })).toBe(false);
  });

  it("shows a takeoff only in a shot, and sees the ship off only until it is launched", () => {
    const takeoff = { rise: [0, 1], gear: [0, 1] };
    expect(parse({ shot, condition: dwell, takeoff })).toBe(true);
    expect(parse({ shot, condition: dwell, takeoff: { ...takeoff, rise: [0, 1.2] } })).toBe(false);
    expect(parse({ takeoff })).toBe(false);
    expect(parse({ away: true, condition: { kind: "launched" } })).toBe(true);
    expect(parse({ away: true, condition: dwell })).toBe(false);
    expect(parse({ away: true, shot, condition: dwell })).toBe(false);
  });

  it("films from orbit on the same terms, and only there goes without a title", () => {
    const orbit = { side: "near-side", from: { lon: 0, lat: 0, km: 3000 }, lookAt: { lon: 10, lat: 0 }, fov: 30 };
    expect(parse({ orbit, condition: dwell, title: "" })).toBe(true);
    expect(parse({ orbit })).toBe(false);
    expect(parse({ orbit, shot, condition: dwell })).toBe(false);
    expect(parse({ title: "" })).toBe(false);
  });

  it("puts later lines and facts only over a film", () => {
    const more = [{ atSec: 2, text: "And then." }];
    const cards = [{ atSec: 1, title: "Mars", lines: ["First city 2068"] }];
    expect(parse({ shot, condition: dwell, more, cards })).toBe(true);
    expect(parse({ more })).toBe(false);
    expect(parse({ cards })).toBe(false);
  });

  it("wants a rift before anything can come out of one", () => {
    const raider = { role: "raider", ship: "ship.talon" };
    expect(parse({ rift: "open" })).toBe(false);
    expect(parse({ rift: "open" }, rift)).toBe(true);
    expect(parse({ wave: [raider] })).toBe(false);
    expect(parse({ wave: [{ ...raider, at }] })).toBe(true);
    expect(parse({ wave: [raider] }, rift)).toBe(true);
    expect(parse({ shot, condition: dwell, arrivals: { ship: "ship.talon", count: 2 } }, rift)).toBe(true);
    expect(parse({ arrivals: { ship: "ship.talon", count: 2 } }, rift)).toBe(false);
  });

  it("rides along only with something that is going somewhere", () => {
    const arrivals = { ship: "ship.talon", count: 1 };
    const ride = { shot: { ...shot, ride: true }, condition: dwell };
    expect(parse({ ...ride, arrivals: { ...arrivals, to: at } }, rift)).toBe(true);
    expect(parse({ ...ride, arrivals }, rift)).toBe(false);
    expect(parse(ride, rift)).toBe(false);
  });

  it("flies the pilot in only on film, and then lets the camera ride along", () => {
    const flyIn = { behind: [200, 20] };
    expect(parse({ shot, condition: dwell, flyIn })).toBe(true);
    expect(parse({ shot: { ...shot, ride: true }, condition: dwell, flyIn })).toBe(true);
    expect(parse({ flyIn })).toBe(false);
    expect(parse({ shot, condition: dwell, flyIn, takeoff: { rise: [0, 1], gear: [0, 1] } })).toBe(false);
  });

  it("sends the pilot only to an anchor that is there", () => {
    const anchors = { anchors: [{ id: "west", name: "First anchor", position: at, hull: 300 }] };
    expect(parse({ condition: { kind: "anchor-destroyed", anchor: "west" } }, { ...rift, ...anchors })).toBe(true);
    expect(parse({ condition: { kind: "anchor-destroyed", anchor: "east" } }, { ...rift, ...anchors })).toBe(false);
    expect(parse({ condition: { kind: "anchor-destroyed", anchor: "west" } }, rift)).toBe(false);
  });

  it("reports the ships and modules of a wave as references", () => {
    const draft = minimal();
    const step = (draft["steps"] as Record<string, unknown>[])[0]!;
    step["wave"] = [{ role: "raider", ship: "ship.talon", at, profile: "bot.raider", fitting: ["module.laser-mk1"] }];
    const refs = collectReferences(tutorialSchema.parse(draft)).map((ref) => ref.id);
    expect(refs).toEqual(expect.arrayContaining(["ship.talon", "bot.raider", "module.laser-mk1"]));
  });
});

describe("shipped mission — Station 33", () => {
  const mission = tutorialSchema.parse(load("tutorials/solo.json")) as TutorialConfig;
  const mode = gamemodeSchema.parse(load("gamemodes/solo.json"));
  const waves = mission.steps.filter((step) => step.wave);

  it("is a mission with its own menu entry; flight school is neither", () => {
    expect(isMission(mission)).toBe(true);
    expect(mission.menu?.label).toBe("The Moon");
    const basics = tutorialSchema.parse(load("tutorials/basics.json")) as TutorialConfig;
    expect(isMission(basics)).toBe(false);
    expect(basics.menu).toBeUndefined();
  });

  it("is flown offline for no reward, on one life, in a mode that never ends itself", () => {
    expect(mission.gamemode).toBe(mode.id);
    expect(mode.launch).toBe("offline");
    expect(mode.rewards).toMatchObject({ win: 0, loss: 0, perKill: 0 });
    expect(mode.respawn.enabled).toBe(false);
    expect(mission.pilot.lostText).toBeTruthy();
    expect(mode.eliminationEndsMatch).toBe(false);
    const total = waves.reduce((sum, step) => sum + step.wave!.length, 0);
    expect(mode.winCondition).toMatchObject({ type: "destroyTargets" });
    expect((mode.winCondition as { count: number }).count).toBeGreaterThan(total);
  });

  it("opens above the Moon: the colonies, then the signs, then the station", () => {
    const opening = mission.steps.filter((step) => step.orbit);
    expect(mission.steps.slice(0, opening.length)).toEqual(opening);
    expect(mission.steps[opening.length]!.shot).toBeDefined();
    expect(opening.flatMap((step) => step.cards?.map((card) => card.title) ?? [])).toEqual(["The Moon", "Mars", "Europa"]);
    for (const step of opening) {
      const length = step.condition.kind === "dwell" ? step.condition.seconds : 0;
      // Every line stays up long enough to be read, at an unhurried 15 characters a second.
      const lines = [{ atSec: 0, text: step.text }, ...(step.more ?? [])];
      lines.forEach((line, i) => expect((lines[i + 1]?.atSec ?? length) - line.atSec, line.text).toBeGreaterThan(line.text.length / 15));
    }
  });

  it("opens the rift before it sends anything through, and shuts it at the end", () => {
    const cues = mission.steps.flatMap((step) => (step.rift ? [step.rift] : []));
    expect(cues).toEqual(["stir", "open", "swell", "shut"]);
    const opened = mission.steps.findIndex((step) => step.rift === "open");
    expect(mission.steps.findIndex((step) => step.arrivals ?? step.wave)).toBeGreaterThan(opened);
    expect(mission.steps.at(-1)!.shot).toBeDefined();
  });

  it("lifts the pilot's ship off its landing gear in one go, and sees it off", () => {
    const film = mission.steps.filter((step) => step.takeoff);
    expect(film.length).toBeGreaterThan(1);
    expect(film[0]!.takeoff).toEqual({ rise: [0, 0], gear: [0, 0] });
    for (const part of ["rise", "gear"] as const) {
      film.slice(1).forEach((step, i) => expect(step.takeoff![part][0]).toBe(film[i]!.takeoff![part][1]));
      expect(film.at(-1)!.takeoff![part][1]).toBe(1);
    }
    const last = mission.steps.indexOf(film.at(-1)!);
    expect(mission.steps[last + 1]!.away).toBe(true);
    // The match counts down under the last shot.
    const { condition } = film.at(-1)!;
    expect(condition.kind === "dwell" && condition.seconds).toBeGreaterThan(3);
    const ship = load(`ships/${mission.pilot.ship.replace("ship.", "")}.json`) as { render: { landingGear?: string } };
    expect(ship.render.landingGear).toBeTruthy();
  });

  it("clears the raiders out of the yard, then sends the big one with its escort, filmed first", () => {
    const big = mission.steps.findIndex((step) => step.wave?.some((ship) => ship.role === "boss"));
    const cleared = mission.steps.findIndex((step) => step.condition.kind === "wave-cleared");
    expect(cleared).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(cleared);
    expect(mission.steps.slice(big + 1).some((step) => step.wave)).toBe(false);
    expect(mission.steps[big]!.condition).toEqual({ kind: "kill", target: "boss" });
    const boss = mission.steps[big]!.wave!.find((ship) => ship.role === "boss")!;
    const film = mission.steps.slice(cleared + 1, big).filter((step) => step.arrivals?.ship === boss.ship);
    expect(film.map((step) => step.shot?.ride ?? false)).toEqual([false, true]);
    expect(film[0]!.arrivals!.to).toEqual(boss.at);
  });

  it("goes in close on one of the first ones out", () => {
    const first = mission.steps.find((step) => step.shot?.ride)!;
    expect(first.arrivals!.ship).toBe("ship.raider");
    expect(first.shot!.fov!).toBeLessThan(40);
  });

  it("sends nothing the player could own", () => {
    for (const id of new Set(waves.flatMap((step) => step.wave!.map((ship) => ship.ship))))
      expect(load(`ships/${id.replace("ship.", "")}.json`)).toMatchObject({ playable: false });
  });

  it("keeps the rift clear of the field it hangs over", () => {
    const { position: hole, radius } = mission.rift!;
    const { position: plant, radius: field } = mission.defend!;
    const gap = Math.hypot(hole.x - plant.x, (hole.y ?? 0) - (plant.y ?? 0), hole.z - plant.z);
    expect(gap).toBeGreaterThan(radius + field);
  });
});

describe("shipped mission — Coprates Deep", () => {
  const mission = tutorialSchema.parse(load("tutorials/solo-mars.json")) as TutorialConfig;
  const mode = gamemodeSchema.parse(load("gamemodes/solo-mars.json"));
  const arena = arenaSchema.parse(load("arenas/valles-marineris.json"));
  const flown = mission.steps.filter((step) => !step.shot && !step.orbit);
  const waves = mission.steps.filter((step) => step.wave);

  it("comes after Station 33 on the menu", () => {
    const first = tutorialSchema.parse(load("tutorials/solo.json")) as TutorialConfig;
    const basics = tutorialSchema.parse(load("tutorials/basics.json")) as TutorialConfig;
    expect(campaignOf([mission, basics, first]).map(({ id }) => id)).toEqual([first.id, mission.id]);
  });

  it("is flown offline for no reward, on one life, in a mode that never ends itself", () => {
    expect(mission.gamemode).toBe(mode.id);
    expect(mode.launch).toBe("offline");
    expect(mode.rewards).toMatchObject({ win: 0, loss: 0, perKill: 0 });
    expect(mode.respawn.enabled).toBe(false);
    expect(mode.eliminationEndsMatch).toBe(false);
    const total = mission.anchors!.length + waves.reduce((sum, step) => sum + step.wave!.length, 0);
    expect((mode.winCondition as { count: number }).count).toBeGreaterThan(total);
  });

  it("opens above Mars and over the canyon, with time to read every line", () => {
    const opening = mission.steps.filter((step) => step.orbit);
    expect(opening.map((step) => step.orbit!.side)).toEqual(["mars", "valles", "valles"]);
    expect(mission.steps.slice(0, opening.length)).toEqual(opening);
    for (const step of mission.steps.filter((step) => step.shot ?? step.orbit)) {
      const length = step.condition.kind === "dwell" ? step.condition.seconds : 0;
      const lines = [{ atSec: 0, text: step.text }, ...(step.more ?? [])];
      lines.forEach((line, i) => expect((lines[i + 1]?.atSec ?? length) - line.atSec, line.text).toBeGreaterThan(line.text.length / 17));
    }
  });

  it("flies the pilot's ship in without a jump, and hands it over in the air", () => {
    const film = mission.steps.filter((step) => step.flyIn);
    film.slice(1).forEach((step, i) => {
      expect(step.flyIn!.behind[0]).toBe(film[i]!.flyIn!.behind[1]);
      expect(step.flyIn!.above[0]).toBe(film[i]!.flyIn!.above[1]);
    });
    expect(mission.steps[mission.steps.indexOf(film.at(-1)!) + 1]!.away).toBe(true);
    expect(arena.spawnPoints.some(({ id }) => id === mission.pilot.spawnPoint)).toBe(true);
  });

  it("sends the pilot to each anchor in turn, then after the warship that guarded the last", () => {
    const sent = flown.flatMap(({ condition }) => (condition.kind === "anchor-destroyed" ? [condition.anchor] : []));
    expect(sent).toEqual(mission.anchors!.map(({ id }) => id));
    const last = mission.steps.findIndex(({ condition }) => condition.kind === "anchor-destroyed" && condition.anchor === sent.at(-1));
    expect(mission.steps[last]!.wave!.filter((ship) => ship.role === "boss")).toHaveLength(1);
    expect(mission.steps[last + 1]!.condition).toEqual({ kind: "kill", target: "boss" });
  });

  it("calls the pilot home when the town is attacked, by raiders who are after the plant", () => {
    const attack = flown.find((step) => step.goal === "defend")!;
    expect(attack.condition.kind).toBe("wave-cleared");
    for (const { profile } of attack.wave!) {
      const { behaviors } = botprofileSchema.parse(load(`bots/${profile!.replace("bot.", "")}.json`));
      expect(behaviors.engage).toMatchObject({ targetPreference: "largest" });
    }
  });

  it("sends nothing the player could own", () => {
    for (const id of new Set(waves.flatMap((step) => step.wave!.map((ship) => ship.ship))))
      expect(load(`ships/${id.replace("ship.", "")}.json`)).toMatchObject({ playable: false });
  });

  it("tells a thumb what to do wherever it tells a mouse", () => {
    for (const { hint, hintTouch } of flown) if (/shift|click|\bkey|press [a-z]\b/i.test(hint ?? "")) expect(hintTouch, hint).toBeTruthy();
  });
});

describe("shipped mission — Conamara", () => {
  const mission = tutorialSchema.parse(load("tutorials/solo-europa.json")) as TutorialConfig;
  const mode = gamemodeSchema.parse(load("gamemodes/solo-europa.json"));
  const arena = arenaSchema.parse(load("arenas/conamara.json"));
  const flown = mission.steps.filter((step) => !step.shot && !step.orbit);
  const waves = mission.steps.filter((step) => step.wave);
  const chase = mission.steps.find((step) => step.chase)!;
  const far = (a: { x: number; y?: number; z: number }, b: { x: number; y?: number; z: number }) =>
    Math.hypot(a.x - b.x, (a.y ?? 0) - (b.y ?? 0), a.z - b.z);

  it("comes after Mars on the menu", () => {
    const others = ["solo", "solo-mars"].map((id) => tutorialSchema.parse(load(`tutorials/${id}.json`)) as TutorialConfig);
    expect(campaignOf([mission, ...others]).map(({ id }) => id)).toEqual([...others.map(({ id }) => id), mission.id]);
  });

  it("is flown offline for no reward, on one life, in a mode that never ends itself", () => {
    expect(mission.gamemode).toBe(mode.id);
    expect(mode.launch).toBe("offline");
    expect(mode.rewards).toMatchObject({ win: 0, loss: 0, perKill: 0 });
    expect(mode.respawn.enabled).toBe(false);
    expect(mode.eliminationEndsMatch).toBe(false);
    const total = mission.anchors!.length + waves.reduce((sum, step) => sum + step.wave!.length, 0);
    expect((mode.winCondition as { count: number }).count).toBeGreaterThan(total);
  });

  it("opens above Europa, with time to read every line", () => {
    const opening = mission.steps.filter((step) => step.orbit);
    expect(opening.map((step) => step.orbit!.side)).toEqual(["europa", "conamara", "conamara"]);
    expect(mission.steps.slice(0, opening.length)).toEqual(opening);
    for (const step of mission.steps.filter((step) => step.shot ?? step.orbit)) {
      const length = step.condition.kind === "dwell" ? step.condition.seconds : 0;
      const lines = [{ atSec: 0, text: step.text }, ...(step.more ?? [])];
      lines.forEach((line, i) => expect((lines[i + 1]?.atSec ?? length) - line.atSec, line.text).toBeGreaterThan(line.text.length / 17));
    }
  });

  it("leaves time to win: the ring needs longer to cut through than a slow pilot needs to stop it", () => {
    const { from, perSec } = mission.clock!;
    expect(from / perSec).toBeGreaterThan(240);
  });

  it("only asks the watched pilot to go where the ring cannot see them", () => {
    for (const { id, condition } of mission.steps.filter((step) => step.watched))
      if (condition.kind === "reach") expect((condition.at.y ?? 0) + condition.radius, id).toBeLessThan(mission.gaze!.above);
  });

  it("has the pilot put out every eye, then the heart in the middle of the ring", () => {
    const { position, radius } = mission.ring!;
    const eyes = mission.anchors!.filter(({ form }) => form === "eye");
    expect(eyes).toHaveLength(3);
    for (const eye of eyes) expect(far(eye.position, position)).toBeCloseTo(radius, 0);
    expect(mission.anchors!.filter(({ form }) => form === "heart").map((heart) => heart.position)).toEqual([position]);
    const sent = flown.flatMap(({ condition }) => (condition.kind === "anchors-destroyed" ? [condition] : []));
    expect(sent.map(({ count }) => count)).toEqual([1, undefined]);
    for (const { anchors } of sent) expect([...anchors].sort()).toEqual(eyes.map(({ id }) => id).sort());
    expect(flown.some(({ condition }) => condition.kind === "anchor-destroyed" && condition.anchor === "heart")).toBe(true);
  });

  it("chases the pilot along a way that is open, from where they are put to where it ends", () => {
    const { route, headStart, speed } = chase.chase!;
    const { place } = mission.steps[mission.steps.indexOf(chase) - 1]!;
    const end = chase.condition as { at: { x: number; y: number; z: number }; radius: number };
    expect(Math.min(...route.map((point) => far(point, place!.at)))).toBeLessThan(25);
    expect(headStart).toBeGreaterThan(2 * speed);
    const props = new Map((arena.propPlacements ?? []).map(({ propId }) => [propId, propSchema.parse(load(`props/${propId.replace("prop.", "")}.json`))]));
    const solid = new StaticWorld(arena.propPlacements ?? [], (id) => props.get(id));
    let passed = Infinity;
    for (let i = 1; i < route.length; i++) {
      const [a, b] = [route[i - 1]!, route[i]!];
      for (let t = 0; t <= 1; t += 0.1) {
        const at = { x: a.x + (b.x - a.x) * t, y: a.y! + (b.y! - a.y!) * t, z: a.z + (b.z - a.z) * t };
        passed = Math.min(passed, far(at, end.at));
        expect(solid.sphereContact(at, 4), JSON.stringify(at)).toBeNull();
      }
    }
    expect(passed).toBeLessThan(end.radius);
  });

  it("sends nothing the player could own", () => {
    for (const id of new Set(waves.flatMap((step) => step.wave!.map((ship) => ship.ship))))
      expect(load(`ships/${id.replace("ship.", "")}.json`)).toMatchObject({ playable: false });
  });

  it("tells a thumb what to do wherever it tells a mouse", () => {
    for (const { hint, hintTouch } of flown) if (/shift|click|\bkey|press [a-z]\b/i.test(hint ?? "")) expect(hintTouch, hint).toBeTruthy();
  });
});
