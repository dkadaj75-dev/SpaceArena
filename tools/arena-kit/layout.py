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
