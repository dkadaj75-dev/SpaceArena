"""Build Lunar Rift and the menu hangar: models, baked light, collision and the arena file.

    blender -b --python tools/arena-kit/build.py -- [rift] [hangar]

No names means both. The whole map is lit as one scene, so everything shades and bounces onto
everything else, and is then written out as terrain chunks and props. Run
textures.py first if content/props/textures/kit is missing.
"""
import os
import sys
import time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np

import bake
import hangar
import layout
import props
import rift
from mesh import Mesh, place, write_prop

TEAMS = ("blue", "red")
TEAM_PIECES = {"launch-bay": (props.launch_bay, "Launch Bay", 0), "launch-hall": (props.launch_hall, "Launch Hall", 10),
               "flag-dais": (props.flag_dais, "Flag Dais", 0), "team-pylon": (props.pylon, "Team Pylon", 10)}
LOOSE = {"cargo-stack": (props.cargo, "Cargo Stack"), "coolant-tanks": (props.tanks, "Coolant Tanks"),
         "field-generator": (props.generator, "Field Generator"), "relay-mast": (props.mast, "Relay Mast")}


def scene():
    """Terrain and props, all in the world, in one Blender scene."""
    terrain, _ = rift.build()
    kit = {f"{k}-{team}": fn(team) for k, (fn, _, _) in TEAM_PIECES.items() for team in TEAMS}
    kit["lunar-rift-he3-plant"] = props.reactor()
    stood = {}
    bake.reset()
    bake.add_mesh(terrain, "terrain")
    everything = Mesh()
    everything.lamps += terrain.lamps
    for slug, x, y, z, yaw in layout.pieces():
        m = Mesh()
        m.merge(kit[slug], place(x, y, z, yaw))
        bake.add_mesh(m, slug)
        everything.lamps += m.lamps
        if slug not in stood or x == 0:        # lit where its middle copy stands
            stood[slug] = m
    bake.lights(everything)
    return terrain, kit, stood


def build_rift():
    t = time.time()
    clock = lambda what: print(f"BUILT {what} at {time.time() - t:.0f}s", flush=True)
    terrain, kit, stood = scene()
    clock("scene")
    light = rift.weather(terrain, bake.bake(terrain, scene=False, samples=128))
    clock("terrain light")
    size = 2 * rift.EXT / 4
    for k, chunk in enumerate(rift.split(terrain)):
        shift = np.array([-rift.EXT + (k % 4 + 0.5) * size, 0, -rift.EXT + (k // 4 + 0.5) * size])
        lit = {mat: light[mat][used] for mat, used in chunk.source.items()}
        chunk.parts = {mat: [(p - shift, n, uv, tri) for p, n, uv, tri in v] for mat, v in chunk.parts.items()}
        chunk.solid = [(p - shift, tri) for p, tri in chunk.solid]
        write_prop(f"lunar-rift-chunk-{k}", f"Lunar Rift Terrain {k}", "terrain", chunk, lit, impact=10)
    clock("terrain")
    for slug, m in kit.items():
        name, team = slug.rsplit("-", 1)
        label, impact = (f"{TEAM_PIECES[name][1]} ({team})", TEAM_PIECES[name][2]) if name in TEAM_PIECES else ("Lunar Rift Helium-3 Reactor", 12)
        write_prop(slug, label, "structure", m, bake.bake(stood[slug], scene=False), impact=impact)
    clock("props")
    # The yard pieces are part of the terrain above; these copies are for the map editor.
    for slug, (fn, label) in LOOSE.items():
        m = fn()
        write_prop(slug, label, "structure", m, bake.bake(m), impact=10)
    layout.write()
    clock("arena")


if __name__ == "__main__":
    targets = {"rift": build_rift, "hangar": hangar.build}
    wanted = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    for name in wanted or targets:
        targets[name]()
