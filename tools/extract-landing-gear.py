"""Take a ship's landing gear out of its model-viewer page and into content/ships.

The game's hulls were exported from the same source models as the owner's viewer
pages (Aurora F7, Aurora H-7, Star Piercer, Alien interceptor), minus the gear.
A page carries its model as gzipped GLB, with `LandingGear` folded to 1/1000.

    python tools/extract-landing-gear.py <page.html> human_light AURORA_F7

writes content/ships/human_light_gear.glb: the gear, legs down, in the exact
space of human_light_lod0.glb. It holds no textures; the gear is painted from the
hull's own atlas, so the game gives it the hull's `<PREFIX>_MECH` material.
Needs numpy.
"""
import base64
import gzip
import json
import re
import struct
import sys
from pathlib import Path

import numpy as np

SHIPS = Path(__file__).resolve().parents[1] / "content" / "ships"
DTYPE = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read_glb(data):
    size = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + size]), data[28 + size:]


def accessor(gltf, blob, index):
    a = gltf["accessors"][index]
    view = gltf["bufferViews"][a["bufferView"]]
    kind, width = DTYPE[a["componentType"]], WIDTH[a["type"]]
    item = kind().itemsize * width
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = view.get("byteStride") or item
    raw = np.frombuffer(blob, np.uint8, stride * (a["count"] - 1) + item, start)
    rows = np.arange(a["count"])[:, None] * stride + np.arange(item)[None]
    out = raw[rows].copy().view(kind).reshape(a["count"], width)
    return np.maximum(out / np.iinfo(kind).max, -1) if a.get("normalized") else out


def placed(gltf, blob, node):
    """A mesh node's vertices in the ship's space (these exports never rotate)."""
    for prim in gltf["meshes"][node["mesh"]]["primitives"]:
        pos = accessor(gltf, blob, prim["attributes"]["POSITION"])
        yield prim, pos * np.array(node.get("scale", [1, 1, 1])) + np.array(node.get("translation", [0, 0, 0]))


def middle(points):
    return (points.min(0) + points.max(0)) / 2


def main(page, model, prefix):
    packed = re.search(r'DATA=\{geo:"([A-Za-z0-9+/=]+)"', Path(page).read_text("utf8")).group(1)
    gltf, blob = read_glb(gzip.decompress(base64.b64decode(packed)))
    gear = next(n for n in gltf["nodes"] if n.get("name") == "LandingGear")
    legs = gltf["nodes"][gear["children"][0]]
    hull = np.concatenate([p for n in gltf["nodes"] if "mesh" in n and n is not legs for _, p in placed(gltf, blob, n)])
    game, game_blob = read_glb((SHIPS / f"{model}_lod0.glb").read_bytes())
    game_hull = np.concatenate([accessor(game, game_blob, p["attributes"]["POSITION"])
                                for p in game["meshes"][0]["primitives"]])
    # The game export re-centred the hull; the gear has to move with it.
    shift = middle(game_hull) - middle(hull) + np.array(gear["translation"])

    prim, pos = next(placed(gltf, blob, legs))
    attrs = prim["attributes"]
    normal = accessor(gltf, blob, attrs["NORMAL"])
    colour = accessor(gltf, blob, attrs["COLOR_0"])
    if colour.shape[1] == 3:
        colour = np.c_[colour, np.ones(len(colour))]
    streams = [
        ("POSITION", "VEC3", (pos + shift).astype(np.float32)),
        ("NORMAL", "VEC3", (normal / np.linalg.norm(normal, axis=1, keepdims=True)).astype(np.float32)),
        ("TEXCOORD_0", "VEC2", accessor(gltf, blob, attrs["TEXCOORD_0"]).astype(np.float32)),
        ("COLOR_0", "VEC4", colour.astype(np.float32)),
        ("INDEX", "SCALAR", accessor(gltf, blob, prim["indices"]).astype(np.uint16)),
    ]
    body, views, accessors = b"", [], []
    for name, kind, data in streams:
        views.append({"buffer": 0, "byteOffset": len(body), "byteLength": data.nbytes,
                      "target": 34963 if name == "INDEX" else 34962})
        entry = {"bufferView": len(views) - 1, "componentType": 5123 if name == "INDEX" else 5126,
                 "count": len(data), "type": kind}
        if name == "POSITION":
            entry |= {"min": data.min(0).tolist(), "max": data.max(0).tolist()}
        accessors.append(entry)
        body += data.tobytes() + b"\0" * (-data.nbytes % 4)
    out = {
        "asset": {"version": "2.0", "generator": "tools/extract-landing-gear.py"},
        "scene": 0, "scenes": [{"nodes": [0]}],
        "nodes": [{"name": "LandingGear", "mesh": 0}],
        "meshes": [{"name": "LandingGear", "primitives": [{
            "attributes": {name: i for i, (name, _, _) in enumerate(streams[:4])}, "indices": 4, "material": 0}]}],
        "materials": [{"name": f"{prefix}_MECH", "pbrMetallicRoughness": {}}],
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(body)}],
    }
    text = json.dumps(out, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    target = SHIPS / f"{model}_gear.glb"
    target.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(body))
                       + struct.pack("<I4s", len(text), b"JSON") + text
                       + struct.pack("<I4s", len(body), b"BIN\0") + body)
    print(f"{target.name}: {len(streams[4][2]) // 3} triangles, {target.stat().st_size / 1024:.0f} kB, "
          f"feet at y {streams[0][2][:, 1].min():.3f}")


if __name__ == "__main__":
    main(*sys.argv[1:])
