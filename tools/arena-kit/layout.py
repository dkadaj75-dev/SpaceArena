"""Lunar Rift's arena file: what stands where, and the routes bots fly.

Everything is authored for the south (blue) half and emitted with its twin under
a half turn, so neither side can be given an edge by accident.
"""
import json
import os

import numpy as np

import rift
from mesh import save

ARENA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "content", "arenas", "lunar-rift.json")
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
