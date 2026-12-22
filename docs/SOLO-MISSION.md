# Solo mission: Station 33

The **Solo** button in the menu. Aliens come out of a rift above a helium-3 reactor on the Moon, and
the player takes off from the launch bay to defend it. It runs offline, needs no account, and pays no
reward.

## How it fits together

A mission is a tutorial config with extra fields, so it is authored in JSON and played by the same
director as flight school.

| Piece | Where |
| --- | --- |
| Story, camera shots, waves, words | `content/tutorials/solo.json` |
| Rules: respawns on, never ends by itself | `content/gamemodes/solo.json` |
| How the raiders fly and shoot | `content/bots/raider.json` |
| Steps, waves, win and loss | `client/src/game/tutorial/TutorialDirector.ts` |
| Rift, reactor field, camera, end card | `client/src/game/solo/` (loaded only when a mission starts) |
| Rift and alarm sounds | `tools/sounds/build_sounds.py`, from the CC0 layers |

## Authoring

Fields a tutorial gains, checked by `shared/src/schemas/tutorial.ts`:

- `menu` gives it its own button among the game modes.
- `rift` is where the hole opens. `defend` is what the player loses if its `hull` runs out.
- `pilot.spawnPoint` pins the player to one launch pad.
- On a step, `shot` is a camera move from `from` to `to`. It needs a `dwell` condition, which is its length.
- `rift: "stir" | "open" | "shut"` cues the hole, and `sound` plays a file from `content/`.
- `arrivals` flies ships past the camera during a shot. They are only drawn; the real ones come from `wave`.
- `wave` spawns up to six attackers, out of the rift unless a ship has its own `at`. End it with the `wave-cleared` condition.

The simulation waits during the opening shots, and runs again from the first step without a `shot`.

## Difficulty

Raiders go for whatever is nearest, so the reactor is attacked with no scripting. The knobs are
`defend.hull`, each raider's `hull`, the wave sizes, and `fireDiscipline` and `aimErrorRad` in
`raider.json`. With the shipped numbers a rookie bot in the player's seat wins in two and a half to four
minutes with 45 to 70% of the reactor left, and a player who does nothing loses.
