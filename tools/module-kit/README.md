# Module kit

Builds the 3D modules that go on the ships' hardpoints, and the picture of each one for its card in the
hangar. Every hull has its own version of every module, so a Mk I shield does the same thing everywhere but
looks as if it left the same yard as the ship it is on.

```
blender -b --factory-startup --python-exit-code 1 --python tools/module-kit/build.py --                       # everything
blender -b --factory-startup --python-exit-code 1 --python tools/module-kit/build.py -- talon                 # one style
blender -b --factory-startup --python-exit-code 1 --python tools/module-kit/build.py -- talon only=laser      # modules whose name starts so
blender -b --factory-startup --python-exit-code 1 --python tools/module-kit/build.py -- talon models=only     # leave the pictures
blender -b --factory-startup --python-exit-code 1 --python tools/module-kit/build.py -- talon sheet=C:/tmp/look.png  # just look, change nothing
npm run validate:content                                                                                      # every file is there
```

Needs Blender 5.2; the scripts use its own Python and numpy. With `sheet=`, `view=x,y,z` moves the camera,
`far=1` shows the distant version, and `size=420x320 cols=4` lays the page out. `cycles=1` renders the pictures on the
processor, for a machine without a graphics card.

| File | What it holds |
| --- | --- |
| `styles.py` | The four styles: which patches of its own hull's texture each one is cut from |
| `human.py`, `piercer.py`, `alien.py` | The modules themselves, one function per family, in each yard's language |
| `shapes.py` | The builder: boxes, lofts, turned parts, bevels, baked shade, and fitting a face to a patch |
| `build.py` | The list of modules, the GLB writer, and the photo studio |

It writes `content/modules/models/<style>/<module>.glb` and `content/modules/pictures/<style>/<module>.webp`.

## How a module gets its ship's skin

A module carries no texture. Its faces point into the hull's own 2048 px sheet, and in the game they wear the
hull's own materials. So it matches the ship by construction, repaints with it, and costs no extra download or
graphics memory. Only the lights are its own, painted on their points in the colour of what the module does.

Each model has a `base` that is bolted down, a `head` that turns to face its target about its own origin, a plain
`far` version, and its muzzles, where shots leave.

## In the content files

- A ship names its style: `render.moduleStyle`. `gunship` has none: its weapons are part of its own model.
- A module names its files once for all ships, with the style left open: `modules/models/{style}/laser-mk1.glb`.
- An engine is drawn around every nozzle in the ship's `render.exhaust`, scaled to that nozzle. Its kit unit is the
  nozzle's radius, with the exit at z 0 and the flame going to -z. `render.flame` makes the hull's own flame longer,
  brighter, or more knotted; the colours stay the hull's, or its paint's.
- Other modules that sit inside the hull have no `render` and are drawn nowhere.
- An empty hardpoint shows the style's `empty.glb`, a cover plate.

## A new ship, or a new module

- **New hull:** if its model has guns built in, take them off with `python tools/ship-kit/bare.py <hull>` (list the
  boxes they sit in there first), so what is fitted is what is seen. Add a style in `styles.py` with patches picked
  from the hull's sheet, look at it with `sheet=`, build it, and name it in the ship's JSON. Where each module
  stands, which way it faces and how large it is are the ship's sockets, set in the Ship Manager.
- **New module:** add it to `CATALOGUE` in `build.py` with its family and mark, build it for every style, and name the
  files in the module's JSON.
