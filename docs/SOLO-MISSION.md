# Solo mission: Station 33

The **Solo** button in the menu. Aliens come out of a rift above a helium-3 reactor on the Moon, and
the player takes off from the launch bay to defend it, alone and on one life. It runs offline, needs no
account, and pays no reward.

It begins with a film above the Moon: how far people have got, and what they have started to hear. Then it plays in
two acts: a few weak raiders to learn on, then the rift widens and the gunship comes through.

## How it fits together

A mission is a tutorial config with extra fields, so it is authored in JSON and played by the same
director as flight school.

| Piece | Where |
| --- | --- |
| Story, camera shots, waves, words | `content/tutorials/solo.json` |
| Rules: no respawn, never ends by itself | `content/gamemodes/solo.json` |
| The station itself | `content/arenas/station-33.json`, built by `tools/arena-kit` (`station.py`, `station_props.py`) |
| The enemies' hulls, which no player can fly | `content/ships/raider.json`, `content/ships/gunship.json` |
| How they fly and shoot | `content/bots/raider.json`, `content/bots/gunship.json` |
| Steps, waves, win and loss | `client/src/game/tutorial/TutorialDirector.ts` |
| The ship on its landing gear, and lifting off | `client/src/game/solo/Takeoff.ts` |
| Rift, reactor field, camera, end card | `client/src/game/solo/` (loaded only when a mission starts) |
| The Moon in the opening | `client/src/game/solo/MoonView.ts`, with pictures made by `tools/moon-kit` |
| Rift, alarm and lift-off sounds, the opening's score | `tools/sounds/build_sounds.py`, from the CC0 layers |

## Authoring

Fields a tutorial gains, checked by `shared/src/schemas/tutorial.ts`:

- `menu` gives it its own button among the game modes.
- `rift` is where the hole opens. `defend` is what the player loses if its `hull` runs out.
- `pilot.spawnPoint` pins the player to one launch pad. `pilot.lostText` is what the end card says when they are shot down.
- On a step, `shot` is a camera move from `from` to `to`. It needs a `dwell` condition, which is its length.
- `shot.fov` and `fovTo` are the lens, in degrees from top to bottom. Around 30 is a close-up.
- `orbit` is a shot too, but from high above the Moon: `from`, `to`, `lookAt` and `lookTo` are `lon`, `lat` and `km`
  above the ground. `side` picks the pictures, `up: "horizon"` keeps the skyline level, `flickerSec` cuts the lights
  on the ground for a moment, and `glint` puts a light where there should be none.
- `speaker` is who says the line. Leave it out for the `instructor`; leave it empty for a narrator, who has no name.
- During any film, `more` holds the lines that come later in it and `cards` the facts beside the picture, each with
  its `atSec`.
- `takeoff` puts the pilot's ship in the picture, on its pad in the bay. `rise` goes from standing on the deck (0) to
  hanging over the pad (1), and `gear` from legs down (0) to legs stowed (1), each as the shot begins and as it ends.
  A takeoff over several shots starts each one where the last one stopped.
- `away` belongs on the step after the last `takeoff`, with the `launched` condition. The ship leaves by itself, and
  the camera falls in behind it and hands over to the pilot without a cut.
- `rift: "stir" | "open" | "swell" | "shut"` cues the hole, and `sound` plays a file from `content/`.
- `arrivals` flies ships out of the rift during a shot. They are only drawn; the real ones come from `wave`.
  They pass the camera unless `to` says where they are headed, `sec` is how long they take, and `headStart`
  is how far along the first one already is when the shot begins.
- `shot.ride` fixes the camera to the first arrival, for close-ups. The shot's points are then in the ship's own
  axes: `z` towards its nose, `y` up, `x` to its right.
- `wave` spawns up to six attackers, out of the rift unless a ship has its own `at`. End it with the
  `wave-cleared` condition, or give one of them the role `boss` and end it with `kill` on `boss`. Whatever is
  left when the boss dies goes down after it.

The simulation waits during a shot, unless nothing but shots come after it. A shot in the middle of the fight
gives the pilot the ship back exactly where it was.

The match's own countdown is the exception. It runs out under the end of the last `takeoff` shot, so the ship leaves
just as the shot is over. A player who skips the film still has that countdown to sit out, and sees the end of the
lift-off in the meantime.

Trying again after a loss starts at the station, not at the film. If the pictures do not arrive within twelve
seconds, or the device cannot draw them, the mission starts at the station as well.

The film's music is the theme's `opening` track. It is written to the cuts and to the moments in `flickerSec`, so
a change to the lengths of those steps needs the same change in `opening()` in `tools/sounds/build_sounds.py`.

The sound of the lift-off is cut to the lengths of `wheels-up` and `lift-off`, in `lift_off()` in the same file.

## Repair gates

An arena can list `repairGates` (`shared/src/schemas/arena.ts`), and they work in every mode, online included.
A damaged ship that flies through one gets `heal` hull back over `overSec`, and the gate is then dark for
`cooldownSec`. `team` 0 serves anyone. A gate only has an effect and a radar mark: stand a `prop.repair-gate` in
the same place for the hardware around it. The rules are in `shared/src/sim/systems/RepairSystem.ts`.

## Difficulty

The enemies fly their own hulls, `ship.raider` and `ship.gunship`, which no player can own (`playable: false`).
Their strength is therefore theirs alone: changing it never touches multiplayer. The knobs are

- `hull` in `content/ships/raider.json` and `gunship.json`, and `combat.damageOutput` for how hard they hit;
- `aimErrorRad`, `decisionIntervalMs` and the throttle bands in `content/bots/raider.json`;
- `siegeSec` and `lashOutSec` in `content/bots/gunship.json`: how long the big one works on the reactor, and
  how long it turns on whoever has been shooting it;
- `defend.hull` and the size of each `wave` in the mission.

The pilot has one life: the game mode turns respawning off, and being shot down ends the mission.

With the shipped numbers a rookie bot in the player's seat wins in about two minutes of flying, with 50 to 60%
of the reactor and 25 to 65% of its hull left. A player who does nothing loses.
