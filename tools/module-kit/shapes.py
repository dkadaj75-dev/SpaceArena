"""Building blocks for the module kit. Runs inside Blender, whose bmesh does the bevels.

Space is glTF's: x left, y up, z forward. Lengths are in kit units: a module's foot is 1 unit in radius,
UNIT game units on a hardpoint of scale 1. A shape is (points, faces); `Model.add` places it, gives it
one of the hull's patches and records which half it belongs to: the fixed `base` or the turning `head`.
"""
import math

import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

UNIT = 0.2
SHEET = 2048.0
# A light goes from dark (0) through its colour (1) to its hot core (2).
GLOW = {
    "GLOW_BLUE": ((0.05, 0.36, 1.0), (0.72, 0.93, 1.0)), "GLOW_ORANGE": ((1.0, 0.20, 0.01), (1.0, 0.78, 0.30)),
    "GLOW_CYAN": ((0.02, 0.80, 0.66), (0.72, 1.0, 0.95)), "GLOW_GREEN": ((0.05, 0.85, 0.08), (0.74, 1.0, 0.62)),
    "GLOW_RED": ((1.0, 0.04, 0.02), (1.0, 0.62, 0.45)),
}


COARSE = False      # set while a module's distant version is being built: fewer points on every curve


def lit(kind, tone):
    """The colour of a light at each point."""
    base, hot = (np.array(c) for c in GLOW[kind])
    t = np.asarray(tone, float)[:, None]
    return base * np.minimum(t, 1) + (hot - base) * np.clip(t - 1, 0, 1)


# ---- shapes ------------------------------------------------------------------
def octagon(w, d, cut):
    """A rectangle (half sizes) with its corners cut."""
    return [(w - cut, d), (w, d - cut), (w, cut - d), (w - cut, -d), (cut - w, -d), (-w, cut - d), (-w, d - cut), (cut - w, d)]


def extrude(poly, lo, hi, axis="y", taper=1.0, shift=(0.0, 0.0)):
    """A flat outline pushed along an axis. The outline is (x, z) for y, (z, y) for x, (x, y) for z."""
    p = np.array(poly, float)
    mid = (p.min(0) + p.max(0)) / 2
    q = mid + (p - mid) * np.array(taper) + np.array(shift)
    n = len(p)

    def put(flat, t):
        a, b, c = flat[:, 0], flat[:, 1], np.full(len(flat), float(t))
        return np.stack({"y": (a, c, b), "x": (c, b, a), "z": (a, b, c)}[axis], 1)

    faces = [list(range(n)), list(range(n, 2 * n))] + [[i, (i + 1) % n, n + (i + 1) % n, n + i] for i in range(n)]
    return np.vstack([put(p, lo), put(q, hi)]), faces


def box(w, h, d, taper=1.0, cut=0.0):
    """Full sizes, centred; `cut` trims the long edges as seen from the front."""
    outline = octagon(w / 2, h / 2, cut) if cut else [(w / 2, h / 2), (w / 2, -h / 2), (-w / 2, -h / 2), (-w / 2, h / 2)]
    return extrude(outline, -d / 2, d / 2, "z", taper)


def loft(rings, close=True):
    """Skin over rings with equal point counts. A ring whose points coincide becomes a tip."""
    n = len(rings[0])
    pts = np.vstack(rings)
    faces = [[k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i] for k in range(len(rings) - 1) for i in range(n)]
    if close:
        faces += [list(range(n)), list(range((len(rings) - 1) * n, len(rings) * n))]
    return pts, faces


def pod(sections, sides=10, flat=0.0, power=1.0):
    """A streamlined body along z from (z, half width, half height, y). `flat` lifts its belly."""
    rings, sides = [], max(6, sides // 2) if COARSE else sides
    for z, w, h, y in sections:
        a = np.linspace(0, 2 * math.pi, sides, endpoint=False) + math.pi / 2
        c, s = np.cos(a), np.sin(a)
        c, s = np.sign(c) * abs(c) ** power, np.sign(s) * abs(s) ** power
        rings.append(np.stack([w * c, y + h * np.where(s < 0, s * (1 - flat), s), np.full(sides, float(z))], 1))
    return loft(rings)


def shell(sections, thick=0.05, arcs=6, vee=0.0, span=180.0):
    """A curved plate, open below: (z, half width, height, y). `vee` sweeps its edges back from the middle."""
    top, under, arcs = [], [], 3 if COARSE else arcs
    for z, w, h, y in sections:
        a = np.radians(np.linspace(90 - span / 2, 90 + span / 2, arcs + 1))
        x, up = np.cos(a), np.sin(a)
        zz = z - vee * np.abs(x)
        top.append(np.stack([w * x, y + h * up, zz], 1))
        under.append(np.stack([max(w - thick, w * 0.2) * x, y + max(h - thick, h * 0.2) * up - thick * 0.3, zz], 1))
    return loft([np.vstack([t, u[::-1]]) for t, u in zip(top, under)])


def bend(points, steps):
    """A smooth curve through the points (Catmull-Rom), `steps` pieces between each pair."""
    p = np.array(points, float)
    q = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for i in range(1, len(q) - 2):
        for t in np.arange(steps) / steps:
            out.append(0.5 * (2 * q[i] + (q[i + 1] - q[i - 1]) * t + (2 * q[i - 1] - 5 * q[i] + 4 * q[i + 1] - q[i + 2]) * t ** 2 + (3 * q[i] - q[i - 1] - 3 * q[i + 1] + q[i + 2]) * t ** 3))
    return np.array(out + [q[-2]])


def blade(path, width, thick, normal=(0, 1, 0), smooth=2):
    """A claw: a lens-shaped section carried along a path (points), tapering as told."""
    p = np.array(path, float)
    section = ((1, 0), (0, 1), (-1, 0), (0, -1)) if COARSE else ((1, 0), (0.45, 1), (-0.45, 1), (-1, 0), (-0.45, -1), (0.45, -1))
    if len(p) > 2 and smooth > 1 and not COARSE:
        line = bend(np.column_stack([p, width, thick]), smooth)
        p, width, thick = line[:, :3], np.maximum(line[:, 3], 0.006), np.maximum(line[:, 4], 0.005)
    way = np.gradient(p, axis=0)
    way /= np.linalg.norm(way, axis=1, keepdims=True) + 1e-9
    n = np.array(normal, float)
    rings = []
    for i in range(len(p)):
        side = np.cross(way[i], n)
        side /= np.linalg.norm(side) + 1e-9
        up = np.cross(side, way[i])
        w, t = width[i], thick[i]
        rings.append(np.array([p[i] + side * w * a + up * t * b for a, b in section]))
    return loft(rings)


def arc(radius, start, end, steps, centre=(0, 0, 0), lift=0.0, plane="xz", squash=1.0):
    """Points along an arc, in degrees; `lift` raises its middle."""
    a = np.radians(np.linspace(start, end, steps))
    u, v = radius * np.cos(a), radius * squash * np.sin(a)
    up = lift * np.sin(np.linspace(0, math.pi, steps))
    flat = {"xz": (u, up, v), "xy": (u, v, up), "zy": (up, v, u)}[plane]
    return np.stack(flat, 1) + np.array(centre, float)


def petals(count, rows, fill=0.92, across=2):
    """Curved plates in a ring around z, one shape each. A row is (z, outer radius, thickness, share of its
    slot it spans); a share near 0 closes a plate to a point."""
    across = 1 if COARSE else across
    half, n, out = math.pi / count * fill, across + 1, []
    for i in range(count):
        rings = []
        for z, r, thick, share in rows:
            a = 2 * math.pi * i / count + half * share * np.linspace(-1, 1, n)
            top = np.stack([r * np.sin(a), r * np.cos(a), np.full(n, float(z))], 1)
            under = np.stack([(r - thick) * np.sin(a), (r - thick) * np.cos(a), np.full(n, float(z))], 1)
            rings.append(np.vstack([top, under[::-1]]))
        out.append(loft(rings))
    return out


def turn(rot):
    """Degrees about x, then y, then z of the part itself."""
    x, y, z = np.radians(rot)
    rx = np.array([[1, 0, 0], [0, math.cos(x), -math.sin(x)], [0, math.sin(x), math.cos(x)]])
    ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    rz = np.array([[math.cos(z), -math.sin(z), 0], [math.sin(z), math.cos(z), 0], [0, 0, 1]])
    return ry @ rx @ rz


# ---- the model ---------------------------------------------------------------
class Model:
    def __init__(self, style, far=False, seed=0):
        global COARSE
        COARSE = far
        self.style, self.far = style, far
        self.group, self.pivot, self.muzzles, self.parts = "base", np.array([0.0, 0.5, 0.0]), [], []
        self.dice, self.shades = np.random.default_rng(seed), None
        self.round = False      # built around the ship's own nozzle instead of standing on its skin
        self.turns = {}

    def muzzle(self, x, y, z):
        self.muzzles.append(np.array([x, y, z], float))

    def add(self, shape, patch, bevel=0.0, at=(0, 0, 0), rot=(0, 0, 0), mirror=False, fine=False, soft=38.0, zoom=1.0, colours=None, scale=1.0):
        """Place a shape. `fine` parts are left out of the distant version; `patch` GLOW_* is a light."""
        if self.far:
            if fine:
                return
            patch = "lights" if patch.startswith("GLOW") else patch
        pts, faces = shape
        pts = np.asarray(pts, float) * scale
        corner, normal, face = solid(pts, faces, 0.0 if self.far else bevel, soft)
        glow = patch.startswith("GLOW")
        uv = np.zeros((len(corner), 2)) if glow else self.map(corner, face, patch, zoom)
        tint = np.ones(len(corner)) if colours is None else np.full(len(corner), colours[0]) if len(colours) == 1 else nearest(corner, pts, np.asarray(colours, float))
        self.place(patch, corner, normal, uv, tint, at, rot, mirror)

    def lathe(self, profile, patch, sides=24, axis="y", at=(0, 0, 0), rot=(0, 0, 0), mirror=False, fine=False, along=False, soft=38.0, zoom=1.0, colours=None, phase=0.0):
        """Spin a (radius, height) outline. `along` runs the patch lengthwise instead of around."""
        if self.far:
            if fine:
                return
            patch, sides = "lights" if patch.startswith("GLOW") else patch, max(6, sides // 3)
        prof = np.array(profile, float)
        a = np.linspace(0, 2 * math.pi, sides + 1) + math.radians(phase)
        run = np.r_[0, np.cumsum(np.linalg.norm(np.diff(prof, axis=0), axis=1))]
        girth = 2 * math.pi * prof[:, 0].max()
        tris, uvs, tint = [], [], []
        col = np.ones(len(prof)) if colours is None else np.array(colours, float)

        def at_(i, k):
            r, h = prof[i]
            # A counter-clockwise turn seen from the tip of the axis.
            p = (r * math.sin(a[k]), h, r * math.cos(a[k])) if axis == "y" else (r * math.cos(a[k]), r * math.sin(a[k]), h) if axis == "z" else (h, r * math.cos(a[k]), r * math.sin(a[k]))
            return p, (k / sides * girth, run[i]), col[i]

        for i in range(len(prof) - 1):
            for k in range(sides):
                quad = [at_(i, k), at_(i, k + 1), at_(i + 1, k + 1), at_(i + 1, k)]
                for t in ((0, 1, 2), (0, 2, 3)):
                    p = [np.array(quad[c][0]) for c in t]
                    if np.linalg.norm(np.cross(p[1] - p[0], p[2] - p[0])) < 1e-10:
                        continue
                    tris += p
                    uvs += [quad[c][1] for c in t]
                    tint += [quad[c][2] for c in t]
        corner = np.array(tris)
        normal = smooth(corner, soft)
        flat = np.array(uvs)
        if along:
            flat = np.stack([flat[:, 1], np.abs(flat[:, 0] / girth * 2 - 1) * girth / 2], 1)
        uv = np.zeros((len(corner), 2)) if patch.startswith("GLOW") else self.fit(flat, patch, zoom)
        self.place(patch, corner, normal, uv, np.array(tint), at, rot, mirror)

    def place(self, patch, corner, normal, uv, tint, at, rot, mirror):
        """From afar the whole module is one piece in one material, too small to turn or to glow."""
        if self.far:
            tint = np.ones(len(corner))
            patch = "white"
            at = np.array(at, float) + (self.pivot if self.group == "head" else 0)
        kind = patch if patch.startswith("GLOW") else "SKIN" if patch in ("white", "grey", "accent", "black", "plain") else "MECH"
        m, group = turn(rot), "far" if self.far else self.group
        p, n = corner @ m.T + np.array(at, float), normal @ m.T
        self.parts.append((group, kind, p, n, uv, tint))
        if mirror:
            flip = np.array([-1, 1, 1])
            order = np.arange(len(p)).reshape(-1, 3)[:, ::-1].reshape(-1)
            self.parts.append((group, kind, (p * flip)[order], (n * flip)[order], uv[order], tint[order]))

    # ---- texture ----
    def map(self, corner, face, patch, zoom):
        """Lay each side of a shape flat on the patch, seen straight on."""
        uv = np.zeros((len(corner), 2))
        side = np.argmax(np.abs(face) * np.array([1.0, 1.02, 0.98]), 1)
        for axis, (a, b) in enumerate(((2, 1), (2, 0), (0, 1))):
            for sign in (False, True):
                on = np.repeat((side == axis) & ((face[:, axis] < 0) == sign), 3)
                if on.any():
                    uv[on] = self.fit(np.stack([corner[on, a], corner[on, b]], 1), patch, zoom)
        return uv

    def fit(self, flat, patch, zoom):
        density = self.style["density"] * UNIT / zoom
        lo, size = flat.min(0), np.maximum(np.ptp(flat, axis=0), 1e-6)
        where = self.style[patch if patch != "plain" else "white"]
        if isinstance(where, tuple):          # a strip: free sideways, held between its top and bottom
            top, foot = where[0] + 2, where[1] - 2
            k = min(density, (foot - top) / size[1], SHEET * 0.96 / size[0])
            x = self.dice.uniform(0, SHEET - size[0] * k)
            y = top + self.dice.uniform(0, max(foot - top - size[1] * k, 0))
            return (np.array([x, y]) + (flat - lo) * k) / SHEET
        i = self.turns.get(patch, 0)
        self.turns[patch] = i + 1
        x0, y0, x1, y1 = where[i % len(where)]
        room = np.array([x1 - x0 - 2, y1 - y0 - 2], float)
        if (size[1] > size[0]) != (room[1] > room[0]):
            flat, lo, size = flat[:, ::-1], lo[::-1], size[::-1]
        k = min(density, *(room / size))
        return (np.array([x0 + 1, y0 + 1]) + self.dice.uniform(0, 1, 2) * (room - size * k) + (flat - lo) * k) / SHEET

    # ---- light ----
    def shade(self, rays=20, reach=0.9):
        """Darken what sits in corners. Returns one brightness per corner of every part."""
        pts = np.vstack([p[2] + (self.pivot if p[0] == "head" and not self.far else 0) for p in self.parts if not p[1].startswith("GLOW")])
        ground = np.array([[-9, 0, -9], [-9, 0, 9], [9, 0, 9], [-9, 0, -9], [9, 0, 9], [9, 0, -9]], float)
        verts = pts if self.round else np.vstack([pts, ground])
        tree = BVHTree.FromPolygons([Vector(v) for v in verts], np.arange(len(verts)).reshape(-1, 3).tolist())
        i = np.arange(rays) + 0.5
        up, spin = np.sqrt(1 - i / rays), math.pi * (1 + 5 ** 0.5) * i
        out = np.sqrt(1 - up * up)
        fan = np.stack([np.cos(spin) * out, np.sin(spin) * out, up], 1)
        shades = []
        for part in self.parts:
            p, n = part[2] + (self.pivot if part[0] == "head" and not self.far else 0), part[3]
            if part[1].startswith("GLOW"):
                shades.append(part[5])
                continue
            key, back = np.unique(np.round(np.hstack([p, n]), 3), axis=0, return_inverse=True)
            d = key[:, 3:] / (np.linalg.norm(key[:, 3:], axis=1, keepdims=True) + 1e-9)
            a = np.cross(d, np.where(np.abs(d[:, 1:2]) < 0.9, (0, 1, 0), (1, 0, 0)))
            a /= np.linalg.norm(a, axis=1, keepdims=True)
            ways = fan @ np.stack([a, np.cross(d, a), d], 1)
            starts, hit = (key[:, :3] + d * 0.012).tolist(), tree.ray_cast
            light = np.array([sum(1 - r[3] / reach for r in (hit(o, w, reach) for w in ws) if r[0] is not None) for o, ws in zip(starts, ways.tolist())]) / rays
            tone = np.clip(1 - 1.15 * light, 0.22, 1)
            under = 1 if self.round else np.clip(1 + key[:, 1] * 1.5, 0.35, 1)       # what is sunk into the hull
            shades.append((tone * under)[back.reshape(-1)] * part[5])
        return shades


# ---- meshing -----------------------------------------------------------------
def solid(pts, faces, bevel, soft):
    """Bevel, cut into triangles, and smooth what is nearly flat. Returns corners, normals, face normals."""
    bm = bmesh.new()
    verts = [bm.verts.new(p) for p in pts]
    for f in faces:
        try:
            bm.faces.new([verts[i] for i in f])
        except ValueError:
            pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bevel:
        sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > 0.5]
        bmesh.ops.bevel(bm, geom=sharp, offset=bevel, offset_type="OFFSET", segments=1, profile=0.6, affect="EDGES", clamp_overlap=True)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    corner = np.array([[l.vert.co[:] for l in f.loops] for f in bm.faces], float).reshape(-1, 3)
    bm.free()
    corner = corner.reshape(-1, 3, 3)
    n = np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0])
    keep = np.linalg.norm(n, axis=1) > 1e-9
    corner, n = corner[keep], n[keep]
    face = n / np.linalg.norm(n, axis=1, keepdims=True)
    flat = corner.reshape(-1, 3)
    return flat, smooth(flat, soft), face


def smooth(corner, soft):
    """Corner normals: neighbours within `soft` degrees, the larger faces weighing more."""
    tri = corner.reshape(-1, 3, 3)
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    size = np.linalg.norm(n, axis=1, keepdims=True)
    unit = n / np.maximum(size, 1e-12)
    _, weld = np.unique(np.round(corner, 4), axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    order = np.argsort(weld, kind="stable")
    cuts = np.flatnonzero(np.diff(weld[order])) + 1
    out = np.empty_like(corner)
    limit = math.cos(math.radians(soft))
    for group in np.split(order, cuts):
        f = group // 3
        u, w = unit[f], size[f]
        near = (u @ u.T) > limit
        total = near.astype(float) @ (u * w)
        out[group] = total / (np.linalg.norm(total, axis=1, keepdims=True) + 1e-12)
    return out


def nearest(corner, pts, values):
    """Colours follow the points they were given for, through the bevel."""
    out = np.empty(len(corner))
    for s in range(0, len(corner), 512):
        d = ((corner[s:s + 512, None] - pts[None]) ** 2).sum(2)
        out[s:s + 512] = values[np.argmin(d, 1)]
    return out
