# Arena kit

Models the Lunar Rift CTF map, its launch bays and props, and the hangar in the menu. One set of
panel textures and one builder, so everything looks like it came from the same shipyard. Light is
computed in Blender and stored in the models, so the game pays for none of it at run time.

```
python tools/arena-kit/textures.py                                   # panel, rock and ground textures (rarely)
blender -b --python tools/arena-kit/build.py -- rift hangar          # everything, or name one
npm run validate:terrain                                             # holes, walk-through walls, invisible walls
```

Needs Blender 5.2; the script uses its own Python and numpy.

| File | What it holds |
| --- | --- |
| `textures.py` | Draws `content/props/textures/kit/` from the CC0 scans in `tools/lunar-rift/textures-src` |
| `mesh.py` | The builder: boxes, lofts, tubes, light strips, collision, and the GLB + JSON writer |
| `props.py` | Launch bay and hall, flag dais, team pylon, reactor, and the loose props |
| `rift.py` | The map: canyon walls, tunnels, ground, bases |
| `layout.py` | Where everything stands, spawn points and bot routes; writes `content/arenas/lunar-rift.json` |
| `hangar.py` | The menu's hangar with its lift, and the reflection cube shot from inside it |
| `bake.py` | Lighting |
| `audit.ts` | The terrain gate |

Every prop is registered in `content/manifest.json`, so all of them appear in the Map Editor's browser.

- **Changed the map?** `shared/src/sim/goldenFingerprint.test.ts` pins a ten-bot match on it and will need recording again.
- **Changed the hangar's ambient light** (`RIG` in `HangarBay.ts`)? Bake the room again: `CUBE_GAIN` in `hangar.py` must match.
- **New ship with landing gear?** `tools/extract-landing-gear.py` cuts the legs out of a rigged source model into `content/ships/*_gear.glb`; name that file in the ship's `render.landingGear` and the hangar's lift rises to meet its feet.
