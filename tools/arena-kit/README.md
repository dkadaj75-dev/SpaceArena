# Arena kit

Models the Lunar Rift CTF map, Station 33, Valles Marineris and Conamara for the Solo missions, their launch bays and props, the
hangar in the menu and the carriers of Team Deathmatch. One set of panel textures and one builder, so everything looks like it came from the same shipyard. Light is
computed in Blender and stored in the models, so the game pays for none of it at run time.

```
python tools/arena-kit/textures.py                                   # panel, rock and ground textures (rarely)
blender -b --python tools/arena-kit/build.py -- rift station valles conamara hangar carrier platforms battles  # everything, or name one
npm run validate:terrain                                             # holes, walk-through walls, invisible walls
```

Needs Blender 5.2; the script uses its own Python and numpy. `station-models` and `station-pictures` build the
two halves of Station 33 on their own, and `station-models=solar,rocks` only those models. `valles` and `conamara` have the same (`valles-models`, `conamara-pictures` and so on). If something else is using the graphics card, set `ARENA_KIT_CPU=5` to
bake on that many processor threads instead.

| File | What it holds |
| --- | --- |
| `textures.py` | Draws `content/props/textures/kit/` from the CC0 scans in `tools/lunar-rift/textures-src` |
| `mesh.py` | The builder: boxes, lofts, tubes, light strips, collision, and the GLB + JSON writer |
| `props.py` | Launch bay and hall, flag dais, team pylon, reactor, and the loose props |
| `rift.py` | The map: canyon walls, tunnels, ground, bases |
| `station.py` | Station 33's ground: craters, mined rows, roads, hills, and the pictures painted on it |
| `station_props.py` | Station 33's buildings and machines, and the repair gate |
| `valles.py` | The Mars map: canyon walls, steps, craters, the pit, roads, and the pictures painted on it |
| `valles_props.py` | The town, its air plant and machines on Mars |
| `conamara.py` | The Europa map: the ice and its ridges, the crack, the pit, the pad, and the pictures painted on it |
| `conamara_props.py` | The gate over the shaft, the amber lights and the machines on the ice |
| `layout.py` | Where everything stands, spawn points and bot routes; writes `content/arenas/lunar-rift.json`, `station-33.json`, `valles-marineris.json` and `conamara.json`, and, for the `battles` target, the team maps over Mars and Europa: `*-bastion.json` (Capture the Flag, on the `platforms` target's launch platforms and flag towers) and `*-skies.json` (Team Deathmatch, with the carriers) |
| `hangar.py` | The menu's hangar with its lift, and the reflection cube shot from inside it |
| `carrier.py` | A team's carrier: hull, engines and the hangar its pilots launch from |
| `bake.py` | Lighting |
| `audit.ts` | The terrain gate |

Lunar Rift is a walled canyon, so its light is stored on its vertices. Station 33 lies open under the sky, where
that would show, so its ground wears two large pictures with the sunlight, shadows and lamplight painted in:
`yard` for the middle, `rim` for the rest. The maps of Mars and Europa have the same, `west` and `east`.

Every prop is registered in `content/manifest.json`, so all of them appear in the Map Editor's browser.

- **Changed the map?** `shared/src/sim/goldenFingerprint.test.ts` pins a ten-bot match on it and will need recording again.
- **Changed the hangar's ambient light** (`RIG` in `HangarBay.ts`)? Bake the room again: `CUBE_GAIN` in `hangar.py` must match.
- **New ship with landing gear?** `tools/extract-landing-gear.py` cuts the legs out of a rigged source model into `content/ships/*_gear.glb`; name that file in the ship's `render.landingGear` and the hangar's lift rises to meet its feet.
