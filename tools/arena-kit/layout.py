"""The arena files: what stands where, and the routes bots fly.

Everything in Lunar Rift is authored for the south (blue) half and emitted with its twin under
a half turn, so neither side can be given an edge by accident.
"""
import json
import os

import numpy as np

import rift
import station
import station_props
import conamara
import conamara_props
import valles
import valles_props
from mesh import save

ARENAS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "content", "arenas")
ARENA = os.path.join(ARENAS, "lunar-rift.json")
BAY_X, BAY_Z, DECK = (-52, -26, 0, 26, 52), -310, 5.2
CRUISE = 3.0                                  # nav height over the floor


def height(x, z):
    return float(rift.ground(np.array(float(x)), np.array(float(z))))


def pieces():
    """(slug, x, y, z, yaw) of every placed prop, blue half then red."""
    south = [("launch-bay-blue", x, DECK, BAY_Z, 0.0) for x in BAY_X]
    south += [("launch-hall-blue", 0, DECK, BAY_Z, 0.0), ("flag-dais-blue", 0, 4.35, -255, 0.0)]
    for x, z in ((-30, -166), (30, -166), (-84, -214), (84, -214)):
        x, z = rift.clear_spot(x, z, 4.5, 5.5)
        south.append(("team-pylon-blue", x, height(x, z), z, 0.0))
    north = [(s.replace("-blue", "-red"), -x, y, -z, np.pi) for s, x, y, z, _ in south]
    return south + north + [("lunar-rift-he3-plant", 0, height(0, 0) + 0.35, 0, 0.0)]


def write():
    with open(ARENA, encoding="utf-8") as f:
        arena = json.load(f)
    r = lambda v: round(float(v) + 0.0, 6)
    at = lambda x, y, z: {"x": r(x), "z": r(z), "y": r(y)}
    size = 2 * rift.EXT / 4
    placed = [{"propId": f"prop.lunar-rift-chunk-{k}", "position": at(-rift.EXT + (k % 4 + 0.5) * size, 0, -rift.EXT + (k // 4 + 0.5) * size), "locked": True}
              for k in range(16)]
    for slug, x, y, z, yaw in pieces():
        p = {"propId": f"prop.{slug}", "position": at(x, y, z)}
        if yaw:
            p["rotation"] = {"y": r(yaw)}
        placed.append(p)
    arena["propPlacements"] = placed
    for node in arena["navGraph"]["nodes"]:
        p = node["position"]
        if node["id"] == "nav-crater-mid":
            continue                           # the hub, over the reactor
        p["y"] = r(rift.BORE_Y - 1 if "tunnel" in node["id"] else height(p["x"], p["z"]) + CRUISE)
    save(ARENA, arena)
    print(f"ARENA {len(placed)} placements")


# ---- Station 33 ---------------------------------------------------------------------
def gates():
    """(x, y, z, yaw) of each repair gate: the middle of its ring."""
    return [(x, float(station.height(x, z)) + up, z, yaw) for x, up, z, yaw in station_props.GATES]


def write_station():
    """Everything but the gates and bays is already where it belongs, so it is placed at the origin."""
    r = lambda v: round(float(v) + 0.0, 4)
    at = lambda x, y, z: {"x": r(x), "y": r(y), "z": r(z)}
    path = os.path.join(ARENAS, "station-33.json")
    with open(ARENA, encoding="utf-8") as f:
        rift_arena = json.load(f)
    placed = [{"propId": f"prop.station-33-ground-{k}", "position": at(*shift), "locked": True} for k, (shift, _) in enumerate(station.chunks(station.ground()))]
    placed += [{"propId": f"prop.station-33-{slug}", "position": at(0, 0, 0), "locked": True} for slug in ["hills", *station_props.PIECES]]
    placed += [{"propId": f"prop.{slug}", "position": at(x, y, z)} for slug, x, y, z, _, _ in station_props.bays()]
    placed += [{"propId": "prop.repair-gate", "position": at(x, y, z), "rotation": {"y": r(yaw)}} for x, y, z, yaw in gates()]
    clear = lambda x, z, up: at(x, max(station.height(x + a, z + b) for a in (-8, 0, 8) for b in (-8, 0, 8)) + up, z)
    ring = [(np.cos(a) * 118, np.sin(a) * 118) for a in np.linspace(0, 2 * np.pi, 10, endpoint=False) + 0.3]
    nodes = [{"id": f"nav-ring-{k}", "position": clear(x, z, 26)} for k, (x, z) in enumerate(ring)]
    nodes += [{"id": "nav-over-reactor", "position": at(0, 46, 0), "hub": True}, {"id": "nav-lane", "position": at(0, 22, -112)}, {"id": "nav-bays", "position": at(0, 14, -176)}]
    links = [[f"nav-ring-{k}", f"nav-ring-{(k + 1) % 10}"] for k in range(10)] + [[f"nav-ring-{k}", "nav-over-reactor"] for k in range(10)]
    links += [["nav-over-reactor", "nav-lane"], ["nav-lane", "nav-bays"]]
    size = 2 * station.HALF
    save(path, {
        "id": "arena.station-33", "type": "arena", "version": 1, "name": "Station 33",
        "bounds": {"shape": "box", "width": size, "height": size, "floorY": -24, "ceilingY": 130},
        "asteroidPlacements": [], "propPlacements": placed, "navGraph": {"nodes": nodes, "links": links},
        "spawnPoints": [
            *({"id": f"sp-blue-{k + 1}", "team": 0, "position": at(x, station.DECK + 2.8, station.BAY_Z), "heading": 1.570796} for k, x in enumerate((0, -26, 26))),
            {"id": "sp-red-1", "team": 1, "position": at(0, 70, 120), "heading": -1.570796},
        ],
        "spawnLaunch": True,
        "repairGates": [{"id": f"repair-{k + 1}", "position": at(x, y, z), "radius": station_props.GATE, "heading": r(np.pi / 2 - yaw), "heal": 90, "overSec": 1.5, "cooldownSec": 20, "team": 0}
                        for k, (x, y, z, yaw) in enumerate(gates())],
        "lighting": rift_arena["lighting"], "render": rift_arena["render"],
    })
    print(f"ARENA station-33: {len(placed)} placements")


# ---- Valles Marineris ------------------------------------------------------------------
def valles_gates():
    return [(x, float(valles.height(x, z)) + up, z, yaw) for x, up, z, yaw in valles_props.GATES]


# A low sun, and a sky that throws back its own colour from every side. The kit bakes with these.
VALLES_LIGHT = {"ambientColor": "#c9a78c", "ambientIntensity": 0.42, "groundBounceColor": "#754f38", "directionalIntensity": 1.7}
VALLES_RENDER = {
    "skybox": {"texture": "skyboxes/valles-marineris.webp", "intensity": 0.95, "tint": "#ffffff",
               "sun": {"dir": list(valles.SUN), "color": "#ffe4c8", "intensity": 1.7}},
    "haze": {"color": "#b08a66", "reach": 760},
}


def _country(site, land, props_, gates):
    """What the maps of Mars and Europa have in common: every piece where it belongs, and the gates."""
    r = lambda v: round(float(v) + 0.0, 4)
    at = lambda x, y, z: {"x": r(x), "y": r(y), "z": r(z)}
    with open(ARENA, encoding="utf-8") as f:
        shield = json.load(f)["render"]["boundaryShield"]
    placed = [{"propId": f"prop.{site}-ground-{k}", "position": at(*shift), "locked": True} for k, (shift, _) in enumerate(land.chunks(land.ground()))]
    placed += [{"propId": f"prop.{site}-{slug}", "position": at(0, 0, 0), "locked": True} for slug in ["hills", *props_.PIECES]]
    placed += [{"propId": "prop.repair-gate", "position": at(x, y, z), "rotation": {"y": r(yaw)}} for x, y, z, yaw in gates]
    repair = [{"id": f"repair-{k + 1}", "position": at(x, y, z), "radius": station_props.GATE, "heading": r(np.pi / 2 - yaw), "heal": 90, "overSec": 1.5, "cooldownSec": 20, "team": 0}
              for k, (x, y, z, yaw) in enumerate(gates)]
    clear = lambda x, z, up: at(x, max(land.height(x + a, z + b) for a in (-10, 0, 10) for b in (-10, 0, 10)) + up, z)
    return at, shield, placed, repair, clear


def write_valles():
    at, shield, placed, repair, clear = _country("valles", valles, valles_props, valles_gates())
    # Two lanes the length of the canyon, tied together every hundred metres, and one place high up in the middle.
    xs = np.linspace(-390, 390, 8)
    nodes = [{"id": f"nav-{side}-{k}", "position": clear(x, z, 26)} for side, z in (("north", 48), ("south", -96)) for k, x in enumerate(xs)]
    nodes += [{"id": "nav-high", "position": at(60, 84, -20), "hub": True}]
    links = [[f"nav-{side}-{k}", f"nav-{side}-{k + 1}"] for side in ("north", "south") for k in range(7)] + [[f"nav-north-{k}", f"nav-south-{k}"] for k in range(8)]
    links += [[f"nav-{side}-{k}", "nav-high"] for side in ("north", "south") for k in (3, 4, 5)]
    save(os.path.join(ARENAS, "valles-marineris.json"), {
        "id": "arena.valles-marineris", "type": "arena", "version": 1, "name": "Valles Marineris",
        "bounds": {"shape": "box", "width": 2 * valles.HALF_X, "height": 2 * valles.HALF_Z, "floorY": -40, "ceilingY": valles.CEILING},
        "asteroidPlacements": [], "propPlacements": placed, "navGraph": {"nodes": nodes, "links": links},
        "spawnPoints": [{"id": "sp-blue-1", "team": 0, "position": at(-404, 58, -40), "heading": 0},
                        {"id": "sp-red-1", "team": 1, "position": at(*valles.RIFT), "heading": 3.141593}],
        "spawnLaunch": True,
        "repairGates": repair,
        "lighting": VALLES_LIGHT, "render": {**VALLES_RENDER, "boundaryShield": shield},
    })
    print(f"ARENA valles-marineris: {len(placed)} placements")


# ---- Conamara ------------------------------------------------------------------------------
def conamara_gates():
    return [(x, float(conamara.height(x, z)) + up, z, yaw) for x, up, z, yaw in conamara_props.GATES]


# Jupiter's north is Europa's, so from here it lies on its side. No air: a black sky and one hard sun. What fills the shadows is Jupiter, and the ice itself.
CONAMARA_LIGHT = {"ambientColor": "#a9b8c6", "ambientIntensity": 0.30, "groundBounceColor": "#4f6473", "directionalIntensity": 1.75}
CONAMARA_RENDER = {
    "skybox": {"texture": "skyboxes/conamara.webp", "intensity": 0.95, "tint": "#ffffff",
               "sun": {"dir": list(conamara.SUN), "color": "#fff4e6", "intensity": 1.75}},
    "skyDisc": {"texture": "textures/europa/jupiter.webp", "dir": list(conamara.JUPITER), "up": [0, 0, 1], "degrees": 12.4},
    # Ten degrees from the sun, as far as it ever gets from there: the Earth, and the Moon beside it.
    "skyStars": {"count": 4200, "named": [
        {"name": "Sun", "dir": list(conamara.SUN), "color": "#fff6ea", "size": 34},
        {"name": "Earth", "dir": [0.8622, 0.3162, -0.3957], "color": "#3f8cff", "size": 17},
        {"name": "Moon", "dir": [0.8605, 0.3148, -0.4005], "color": "#9a9a94", "size": 5},
    ]},
}


def write_conamara():
    at, shield, placed, repair, clear = _country("conamara", conamara, conamara_props, conamara_gates())
    # One line down the crack, one on either side of it above the ice, and one round the pit.
    down = np.linspace(20, conamara.ALONG[-1] - 40, 12)
    middle = [(np.interp(s, conamara.ALONG, conamara.CRACK[:, 0]), np.interp(s, conamara.ALONG, conamara.CRACK[:, 1])) for s in down]
    nodes = [{"id": f"nav-crack-{k}", "position": at(x, float(conamara.height(x, z)) + 20, z)} for k, (x, z) in enumerate(middle)]
    ring = [(conamara.PIT[0] + np.cos(a) * 84, conamara.PIT[1] + np.sin(a) * 84) for a in np.linspace(0, 2 * np.pi, 8, endpoint=False) + np.pi]
    nodes += [{"id": f"nav-pit-{k}", "position": at(x, 30, z)} for k, (x, z) in enumerate(ring)]
    over = [(x, z) for z in (118, -128) for x in (-280, -140, 0, 130)]
    nodes += [{"id": f"nav-ice-{k}", "position": clear(x, z, 24)} for k, (x, z) in enumerate(over)]
    nodes += [{"id": "nav-gate", "position": at(-250, 34, 10), "hub": True}]
    links = [[f"nav-crack-{k}", f"nav-crack-{k + 1}"] for k in range(11)] + [[f"nav-pit-{k}", f"nav-pit-{(k + 1) % 8}"] for k in range(8)]
    links += [[f"nav-ice-{k}", f"nav-ice-{k + 1}"] for k in (0, 1, 2, 4, 5, 6)] + [["nav-crack-11", "nav-pit-0"], ["nav-gate", "nav-crack-0"], ["nav-gate", "nav-ice-0"], ["nav-gate", "nav-ice-4"], ["nav-ice-3", "nav-pit-7"], ["nav-ice-7", "nav-pit-1"]]
    px, pz, _ = conamara.PAD
    save(os.path.join(ARENAS, "conamara.json"), {
        "id": "arena.conamara", "type": "arena", "version": 1, "name": "Conamara",
        "bounds": {"shape": "box", "width": 2 * conamara.HALF_X, "height": 2 * conamara.HALF_Z, "floorY": conamara.FLOOR, "ceilingY": conamara.CEILING},
        "asteroidPlacements": [], "propPlacements": placed, "navGraph": {"nodes": nodes, "links": links},
        "spawnPoints": [{"id": "sp-blue-1", "team": 0, "position": at(px, conamara.LEVEL + 7.5, pz), "heading": 0.55},
                        {"id": "sp-red-1", "team": 1, "position": at(*conamara.RIFT), "heading": 3.141593}],
        "spawnLaunch": True,
        "repairGates": repair,
        "lighting": CONAMARA_LIGHT, "render": {**CONAMARA_RENDER, "boundaryShield": shield},
    })
    print(f"ARENA conamara: {len(placed)} placements")
