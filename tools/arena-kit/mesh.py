"""Hard-surface mesh builder and writers for the arena kit.

Coordinates are the ENGINE's (left-handed, y up, z forward), because arena props
reach the scene unconverted (AssetRegistry.finalizeModel). Triangles are stored
so that cross(b - a, c - a) points outward, which is what the loader expects.
UVs address the trim sheet by row name; see ROWS in textures.py.
"""
import base64
import json
import os
import struct
import time

import numpy as np

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
PROPS = os.path.join(ROOT, "content", "props")
SHEET = 2048.0
ROWS = {
    "hull": (0, 512), "tech": (512, 512), "trim": (1024, 256), "deck": (1280, 256),
    "hazard": (1536, 128), "cable": (1664, 128),
    "white": (1792, 32), "amber": (1824, 32), "blue": (1856, 32), "red": (1888, 32),
    "paint": (1920, 32), "dark": (1952, 32), "steel": (1984, 32), "accent": (2016, 32),
}
LAMP = {"white": (1.0, 0.93, 0.82), "amber": (1.0, 0.50, 0.12), "blue": (0.22, 0.55, 1.0), "red": (1.0, 0.20, 0.13)}
UP = np.array([0.0, 1.0, 0.0])


def vec(*v):
    return np.array(v, dtype=np.float64)


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    return v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-12)


def inside_out(pos, tri):
    """Whether a closed solid faces its own middle. A ship that touches one is pulled in and kept there."""
    edges = {(a, b) for t in tri.tolist() for a, b in zip(t, t[1:] + t[:1])}
    if any((b, a) not in edges for a, b in edges):
        return False        # a sheet, such as terrain
    a, b, c = (pos[tri[:, k]] - pos.mean(0) for k in range(3))
    return np.einsum("ij,ij->", a, np.cross(b, c)) < 0


class Mesh:
    """Triangle soup by material, plus the lamps and solid parts that go with it."""

    def __init__(self):
        self.parts = {}      # material -> list of (pos, nrm, uv, tri)
        self.solid = []      # collision: list of (pos, tri)
        self.lamps = []      # (pos, dir, size, colour, power)

    # ---- raw ----
    def add(self, mat, pos, nrm, uv, tri):
        self.parts.setdefault(mat, []).append((np.asarray(pos, float), np.asarray(nrm, float), np.asarray(uv, float), np.asarray(tri, int)))

    def add_solid(self, pos, tri):
        pos, tri = np.asarray(pos, float).reshape(-1, 3), np.asarray(tri, int).reshape(-1, 3)
        self.solid.append((pos, tri[:, ::-1] if inside_out(pos, tri) else tri))

    def lamp(self, pos, direction, size, colour="white", power=1.0):
        self.lamps.append((np.asarray(pos, float), unit(direction), size, LAMP[colour] if isinstance(colour, str) else colour, power))

    # ---- surfaces ----
    def quad(self, a, b, c, d, row="hull", u0=0.0, v=(0.0, 1.0), seg=6.0, tile=None, density=1.0, mat="KIT"):
        """A face seen from outside: a bottom-left, b bottom-right, c top-right, d top-left.

        Texels stay square: the row fills the height and U follows. `tile` repeats
        the row every that many units of height; `seg` caps an edge's length so
        baked light has somewhere to live.
        """
        a, b, c, d = (np.asarray(p, float) for p in (a, b, c, d))
        width = max(np.linalg.norm(b - a), np.linalg.norm(c - d))
        height = max(np.linalg.norm(d - a), np.linalg.norm(c - b))
        if width < 1e-6 or height < 1e-6:
            return
        bands = max(1, int(round(height / tile))) if tile else 1
        top, px = ROWS[row]
        pad = min(2.5, px * 0.06)
        t0, t1 = top + px * v[0] + pad, top + px * v[1] - pad
        du = (t1 - t0) / SHEET / (height / bands) * density
        nx = max(1, int(np.ceil(width / seg)))
        n = -unit(np.cross(c - a, d - b))  # left-handed space, corners given as SEEN
        for k in range(bands):
            f0, f1 = k / bands, (k + 1) / bands
            ny = max(1, int(np.ceil(height / bands / seg)))
            s = np.linspace(0, 1, nx + 1)
            pos, uv = [], []
            for j in range(ny + 1):
                g = j / ny
                f = f0 + (f1 - f0) * g
                lo, hi = a + (d - a) * f, b + (c - b) * f
                pos.append(lo + (hi - lo) * s[:, None])
                uv.append(np.stack([u0 + k * 0.37 + s * width * du, np.full(nx + 1, (t1 + (t0 - t1) * g) / SHEET)], 1))
            self._grid(mat, np.concatenate(pos), np.concatenate(uv), nx, ny, n)

    def bar(self, a, b, c, d, row="white", seg=20):
        """A light strip taller than it is wide: `quad`, with the row run up its length."""
        self.quad(b, c, d, a, row=row, seg=seg)

    def _grid(self, mat, pos, uv, nx, ny, n=None, nrm=None):
        i = np.arange(nx)[None, :] + np.arange(ny)[:, None] * (nx + 1)
        i = i.ravel()
        a, b, c, d = i, i + 1, i + nx + 2, i + nx + 1
        tri = np.concatenate([np.stack([a, c, b], 1), np.stack([a, d, c], 1)])
        if nrm is None:
            nrm = np.repeat(n[None], len(pos), 0)
        self.add(mat, pos, nrm, uv, tri)

    def poly(self, pts, row="steel", normal=None, u0=0.0):
        """A flat convex polygon wearing one row, for caps."""
        pts = np.asarray(pts, float)
        n = unit(normal) if normal is not None else -unit(np.cross(pts[1] - pts[0], pts[2] - pts[0]))
        ref = UP if abs(n[1]) < 0.9 else vec(0, 0, 1)
        right = unit(np.cross(n, ref)) * 1.0
        up = np.cross(right, n)
        p = pts - pts.mean(0)
        x, y = p @ right, p @ up
        top, px = ROWS[row]
        span = max(np.ptp(y), 1e-6)
        uv = np.stack([u0 + x * (px / SHEET) / span, (top + px * (0.08 + 0.84 * (y.max() - y) / span)) / SHEET], 1)
        tri = []
        for k in range(1, len(pts) - 1):
            t = [0, k, k + 1]
            if np.dot(np.cross(pts[k] - pts[0], pts[k + 1] - pts[0]), n) < 0:
                t = [0, k + 1, k]
            tri.append(t)
        self.add("KIT", pts, np.repeat(n[None], len(pts), 0), uv, tri)

    # ---- solids ----
    def box(self, lo, hi, side="hull", top="steel", bottom=None, bevel=0.15, tile=None, seg=6.0, u0=0.0, skip="", edge="steel",
            front=None, back=None, v=(0.0, 1.0)):
        """A block, chamfered but for its foot. `skip` drops faces by letter, x X y Y z Z (min / max); an open side keeps square edges."""
        lo, hi = np.minimum(lo, hi).astype(float), np.maximum(lo, hi).astype(float)
        e = min(bevel, *(0.45 * (hi - lo)))
        x0, y0, z0 = lo
        x1, y1, z1 = hi
        cut = lambda *faces: 0.0 if set(faces) & set(skip) else e
        X0, X1, Z0, Z1 = x0 + cut("x"), x1 - cut("X"), z0 + cut("z"), z1 - cut("Z")
        Y0, Y1 = y0, y1 - (cut("Y") if top else 0.0)
        q = lambda *p, **k: self.quad(*p, seg=seg, u0=u0, **k)
        if "z" not in skip:
            q(vec(X0, Y0, z0), vec(X1, Y0, z0), vec(X1, Y1, z0), vec(X0, Y1, z0), row=back or side, tile=tile, v=v)
        if "Z" not in skip:
            q(vec(X1, Y0, z1), vec(X0, Y0, z1), vec(X0, Y1, z1), vec(X1, Y1, z1), row=front or side, tile=tile, v=v)
        if "x" not in skip:
            q(vec(x0, Y0, Z1), vec(x0, Y0, Z0), vec(x0, Y1, Z0), vec(x0, Y1, Z1), row=side, tile=tile, v=v)
        if "X" not in skip:
            q(vec(x1, Y0, Z0), vec(x1, Y0, Z1), vec(x1, Y1, Z1), vec(x1, Y1, Z0), row=side, tile=tile, v=v)
        if "Y" not in skip and top:
            if X1 - X0 >= Z1 - Z0:
                q(vec(X0, y1, Z0), vec(X1, y1, Z0), vec(X1, y1, Z1), vec(X0, y1, Z1), row=top, tile=4 if top == "deck" else None)
            else:
                q(vec(X0, y1, Z1), vec(X0, y1, Z0), vec(X1, y1, Z0), vec(X1, y1, Z1), row=top, tile=4 if top == "deck" else None)
        if bottom and "y" not in skip:
            q(vec(x0, y0, z1), vec(x1, y0, z1), vec(x1, y0, z0), vec(x0, y0, z0), row=bottom)
        if e > 0.01:
            r = dict(row=edge, seg=seg)
            for za, zb, s in ((z0, Z0, 1), (z1, Z1, -1)):
                for xa, xb, t in ((x0, X0, 1), (x1, X1, -1)):
                    p = [vec(xa, Y0, zb), vec(xb, Y0, za), vec(xb, Y1, za), vec(xa, Y1, zb)]
                    if s * t < 0:
                        p = [p[1], p[0], p[3], p[2]]
                    self.quad(*p, **r)
            if "Y" not in skip and top:
                self.quad(vec(X0, Y1, z0), vec(X1, Y1, z0), vec(X1, y1, Z0), vec(X0, y1, Z0), **r)
                self.quad(vec(X1, Y1, z1), vec(X0, Y1, z1), vec(X0, y1, Z1), vec(X1, y1, Z1), **r)
                self.quad(vec(x0, Y1, Z1), vec(x0, Y1, Z0), vec(X0, y1, Z0), vec(X0, y1, Z1), **r)
                self.quad(vec(x1, Y1, Z0), vec(x1, Y1, Z1), vec(X1, y1, Z1), vec(X1, y1, Z0), **r)

    def block(self, lo, hi, **k):
        """A box that is also solid."""
        self.box(lo, hi, **k)
        self.solid_box(lo, hi)

    def solid_box(self, lo, hi):
        lo, hi = np.minimum(lo, hi), np.maximum(lo, hi)
        p = [[(hi if i >> k & 1 else lo)[k] for k in range(3)] for i in range(8)]
        f = [(0, 4, 6, 2), (1, 3, 7, 5), (0, 1, 5, 4), (2, 6, 7, 3), (0, 2, 3, 1), (4, 5, 7, 6)]
        tri = [t for a, b, c, d in f for t in ((a, b, c), (a, c, d))]
        self.add_solid(p, tri)

    def tube(self, p0, p1, r0, r1=None, n=16, row="steel", caps=(None, None), tile=None, seg=6.0, inside=False, repeat=None):
        """Cylinder or cone between two points, smooth round, square texels."""
        p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
        r1 = r0 if r1 is None else r1
        axis = p1 - p0
        length = np.linalg.norm(axis)
        w = axis / length
        ref = vec(0, 0, 1) if abs(w[2]) < 0.9 else vec(1, 0, 0)
        e1 = unit(np.cross(ref, w))
        e2 = np.cross(w, e1)
        top, px = ROWS[row]
        bands = max(1, int(round(length / tile))) if tile else 1
        circ = 2 * np.pi * max(r0, r1)
        turns = repeat or max(1, round(circ * (px / SHEET) / (length / bands) * 4) / 4)
        ang = np.linspace(0, 2 * np.pi, n + 1)
        ring = np.cos(ang)[:, None] * e1 + np.sin(ang)[:, None] * e2
        slope = (r0 - r1) / length
        nr = unit(ring + w * slope) * (-1 if inside else 1)
        for k in range(bands):
            ny = max(1, int(np.ceil(length / bands / seg)))
            pos, uv, nrm = [], [], []
            for j in range(ny + 1):
                f = (k + j / ny) / bands
                pos.append(p0 + axis * f + ring * (r0 + (r1 - r0) * f))
                nrm.append(nr)
                uv.append(np.stack([ang / (2 * np.pi) * turns, np.full(n + 1, (top + px * (0.05 + 0.9 * (1 - j / ny))) / SHEET)], 1))
            m = Mesh()
            m._grid("KIT", np.concatenate(pos), np.concatenate(uv), n, ny, nrm=np.concatenate(nrm))
            p, nn, u, t = m.parts["KIT"][0]
            self.add("KIT", p, nn, u, orient(p, nn, t))
        for cap, at, rad, d in ((caps[0], p0, r0, -w), (caps[1], p1, r1, w)):
            if cap:
                self.poly(at + ring[:-1] * rad, cap, d)

    def solid_tube(self, p0, p1, r0, r1=None, n=8):
        p0, p1 = np.asarray(p0, float), np.asarray(p1, float)
        r1 = r0 if r1 is None else r1
        w = unit(p1 - p0)
        ref = vec(0, 0, 1) if abs(w[2]) < 0.9 else vec(1, 0, 0)
        e1 = unit(np.cross(ref, w))
        e2 = np.cross(w, e1)
        ang = np.linspace(0, 2 * np.pi, n, endpoint=False)
        ring = np.cos(ang)[:, None] * e1 + np.sin(ang)[:, None] * e2
        p = np.concatenate([p0 + ring * r0, p1 + ring * r1, [p0], [p1]])
        tri = []
        for i in range(n):
            j = (i + 1) % n
            tri += [(i, j, n + j), (i, n + j, n + i), (2 * n, j, i), (2 * n + 1, n + i, n + j)]
        self.add_solid(p, tri)

    def loft(self, rings, row="hull", closed=True, seg=6.0, inward=False, u0=0.0, v=(0, 1), rows=None, about=None, tile=None):
        """Skin consecutive rings of matching points, facing away from their middle (or toward it).

        The row runs ALONG the loft; `rows` gives each side of the ring its own.
        """
        rings = [np.asarray(r, float) for r in rings]
        n = len(rings[0])
        run = np.full(n, u0)
        for a, b in zip(rings, rings[1:]):
            mid = (a.mean(0) + b.mean(0)) / 2 if about is None else np.asarray(about, float)
            for i in range(n if closed else n - 1):
                j = (i + 1) % n
                r = rows[i] if rows else row
                if r is None:
                    continue
                p = [a[i], b[i], b[j], a[j]]
                facing = -np.cross(p[2] - p[0], p[3] - p[1]) @ (sum(p) / 4 - mid)
                swap = (facing < 0) != inward
                if swap:
                    p = [p[1], p[0], p[3], p[2]]
                height = np.linalg.norm(a[i] - a[j])
                step = np.linalg.norm(b[i] - a[i]) * ROWS[r][1] / SHEET / max(height / max(1, round(height / tile) if tile else 1), 1e-6)
                self.quad(*p, row=r, seg=seg, u0=-run[i] - step if swap else run[i], v=v, tile=tile)
                run[i] += step

    def floor(self, x0, x1, z0, z1, y=0.0, row="deck", tile=None, along="x", seg=6.0, down=False, u0=0.0):
        """A level surface; the row runs along `along`."""
        if along == "x":
            p = [vec(x0, y, z0), vec(x1, y, z0), vec(x1, y, z1), vec(x0, y, z1)]
        else:
            p = [vec(x0, y, z1), vec(x0, y, z0), vec(x1, y, z0), vec(x1, y, z1)]
        if down:
            p = [p[1], p[0], p[3], p[2]]
        self.quad(*p, row=row, tile=tile, seg=seg, u0=u0)

    def solid_prism(self, poly, z0, z1):
        """A convex (x, y) outline pushed along z, solid only."""
        n = len(poly)
        p = [(x, y, z) for z in (z0, z1) for x, y in poly]
        tri = [t for i in range(n) for t in ((i, (i + 1) % n, n + (i + 1) % n), (i, n + (i + 1) % n, n + i))]
        tri += [(0, k, k + 1) for k in range(1, n - 1)] + [(n, n + k + 1, n + k) for k in range(1, n - 1)]
        self.add_solid(p, tri)

    # ---- combining ----
    def merge(self, other, fn=None):
        """Append another mesh; `fn(pos, nrm) -> (pos, nrm)` places it."""
        for mat, chunks in other.parts.items():
            for p, n, uv, t in chunks:
                q, m = fn(p, n) if fn else (p, n)
                self.add(mat, q, m, uv, t if not fn else orient(q, m, t))
        for p, t in other.solid:
            self.add_solid(fn(p, np.zeros_like(p))[0] if fn else p, t)
        for p, d, size, colour, power in other.lamps:
            if fn:
                q, e = fn(p[None], d[None])
                p, d = q[0], unit(e[0])
            self.lamps.append((p, d, size, colour, power))
        return self

    def arrays(self, mat):
        out, base = [[], [], [], []], 0
        for p, n, uv, t in self.parts[mat]:
            for k, a in enumerate((p, n, uv, t + base)):
                out[k].append(a)
            base += len(p)
        return [np.concatenate(a) for a in out]

    def triangles(self):
        return sum(len(t) for chunks in self.parts.values() for *_, t in chunks)


def orient(p, n, t):
    """Flip triangles whose stored winding disagrees with their normals."""
    t = np.asarray(t)
    c = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    bad = (c * n[t[:, 0]]).sum(1) < 0
    out = t.copy()
    out[bad] = t[bad][:, [0, 2, 1]]
    return out


def place(x=0.0, y=0.0, z=0.0, yaw=0.0, scale=1.0):
    """The engine's own yaw: +yaw turns +z toward +x."""
    c, s = np.cos(yaw), np.sin(yaw)
    m = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return lambda p, n: (p @ m.T * scale + vec(x, y, z), n @ m.T)


# ---- writers ----
MATERIALS = {
    "KIT": {"set": "kit", "glow": True, "metallic": 1.0, "normal": 1.0},
    # The kit sheet again, for rooms the arena's sun does not reach (carrier.py). The client draws
    # it unlit: all its light is baked, and bare metal would have none to mirror.
    "HALL": {"set": "kit", "glow": True, "metallic": 0.0, "normal": 1.0},
    "ROCK": {"set": "rock", "glow": False, "metallic": 0.0, "normal": 1.1},
    "GROUND": {"set": "ground", "glow": False, "metallic": 0.0, "normal": 0.8},
    # The kit sheet through a coloured filter: solar cells, and the foil on things that fly.
    "CELL": {"set": "kit", "glow": False, "metallic": 1.0, "normal": 0.5, "tint": (0.10, 0.17, 0.42)},
    "FOIL": {"set": "kit", "glow": False, "metallic": 1.0, "normal": 1.0, "tint": (1.0, 0.62, 0.20)},
    # The kit sheet in a team's paint, for the plates of its carrier.
    "LIVERY_BLUE": {"set": "kit", "glow": True, "metallic": 1.0, "normal": 1.0, "tint": (0.22, 0.42, 0.95)},
    "LIVERY_RED": {"set": "kit", "glow": True, "metallic": 1.0, "normal": 1.0, "tint": (0.95, 0.22, 0.17)},
    # Ground with a picture of its own (station.paint): light and tracks are in it, so it takes no
    # vertex light. The second UV set carries the fine detail every ground shares.
    "YARD": {"set": "ground", "own": "station/yard", "glow": True, "metallic": 0.0, "normal": 1.0},
    "RIM": {"set": "ground", "own": "station/rim", "glow": True, "metallic": 0.0, "normal": 1.0},
    # Mars (valles.py). The same grey stone under rust, and the canyon in two pictures; its cliffs wear the picture too,
    # with the grain of rock.
    "RED_ROCK": {"set": "rock", "glow": False, "metallic": 0.0, "normal": 1.1, "tint": (1.55, 0.80, 0.46)},
    "RED_GROUND": {"set": "ground", "glow": False, "metallic": 0.0, "normal": 0.8, "tint": (1.55, 0.80, 0.46)},
    "MARS_WEST": {"set": "ground", "own": "valles/west", "glow": True, "metallic": 0.0, "normal": 1.0, "bounce": (0.40, 0.20, 0.11)},
    "MARS_EAST": {"set": "ground", "own": "valles/east", "glow": False, "metallic": 0.0, "normal": 1.0, "bounce": (0.40, 0.20, 0.11)},
    # Europa (conamara.py). Its ice shines, and light comes out of it.
    "ICE": {"set": "ice", "glow": False, "metallic": 0.0, "normal": 0.9},
    "ICE_WEST": {"set": "ice", "own": "conamara/west", "glow": True, "metallic": 0.0, "normal": 0.9, "bounce": (0.50, 0.54, 0.57)},
    "ICE_EAST": {"set": "ice", "own": "conamara/east", "glow": True, "metallic": 0.0, "normal": 0.9, "bounce": (0.42, 0.46, 0.50)},
}
# Baked light is stored as light / GAIN so lamps can brighten a surface past the
# engine's own light, and handed back through the base colour factor.
GAIN = 4.0


def write_glb(path, name, mesh, light=None):
    """One node, one primitive per material. `light[mat]` is linear RGB per vertex."""
    doc = {"asset": {"version": "2.0", "generator": "space-arena/arena-kit"}, "scene": 0,
           "scenes": [{"nodes": [0]}], "nodes": [{"name": name, "mesh": 0}], "meshes": [{"name": name, "primitives": []}],
           "materials": [], "textures": [], "images": [], "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
           "accessors": [], "bufferViews": [], "buffers": [], "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"]}
    blob = bytearray()

    def accessor(a, ctype, kind, target, normalized=False, bounds=False):
        while len(blob) % 4:
            blob.append(0)
        view = {"buffer": 0, "byteOffset": len(blob), "byteLength": a.nbytes, "target": target}
        if target == 34962 and a.itemsize * a.shape[1] % 4 == 0:
            view["byteStride"] = a.itemsize * a.shape[1]
        blob.extend(a.tobytes())
        doc["bufferViews"].append(view)
        acc = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": ctype, "count": len(a), "type": kind}
        if kind == "VEC3" and a.shape[1] == 4:
            acc["type"] = "VEC3"
        if normalized:
            acc["normalized"] = True
        if bounds:
            acc["min"], acc["max"] = a.min(0).tolist(), a.max(0).tolist()
        doc["accessors"].append(acc)
        return len(doc["accessors"]) - 1

    def texture(file):
        uri = f"textures/{file if '/' in file else 'kit/' + file}.jpg"
        doc["images"].append({"name": file.replace("/", "_"), "mimeType": "image/jpeg", "uri": uri})
        doc["textures"].append({"sampler": 0, "source": len(doc["images"]) - 1})
        return len(doc["textures"]) - 1

    for mat in sorted(mesh.parts):
        spec = MATERIALS[mat]
        p, n, uv, t = mesh.arrays(mat)
        c = np.ones((len(p), 3)) if light is None or mat not in light else light[mat]
        col = np.concatenate([np.clip(c / GAIN, 0, 1), np.ones((len(p), 1))], 1)
        key = np.concatenate([np.round(p, 4), np.round(n, 2), np.round(uv, 5), np.round(col, 3)], 1)
        _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        order = np.argsort(first)                    # keep the authored order: it is cache friendly
        rank = np.empty_like(order)
        rank[order] = np.arange(len(order))
        first, t = first[order], rank[inv.ravel()][t]
        t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
        nq = np.zeros((len(first), 4), np.int8)
        nq[:, :3] = np.round(unit(n[first]) * 127)
        attrs = {
            "POSITION": accessor(p[first].astype(np.float32), 5126, "VEC3", 34962, bounds=True),
            "NORMAL": accessor(nq, 5120, "VEC3", 34962, normalized=True),
            "TEXCOORD_0": accessor(uv[first, :2].astype(np.float32), 5126, "VEC2", 34962),
        }
        own = spec.get("own")
        if own:
            attrs["TEXCOORD_1"] = accessor(uv[first, 2:].astype(np.float32), 5126, "VEC2", 34962)
        else:
            attrs["COLOR_0"] = accessor(np.round(col[first] * 65535).astype(np.uint16), 5123, "VEC4", 34962, normalized=True)
        small = len(first) < 65536
        idx = accessor(t.ravel().astype(np.uint16 if small else np.uint32)[:, None], 5123 if small else 5125, "SCALAR", 34963)
        orm = texture(spec["set"] + "_orm")
        fine = {"texCoord": 1} if own else {}
        base = [1, 1, 1, 1] if own else [round(GAIN * c, 4) for c in spec.get("tint", (1, 1, 1))] + [1]
        m = {"name": f"ARENA_{mat}",
             "pbrMetallicRoughness": {"baseColorFactor": base, "metallicFactor": spec["metallic"], "roughnessFactor": 1.0,
                                      "baseColorTexture": {"index": texture((own or spec["set"]) + "_albedo")}, "metallicRoughnessTexture": {"index": orm, **fine}},
             "normalTexture": {"index": texture(spec["set"] + "_normal"), "scale": spec["normal"], **fine}, "occlusionTexture": {"index": orm, **fine}}
        if spec["glow"]:
            m["emissiveTexture"] = {"index": texture((own or spec["set"]) + "_glow")}
            m["emissiveFactor"] = [1, 1, 1]
        doc["materials"].append(m)
        doc["meshes"][0]["primitives"].append({"attributes": attrs, "indices": idx, "material": len(doc["materials"]) - 1})
    while len(blob) % 4:
        blob.append(0)
    doc["buffers"] = [{"byteLength": len(blob)}]
    head = json.dumps(doc, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    data = (struct.pack("<III", 0x46546C67, 2, 28 + len(head) + len(blob))
            + struct.pack("<II", len(head), 0x4E4F534A) + head + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
    save(path, data)
    return len(data)


def save(path, data):
    """Write a file whole or not at all. Windows locks a file while anything reads it, and a dev
    server or a test run does, so wait for it rather than lose minutes of lighting."""
    if not isinstance(data, bytes):
        data = (json.dumps(data, indent=2) + "\n").encode()
    with open(path + ".tmp", "wb") as f:
        f.write(data)
    for left in range(40, -1, -1):
        try:
            return os.replace(path + ".tmp", path)
        except OSError:
            if not left:
                raise
            time.sleep(0.5)


def collision(mesh):
    """The prop schema's collision block, welded, from the mesh's solid parts."""
    if not mesh.solid:
        return None
    pos, tri, base = [], [], 0
    for p, t in mesh.solid:
        pos.append(p)
        tri.append(t + base)
        base += len(p)
    pos, tri = np.concatenate(pos), np.concatenate(tri)
    q, inv = np.unique(np.round(pos, 3), axis=0, return_inverse=True)
    tri = inv.ravel()[tri]
    a, b, c = q[tri[:, 0]], q[tri[:, 1]], q[tri[:, 2]]
    tri = tri[np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-4]
    f = q.astype("<f4")
    lo, hi = f.min(0), f.max(0)
    axes = lambda v: {k: round(float(x), 4) for k, x in zip("xyz", v)}
    return {"positions": base64.b64encode(f.tobytes()).decode(), "indices": base64.b64encode(tri.astype("<u4").tobytes()).decode(),
            "bounds": {"min": axes(lo - 5e-4), "max": axes(hi + 5e-4)}}, len(tri)


def write_prop(slug, name, category, mesh, light=None, impact=0, lods=None, exhaust=None):
    size = write_glb(os.path.join(PROPS, f"{slug}.glb"), slug.upper().replace("-", "_"), mesh, light)
    render = {"recipe": "model.static", "model": f"props/{slug}.glb"}
    if lods:
        render["lods"] = lods
    if exhaust:
        render["exhaust"] = exhaust
    doc = {"id": f"prop.{slug}", "type": "prop", "version": 1, "name": name, "category": category, "impactDamage": impact, "render": render}
    solid = collision(mesh)
    if solid:
        doc["collision"] = solid[0]
    save(os.path.join(PROPS, f"{slug}.json"), doc)
    print(f"PROP {slug}: {mesh.triangles()} tris, {size // 1024} kB, {solid[1] if solid else 0} solid tris")
