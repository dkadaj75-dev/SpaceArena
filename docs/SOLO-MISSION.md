# Solo missions

The **Solo** page of the menu, in the order of `menu.order`. They run offline, need no account, pay no reward, and are
flown alone and on one life. After a win the end card offers the next one.

1. **Station 33** (`tutorials/solo.json`). Aliens come out of a rift above a helium-3 reactor on the Moon, and the
   player takes off from the launch bay to defend it. It begins with a film above the Moon: how far people have got,
   and what they have started to hear. Then two acts: a few weak raiders to learn on, then the rift widens and the
   gunship comes through.
2. **Coprates Deep** (`tutorials/solo-mars.json`). Nine days later, on the floor of Valles Marineris on Mars. A rift is
   already open over a town, held there by three anchors. The player flies in, takes the anchors down one at a time,
   turns back in between to save the town's air plant, and finds the last anchor guarded by a second gunship. The film
   goes from the globe to the canyon to the towns going dark.
3. **Conamara** (`tutorials/solo-europa.json`). Two weeks after Mars, on Europa, a moon of Jupiter. A ring of alien
   blades hangs under a rift and cuts through the ice over a city. Above the ice it sees and burns whatever flies, so
   the player goes in low, through a crack, puts out its three eyes while the ice runs out, and then breaks its heart.
   It falls, the ice breaks up, and they have to outfly the break back down the crack. The film goes from the white moon
   to the ice of Conamara, and to the hour when what lives in the ocean below stopped calling.

## How it fits together

A mission is a tutorial config with extra fields, so it is authored in JSON and played by the same
director as flight school.

| Piece | Where |
| --- | --- |
| Story, camera shots, waves, words | `content/tutorials/solo.json`, `solo-mars.json`, `solo-europa.json` |
| Rules: no respawn, never ends by itself | `content/gamemodes/solo.json`, `solo-mars.json`, `solo-europa.json` |
| The station itself | `content/arenas/station-33.json`, built by `tools/arena-kit` (`station.py`, `station_props.py`) |
| The canyon and the town | `content/arenas/valles-marineris.json`, built by `tools/arena-kit` (`valles.py`, `valles_props.py`); its sky by `tools/moon-kit/canyon.py` |
| The ice, the crack, the pit and the gate | `content/arenas/conamara.json`, built by `tools/arena-kit` (`conamara.py`, `conamara_props.py`); its sky by `tools/moon-kit` (`europa_sky.py`, `jupiter.py`) |
| The enemies' hulls, which no player can fly | `content/ships/raider.json`, `content/ships/gunship.json` |
| How they fly and shoot | `content/bots/raider.json`, `gunship.json`; on Mars also `raider-siege.json` (after the plant) and `gunship-guard.json` (after the pilot), which guards the ring on Europa too |
| Steps, waves, win and loss | `client/src/game/tutorial/TutorialDirector.ts` |
| The ship on its landing gear, and lifting off | `client/src/game/solo/Takeoff.ts` |
| An anchor: its blades, core and beam, and how it comes down | `client/src/game/solo/Anchor.ts` |
| The ring over the ice: its blades, eyes, heart and beam, and its fall | `client/src/game/solo/Ring.ts` |
| Breaking ice, steam, and the light under the ice | `client/src/game/solo/Ice.ts` |
| Rift, reactor field, camera, end card | `client/src/game/solo/` (loaded only when a mission starts) |
| The Moon, Mars and Europa in the openings | `client/src/game/solo/OrbitView.ts`, with pictures made by `tools/moon-kit` |
| Rift, alarm, lift-off, anchor, ring and ice sounds, the openings' scores | `tools/sounds/build_sounds.py`, from the CC0 layers |

## Authoring

Fields a tutorial gains, checked by `shared/src/schemas/tutorial.ts`:

- `menu` gives it its own button on the Solo page. `loading` is what the loading screen says, `score` which of the
  theme's `music.screens` plays under its opening.
- `rift` is where the hole opens. `defend` is what the player loses if its `hull` runs out.
  `rift.open` has it there from the start, `rift.gloom` is how much of the sunlight it takes, and `defend.lostTitle` heads
  the end card if the player fails.
- `anchors` stand on the ground, each tied to the rift by a beam. A step that ends with `anchor-destroyed` sends the
  player to one: it is a target from then on, with a gold marker on it and its hull in the bar at the top.
  An anchor with a `form` of `eye` or `heart` hangs in the air instead, as part of the `ring`. A step that ends with
  `anchors-destroyed` sends the player to several, in any order: `count` of them, or all.
- `ring` hangs the ring of blades under the rift, with its beam on `cutsAt`. A step's `ring: "open"` lays its heart open
  and `ring: "fall"` brings it down.
- `clock` is something that runs out while the pilot flies, shown in the bar on the left in its own `unit`: `from` at first and
  `perSec` less every second. Each of the `anchors` that is destroyed slows it, and with none left it stops. At nothing the
  mission has failed.
- `gaze` is what a pilot risks who flies higher than `above`, in the steps that are `watched`: `warning` for `graceSec`,
  and then `damage` every `everySec`.
- `vents` steam the whole time.
- `goal: "defend"` on a step puts the gold marker on what is defended.
- `pilot.spawnPoint` pins the player to one launch pad. `pilot.lostText` is what the end card says when they are shot down.
- On a step, `shot` is a camera move from `from` to `to`. It needs a `dwell` condition, which is its length.
- `shot.fov` and `fovTo` are the lens, in degrees from top to bottom. Around 30 is a close-up.
- `orbit` is a shot too, but from high above the Moon, Mars or Europa: `from`, `to`, `lookAt` and `lookTo` are `lon`, `lat` and `km`
  above the ground. `side` picks the pictures, `up: "horizon"` keeps the skyline level, `flickerSec` cuts the lights
  on the ground for a moment, and `glint` puts a light where there should be none.
- `speaker` is who says the line. Leave it out for the `instructor`; leave it empty for a narrator, who has no name.
- During any film, `more` holds the lines that come later in it and `cards` the facts beside the picture, each with
  its `atSec`.
- `takeoff` puts the pilot's ship in the picture, on its pad in the bay. `rise` goes from standing on the deck (0) to
  hanging over the pad (1), and `gear` from legs down (0) to legs stowed (1), each as the shot begins and as it ends.
  A takeoff over several shots starts each one where the last one stopped.
- `flyIn` is for a pilot who starts in the air: during a shot the ship is on its way to its spawn point, `behind` it and
  `above` it by so much as the shot begins and as it ends. With `ride` the camera flies beside it.
- `away` belongs on the step after the last `takeoff` or `flyIn`, with the `launched` condition. The ship leaves by itself, and
  the camera falls in behind it and hands over to the pilot without a cut.
- `rift: "stir" | "open" | "swell" | "shut"` cues the hole, and `sound` plays a file from `content/`.
- `arrivals` flies ships out of the rift during a shot. They are only drawn; the real ones come from `wave`.
  They pass the camera unless `to` says where they are headed, `sec` is how long they take, and `headStart`
  is how far along the first one already is when the shot begins.
- `signal` stands a beam of light up out of the ground, from that step on.
- `place` puts the pilot's ship somewhere else behind the back of a shot, and `clear` takes away whatever still flies
  against them. Both happen as well for a player who skips the shot.
- `deepLight` is a great light that passes under the ground during a shot.
- `chase` has something come up behind the pilot along `route`, from `headStart` behind them and at `speed`, never more
  than `leash` behind. It builds up its speed over the first four seconds. If it catches them the mission has failed. It needs a `reach`
  condition, which is where it ends.
- The `reach` condition is met within `radius` of `at`, and the gold marker shows the way there. With a `wave` in the same
  step, a `wave-cleared` step after it is left out if the pilot has already shot everything down.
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

The films' music is the theme's `opening`, `opening-mars` and `opening-europa` tracks. Each is written to the cuts and to the moments in
`flickerSec`, so a change to the lengths of those steps needs the same change in `opening()`, `opening_mars()` or
`opening_europa()` in `tools/sounds/build_sounds.py`.

The sound of the lift-off is cut to the lengths of `wheels-up` and `lift-off`, in `lift_off()` in the same file.

## Haze

`render.haze` in an arena gives it air: the ground, the buildings and the ships fade into `color` with distance, about
two thirds of the way at `reach`. Nothing that glows does. `client/src/core/haze.ts` is all of it.

## A planet and stars in the sky

A panorama goes soft when a camera zooms in on it, so an arena can hang two things in front of it:
`render.skyDisc`, a picture of a planet or a moon, and `render.skyStars`, stars drawn as points, of which the `named` ones
stand where they are told. The drawing is in `client/src/core/skyDisc.ts`. Over Conamara these are Jupiter, the sun, and the
Earth and the Moon, as far from the sun as they ever get from there.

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

On Mars there are two more: `hull` of each anchor, and `hull` of the gunship in the last wave, which comes with less
than a whole one. The pilot's ship there has better modules than on the Moon (`pilot.fitting`).

On Europa they are `clock.perSec` with the hulls of the eyes and the heart, `gaze`, and the `speed`, `headStart` and
`leash` of the `chase`. The numbers of the chase follow from the ship: the interceptor cruises at 31 units a second and
boosts at 53, and the ice comes on at 27.

The pilot has one life: the game mode turns respawning off, and being shot down ends the mission.

With the shipped numbers a rookie bot in the player's seat wins five times out of six. On the Moon that takes it about
two minutes of flying, with 50 to 60% of the reactor and 15 to 65% of its hull left. On Mars it takes about three, with
10 to 50% of its hull, given the repairs a player finds at the gates. On Europa a rookie bot wins seven times out of nine,
with more than half of the ice left. A player who does nothing loses on the Moon and on
Europa; on Mars, where the anchors have to be destroyed, they get nowhere.
