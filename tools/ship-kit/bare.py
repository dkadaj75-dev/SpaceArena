"""Take a hull's built-in guns off, so the fitted modules are the only weapons on it.

    python tools/ship-kit/bare.py            # every hull below, every detail level
    python tools/ship-kit/bare.py human_light

Each hull lists boxes (model units, +x and mirrored -x). Every loose piece that lies wholly inside a
box goes, from the three detail levels and from the break-up model. Running it twice changes nothing.
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

SHIPS = Path(__file__).resolve().parents[2] / "content" / "ships"
SLACK = 0.02
# hull -> [(low corner, high corner)]
GUNS = {
    "human_light": [((1.07, -0.28, -0.92), (1.25, -0.08, 0.15))],          # missiles under the wings
    "human_medium": [((3.2, -1.7, -0.6), (5.75, 0.5, 8.7))],               # cannon pods under the canards
    "starpiercer": [((-0.8, -3.1, 12.66), (0.8, -1.55, 14.95)), ((5.85, -2.45, -8.95), (8.35, -0.55, -7.0))],  # emitters
    "talon_light": [((0.43, -0.43, 0.44), (0.56, -0.23, 2.1))],            # belly guns
}
TYPES = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def read(path):
    raw = path.read_bytes()
    size = struct.unpack("<I", raw[12:16])[0]
    return json.loads(raw[20:20 + size]), raw[28 + size:]


def array(doc, blob, index):
    a = doc["accessors"][index]
    view = doc["bufferViews"][a["bufferView"]]
    kind, width = TYPES[a["componentType"]], WIDTH[a["type"]]
    item = kind().itemsize * width
    step = view.get("byteStride", item)
    at = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    rows = np.arange(a["count"])[:, None] * step + np.arange(item)
    return np.frombuffer(blob, np.uint8)[at + rows].copy().view(kind).reshape(-1, width)


def pieces(points, tris):
    """The connected piece each triangle belongs to; vertices weld by position."""
    _, weld = np.unique(np.round(points, 4), axis=0, return_inverse=True)
    corner = weld.reshape(-1)[tris]
    label = np.arange(corner.max() + 1)
    while True:
        low = label[corner].min(axis=1)
        new = label.copy()
        for c in range(3):
            np.minimum.at(new, corner[:, c], low)
        while (new[new] != new).any():
            new = new[new]
        if (new == label).all():
            return label[corner[:, 0]]
        label = new


def doomed(points, tris, boxes):
    piece = pieces(points, tris)
    gone = np.zeros(len(tris), bool)
    for number in np.unique(piece):
        mine = piece == number
        p = points[tris[mine]].reshape(-1, 3)
        lo, hi = p.min(0), p.max(0)
        for low, high in boxes:
            for a, b in ((low, high), ((-high[0], low[1], low[2]), (-low[0], high[1], high[2]))):
                if (lo >= np.array(a) - SLACK).all() and (hi <= np.array(b) + SLACK).all():
                    gone |= mine
    return gone


def write(path, doc, blob, arrays):
    """Every accessor and image in its own view, changed ones from `arrays`."""
    out, views = bytearray(), []

    def store(data, target=None):
        while len(out) % 4:
            out.append(0)
        views.append({"buffer": 0, "byteOffset": len(out), "byteLength": len(data), **({"target": target} if target else {})})
        out.extend(data)
        return len(views) - 1

    used = {}
    for mesh in doc["meshes"]:
        for prim in mesh["primitives"]:
            used.update({i: 34962 for i in prim["attributes"].values()})
            used[prim["indices"]] = 34963
    for i, a in enumerate(doc["accessors"]):
        data = arrays.get(i, None)
        data = array(doc, blob, i) if data is None else data
        a["count"] = len(data)
        if "min" in a:
            a["min"], a["max"] = data.min(0).tolist(), data.max(0).tolist()
        a.pop("byteOffset", None)
        view = store(data.tobytes(), used.get(i))
        item = data.dtype.itemsize * data.shape[1]
        if used.get(i) == 34962 and item % 4:
            raise SystemExit(f"{path.name}: accessor {i} is not aligned")
        a["_view"] = view
    for image in doc.get("images", []):
        v = doc["bufferViews"][image["bufferView"]]
        image["bufferView"] = store(blob[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]])
    for a in doc["accessors"]:
        a["bufferView"] = a.pop("_view")
    while len(out) % 4:
        out.append(0)
    doc["bufferViews"], doc["buffers"] = views, [{"byteLength": len(out)}]
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(out)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(out), b"BIN\0") + bytes(out))


def strip(hull):
    for level in ("lod0", "lod1", "lod2", "parts"):
        path = SHIPS / f"{hull}_{level}.glb"
        doc, blob = read(path)
        if any(k in n for n in doc["nodes"] for k in ("matrix", "rotation", "scale", "translation")):
            raise SystemExit(f"{path.name} has moved nodes; the boxes would miss")
        arrays, lost, before = {}, 0, path.stat().st_size
        for mesh in doc["meshes"]:
            for prim in list(mesh["primitives"]):
                points = array(doc, blob, prim["attributes"]["POSITION"]).astype(float)
                tris = array(doc, blob, prim["indices"]).reshape(-1, 3).astype(np.int64)
                gone = doomed(points, tris, GUNS[hull])
                if not gone.any():
                    continue
                lost += int(gone.sum())
                kept, back = np.unique(tris[~gone], return_inverse=True)
                if not len(kept):
                    mesh["primitives"].remove(prim)
                    continue
                kind = np.uint16 if len(kept) < 65536 else np.uint32
                doc["accessors"][prim["indices"]]["componentType"] = 5123 if kind is np.uint16 else 5125
                arrays[prim["indices"]] = back.reshape(-1, 1).astype(kind)
                for i in prim["attributes"].values():
                    arrays[i] = array(doc, blob, i)[kept]
        # A part that lost everything leaves the break-up model altogether.
        empty = [i for i, m in enumerate(doc["meshes"]) if not m["primitives"]]
        names = [n.get("name") for n in doc["nodes"] if n.get("mesh") in empty]
        if lost:
            drop(doc, empty)
            write(path, doc, blob, arrays)
        print(f"{path.name}: {lost} triangles off, {before // 1024} -> {path.stat().st_size // 1024} kB", f"without {names}" if names else "")


def drop(doc, meshes):
    """Forget these meshes, their nodes, and any accessor nothing points at any more."""
    if meshes:
        nodes = [i for i, n in enumerate(doc["nodes"]) if n.get("mesh") in meshes]
        keep = [i for i in range(len(doc["nodes"])) if i not in nodes]
        at = {old: new for new, old in enumerate(keep)}
        for holder in doc["nodes"] + doc["scenes"]:
            for key in ("children", "nodes"):
                if key in holder:
                    holder[key] = [at[i] for i in holder[key] if i in at]
        doc["nodes"] = [doc["nodes"][i] for i in keep]
        left = [i for i in range(len(doc["meshes"])) if i not in meshes]
        for n in doc["nodes"]:
            if "mesh" in n:
                n["mesh"] = left.index(n["mesh"])
        doc["meshes"] = [doc["meshes"][i] for i in left]


if __name__ == "__main__":
    for name in sys.argv[1:] or GUNS:
        strip(name)
