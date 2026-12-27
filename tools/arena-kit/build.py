"""Build Lunar Rift, Station 33, Valles Marineris, Conamara, the menu hangar and the carriers: models, baked light,
collision and the arena files.

    blender -b --python tools/arena-kit/build.py -- [rift] [station] [valles] [conamara] [platforms] [battles] [hangar] [carrier]

No names means all of them. A whole map is lit as one scene, so everything shades and bounces onto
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
import carrier
import conamara
import conamara_props
import hangar
import layout
import props
import rift
import station
import station_props
import valles
import valles_props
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


def build_platforms():
    """What the bases of the battle maps of Mars and Europa stand on. They serve under either sun, so they take baked shade only."""
    for slug, fn, label in (("launch-platform", props.launch_platform, "Launch Platform"), ("flag-tower", props.flag_tower, "Flag Tower")):
        m = fn()
        write_prop(slug, label, "structure", m, carrier.light(m), impact=10)


def station_scene():
    """Station 33 in one Blender scene: its ground objects, and every piece by name."""
    bake.reset()
    ground, hills = station.ground(), station.hills()
    objects = {ob.name.split(".")[1]: ob for ob in bake.add_mesh(ground, "site")}
    bake.add_mesh(hills, "hills")
    everything = Mesh()
    pieces = {slug: fn() for slug, (fn, _) in station_props.PIECES.items()}
    stands = list(pieces.values()) + [m for *_, m in station_props.bays()]
    gate = station_props.gate()
    gates = [Mesh().merge(gate, place(*at)) for at in layout.gates()]
    for m in stands + gates:
        bake.add_mesh(m, "piece")
        everything.lamps += m.lamps
    bake.lights(everything)
    return ground, hills, objects, pieces, (gate, gates[0])


def build_station(models=True, pictures=True, only=()):
    """The models with the arena file, and the painted ground: neither needs the other. `only` picks some."""
    picked = lambda slug: not only or slug in only
    t = time.time()
    clock = lambda what: print(f"BUILT {what} at {time.time() - t:.0f}s", flush=True)
    ground, hills, objects, pieces, (gate, gate_stood) = station_scene()
    clock("scene")
    if pictures:
        station.paint(objects, bake.engine_light, bake.SUN_DIR, only=only)
        clock("ground pictures")
    if not models:
        return
    for k, (_, chunk) in enumerate(station.chunks(ground) if picked("ground") else ()):
        write_prop(f"station-33-ground-{k}", f"Station 33 Ground {k}", "terrain", chunk, impact=10)
    if picked("hills"):
        write_prop("station-33-hills", "Station 33 Hills", "terrain", hills, bake.bake(hills, scene=False, samples=64))
    for slug, m in pieces.items():
        if picked(slug):
            write_prop(f"station-33-{slug}", f"Station 33 {station_props.PIECES[slug][1]}", "structure", m, bake.bake(m, scene=False, samples=128), impact=10)
    if picked("gate"):
        write_prop("repair-gate", "Repair Gate", "structure", gate, bake.bake(gate_stood, scene=False, samples=128), impact=8)
    clock("pieces")
    layout.write_station()
    clock("arena")


def country_scene(render, light, land, props_, gates):
    """Mars or Europa in one Blender scene, as `station_scene`."""
    bake.rig(render, light)
    bake.reset()
    ground, hills = land.ground(), land.hills()
    objects = {ob.name.split(".")[1]: ob for ob in bake.add_mesh(ground, "site")}
    bake.add_mesh(hills, "hills")
    everything = Mesh()
    pieces = props_.pieces()
    gate = station_props.gate()
    for m in [*pieces.values(), *(Mesh().merge(gate, place(*at)) for at in gates)]:
        bake.add_mesh(m, "piece")
        everything.lamps += m.lamps
    bake.lights(everything)
    return ground, hills, objects, pieces


COUNTRIES = {"valles": ("Valles Marineris", valles, valles_props, layout.VALLES_RENDER, layout.VALLES_LIGHT, layout.valles_gates, layout.write_valles),
             "conamara": ("Conamara", conamara, conamara_props, layout.CONAMARA_RENDER, layout.CONAMARA_LIGHT, layout.conamara_gates, layout.write_conamara)}


def build_country(site, models=True, pictures=True, only=()):
    """As `build_station`. The repair gates are the station's."""
    label, land, props_, render, light, gates, write = COUNTRIES[site]
    picked = lambda slug: not only or slug in only
    t = time.time()
    clock = lambda what: print(f"BUILT {what} at {time.time() - t:.0f}s", flush=True)
    ground, hills, objects, pieces = country_scene(render, light, land, props_, gates())
    clock("scene")
    if pictures:
        station.paint(objects, bake.engine_light, bake.SUN_DIR, only=only, pictures=land.PICTURES, dust=land.dust, site=site, shine=getattr(land, "shine", None))
        clock("ground pictures")
    if not models:
        return
    for k, (_, chunk) in enumerate(land.chunks(ground) if picked("ground") else ()):
        write_prop(f"{site}-ground-{k}", f"{label} Ground {k}", "terrain", chunk, impact=10)
    if picked("hills"):
        write_prop(f"{site}-hills", f"{label} Beyond", "terrain", hills, bake.bake(hills, scene=False, samples=64))
    for slug, m in pieces.items():
        if picked(slug):
            write_prop(f"{site}-{slug}", f"{label} {props_.PIECES[slug][1]}", "structure", m, bake.bake(m, scene=False, samples=96), impact=10)
    clock("pieces")
    write()
    clock("arena")


if __name__ == "__main__":
    targets = {"rift": build_rift, "station": build_station, "station-models": lambda *only: build_station(pictures=False, only=only), "station-pictures": lambda *only: build_station(models=False, only=only),
               **{site: lambda site=site: build_country(site) for site in COUNTRIES},
               **{f"{site}-models": lambda *only, site=site: build_country(site, pictures=False, only=only) for site in COUNTRIES},
               **{f"{site}-pictures": lambda *only, site=site: build_country(site, models=False, only=only) for site in COUNTRIES},
               "platforms": build_platforms, "battles": layout.write_battles, "hangar": hangar.build, "carrier": lambda *teams: [carrier.write(team) for team in teams or TEAMS]}
    wanted = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    for target in wanted or ("rift", "station", *COUNTRIES, "platforms", "battles", "hangar", "carrier"):
        name, _, some = target.partition("=")
        targets[name](*some.split(",") if some else ())
