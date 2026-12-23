"""Lunar Rift: the excavated complex, built from its lane plan.

The plan (lanes, craters, tunnels) is the one the map has always played on. Its
outline is traced from a smooth distance field, and everything that stands on
that outline - wall sections, ledge, rock, collision - is swept along it, so
surfaces keep even texels and clean lines whichever way the canyon turns.
The whole map is its own twin under a half turn.
"""
import numpy as np

import props
from mesh import Mesh, SHEET, place, unit, vec

EXT = 384.0
TOP = 80.0                       # rock rim; the arena's ceiling is 74
TEAM, MID = ((0.0, -255.0), 105.6, 4.0), ((0.0, 0.0), 91.6, -8.0)
FACE = 3.0                       # wall face, past the lane's nominal edge
_LANES = [([(0, -166), (0, -143)], 30, 2), ([(0, -143), (22, -120), (0, -98)], 34, 0), ([(0, -98), (0, -80)], 32, -4),
          ([(-88, -247), (-108, -225)], 30, 2), ([(88, -247), (108, -225)], 30, 2),
          ([(-108, -225), (-210, -145), (-252, 0), (-210, 145), (-108, 225)], 36, 0)]
turn = lambda p: [(-x, -z) for x, z in p]
LANES = _LANES + [(turn(p), w, f) for p, w, f in _LANES]
CRATERS = [TEAM, ((0.0, 255.0), TEAM[1], TEAM[2]), MID]
TUNNELS = [((-205, -95), (-68, -68)), ((-205, 95), (-68, 68)), ((205, 95), (68, 68)), ((205, -95), (68, -68))]
BORE_Y, BORE = 12.0, 7.8         # tunnel axis height; floor to axis


# ---- the plan as a field ----------------------------------------------------
def smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def _seg(x, z, a, b):
    ax, az, bx, bz = *a, *b
    t = np.clip(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1)
    return np.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t)


def features(x, z):
    """(distance past the feature's edge, floor height) of every lane and crater."""
    for pts, w, f in LANES:
        d = None
        for a, b in zip(pts, pts[1:]):
            s = _seg(x, z, a, b)
            d = s if d is None else smin(d, s, 14)
        yield d - w / 2, f
    for (cx, cz), r, f in CRATERS:
        yield np.hypot(x - cx, z - cz) - r, f


def over(x, z):
    """Distance past the wall face: negative in the open, positive in rock."""
    d = None
    for e, _ in features(x, z):
        d = e if d is None else smin(d, e, 18)
    return d - FACE


def ground(x, z):
    top = bottom = 0
    for e, f in features(x, z):
        w = np.maximum(0, 9 - e) ** 2 + 1e-9
        top, bottom = top + w * f, bottom + w
    return top / bottom


def into_rock(x, z, e=0.75):
    g = np.stack([over(x + e, z) - over(x - e, z), over(x, z + e) - over(x, z - e)], -1)
    return unit(g)


def _hash(i, j, k, seed):
    h = (i.astype(np.int64) * 374761393 + j.astype(np.int64) * 668265263 + k.astype(np.int64) * 2147483647 + seed * 974711) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / 0xFFFFFF


def _value(x, y, z, seed):
    i, j, k = np.floor(x), np.floor(y), np.floor(z)
    u, v, w = (t * t * (3 - 2 * t) for t in (x - i, y - j, z - k))
    out = 0
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                out = out + _hash(i + a, j + b, k + c, seed) * (u if a else 1 - u) * (v if b else 1 - v) * (w if c else 1 - w)
    return out * 2 - 1


def noise(x, y, z, size, seed):
    """Value noise, -1..1, equal at both ends of a half turn."""
    x, y, z = (np.asarray(t, float) / size for t in (x, y, z))
    return (_value(x, y, z, seed) + _value(-x, y, -z, seed)) * 0.62


# ---- the outline ------------------------------------------------------------
class Loop:
    """One closed wall line, walked so that rock is ahead when `right` is to the right."""

    def __init__(self, pts):
        for _ in range(2):
            pts = (np.roll(pts, 1, 0) + 2 * pts + np.roll(pts, -1, 0)) / 4
            pts = pts - into_rock(*pts.T) * over(*pts.T)[:, None]
        n = into_rock(*pts.T)
        t = np.roll(pts, -1, 0) - pts
        if (t[:, 0] * n[:, 1] - t[:, 1] * n[:, 0]).sum() < 0:
            pts = pts[::-1]
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.roll(pts, -1, 0) - pts, axis=1))])
        self.length = s[-1]
        self.count = int(round(self.length))
        self.s = np.linspace(0, self.length, self.count, endpoint=False)
        p = np.stack([np.interp(self.s, s, np.append(pts[:, k], pts[0, k])) for k in (0, 1)], 1)
        n = into_rock(*p.T, e=3.0)
        for _ in range(5):
            n = unit(np.roll(n, 1, 0) + 2 * n + np.roll(n, -1, 0))
        self.p, self.n = p, n
        self.base = ground(*p.T)
        self.depth = self._depth()

    def _depth(self, reach=60.0):
        """How far back things may stand before they fold over a tight corner, or
        come out of the far side of the ridge behind."""
        o = np.arange(2.0, reach, 1.0)
        d = np.stack([over(*(self.p + self.n * k).T) for k in o])
        short = d < 0.72 * o[:, None]
        m = np.where(short.any(0), o[np.argmax(short, 0)], reach)
        t = np.roll(self.p, -1, 0) - np.roll(self.p, 1, 0)
        closing = -((np.roll(self.n, -1, 0) - np.roll(self.n, 1, 0)) * t).sum(1) / (t * t).sum(1)
        m = np.minimum(m, 0.85 / np.maximum(closing, 1e-6))
        k = 8
        m = np.min([np.roll(m, i) for i in range(-k, k + 1)], 0)
        return np.maximum(np.mean([np.roll(m, i) for i in range(-k, k + 1)], 0) * 0.9, 1.5)

    def rein(self, s, o):
        """Offsets o into the rock at s, held softly within the depth there."""
        m = self._at(self.depth, np.asarray(s, float))
        return np.where(o > 0, o * m / (np.maximum(o, 0) ** 4 + m ** 4) ** 0.25, o)

    def _at(self, a, s):
        f = np.mod(s, self.length) / self.length * self.count
        i = np.floor(f).astype(int) % self.count
        w = (f - np.floor(f))
        b = a[(i + 1) % self.count]
        return a[i] * (1 - (w[:, None] if a.ndim > 1 else w)) + b * (w[:, None] if a.ndim > 1 else w)

    def frame(self, s):
        s = np.atleast_1d(np.asarray(s, float))
        return self._at(self.p, s), unit(self._at(self.n, s)), self._at(self.base, s)

    def bend(self, s0, lift=0.0):
        """Placement for a straight section: x along the wall, y up, z into the rock."""
        def fn(p, d):
            c, n, _ = self.frame(s0 + p[:, 0])
            p = np.stack([p[:, 0], p[:, 1], self.rein(s0 + p[:, 0], p[:, 2])], 1)
            q = np.stack([c[:, 0] + n[:, 0] * p[:, 2], p[:, 1] + lift, c[:, 1] + n[:, 1] * p[:, 2]], 1)
            m = np.stack([n[:, 1] * d[:, 0] + n[:, 0] * d[:, 2], d[:, 1], -n[:, 0] * d[:, 0] + n[:, 1] * d[:, 2]], 1)
            return q, unit(m)
        return fn

    def nearest(self, x, z):
        return self.s[np.argmin(np.hypot(self.p[:, 0] - x, self.p[:, 1] - z))]


def outline(cell=2.0):
    g = np.arange(-EXT, EXT + cell / 2, cell)
    X, Z = np.meshgrid(g, g, indexing="ij")
    F = over(X, Z)
    inside = F < 0
    ends = {}

    def cut(i, j, k, l):
        a, b = F[i, j], F[k, l]
        f = a / (a - b)
        return (g[i] + (g[k] - g[i]) * f, g[j] + (g[l] - g[j]) * f)

    for i, j in zip(*np.where((inside[:-1, :-1] != inside[1:, :-1]) | (inside[:-1, :-1] != inside[:-1, 1:]) | (inside[1:, 1:] != inside[1:, :-1]) | (inside[1:, 1:] != inside[:-1, 1:]))):
        c = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
        hit = [((min(a, b), max(a, b)), cut(*min(a, b), *max(a, b))) for a, b in zip(c, c[1:] + c[:1]) if inside[a] != inside[b]]
        for k in range(0, len(hit) - 1, 2):
            (ka, pa), (kb, pb) = hit[k], hit[k + 1]
            ends.setdefault(ka, [pa]).append(kb)
            ends.setdefault(kb, [pb]).append(ka)
    loops, seen = [], set()
    for start in ends:
        if start in seen:
            continue
        run, at, prev = [], start, None
        while at not in seen:
            seen.add(at)
            run.append(ends[at][0])
            nxt = [k for k in ends[at][1:] if k != prev and k not in seen]
            prev, at = at, nxt[0] if nxt else start
        loops.append(Loop(np.array(run)))
    return sorted(loops, key=lambda l: -l.length)


# ---- wall sections ----------------------------------------------------------
def buttress(m, x, h, tall):
    w = 1.7 if tall else 1.1
    m.solid_box((x - w, -8, -1.5), (x + w, h + 2.3, 7))
    m.box((x - w, -8, -1.5), (x + w, h + 0.8, 7), side="paint", top="steel", bevel=0.35, skip="Zy", tile=None, seg=9, v=(0.1, 0.9))
    m.box((x - w * 0.5, 2.6, -1.85), (x + w * 0.5, h - 2.4, -1.4), side="dark", top=None, bevel=0, skip="Z", seg=20)
    y0, y1 = (h * 0.42, h * 0.62) if tall else (h * 0.4, h * 0.75)
    m.bar(vec(x - 0.22, y0, -1.9), vec(x + 0.22, y0, -1.9), vec(x + 0.22, y1, -1.9), vec(x - 0.22, y1, -1.9))


def flood(m, h, power):
    """A floodlight on the buttress, turned down onto the lane."""
    m.box((-0.9, h + 0.8, -2.0), (0.9, h + 2.3, -0.4), side="dark", top="steel", back="white", bevel=0.12, skip="Zy", seg=9)
    m.lamp((0, h + 1.6, -2.6), (0, -0.72, -0.7), 2.2, "white", power)


def tall_wall(L, kind, accent):
    """26 high: the walls of the bases and the reactor crater."""
    m, h = Mesh(), 26.0
    a, b = 1.1, L - 1.1
    m.quad(vec(a, -8, -1.1), vec(b, -8, -1.1), vec(b, -2, -1.1), vec(a, -2, -1.1), row="dark", seg=8)
    m.box((a, -2, -1.1), (b, 3.0, 1), side="trim", top="steel", bevel=0.2, skip="ZxXy", seg=8, v=(0, 1))
    low, high = (("hull", "tech"), ("tech", "hull"), ("hull", "hull"))[kind]
    m.quad(vec(a, 3, 0), vec(b, 3, 0), vec(b, 11, 0), vec(a, 11, 0), row=low, seg=8, u0=kind * 0.3)
    m.quad(vec(a, 11, 0), vec(b, 11, 0), vec(b, 11, 1.2), vec(a, 11, 1.2), row="steel", seg=8)
    m.quad(vec(a, 11, 1.2), vec(b, 11, 1.2), vec(b, 14, 1.2), vec(a, 14, 1.2), row="cable", seg=8)
    m.box((a, 14, -0.3), (b, 14.9, 1.4), side="steel", top="steel", bottom="dark", bevel=0.15, skip="ZxX", seg=8)
    m.quad(vec(a, 14.9, 0.2), vec(b, 14.9, 0.2), vec(b, 22, 1.2), vec(a, 22, 1.2), row=high, seg=8, u0=0.15 + kind * 0.25)
    m.quad(vec(a, 22, 1.2), vec(b, 22, 1.2), vec(b, 22.5, 1.2), vec(a, 22.5, 1.2), row=accent, seg=12)
    m.box((a, 22.5, -1.0), (b, 26, 7), side="trim", top="deck", bottom="dark", bevel=0.25, skip="ZxX", seg=8)
    if kind == 0:
        c = L / 2
        m.box((c - 4, 3.4, -0.7), (c + 4, 10.4, 0.2), side="steel", front=None, back="hull", bevel=0.3, skip="Z", u0=0.47, seg=8)
    elif kind == 1:
        for x in (L * 0.3, L * 0.5, L * 0.7):
            m.tube((x, 3, -0.1), (x, 10.4, -0.1), 1.15, n=10, row="trim", tile=3.7, seg=9, caps=(None, "steel"))
    else:
        for x in np.linspace(a + 2.2, b - 2.2, 5):
            m.box((x - 1.3, 16.6, 0.0), (x + 1.3, 18.4, 1.2), side="dark", back="white", bevel=0.1, skip="Z", seg=20)
    buttress(m, 0, h, True)
    m.lamp((L / 2, 21.4, -2.4), (0, -1, 0.05), (L * 0.8, 1.2), "white", 900)
    m.lamp((L / 2, 2.0, -6), (0, 1, 0.6), (L * 0.6, 1), accent, 300)
    flood(m, h, 1500)
    return m


def low_wall(L, kind, accent):
    """12 high: the flank lanes, where rock takes over sooner."""
    m, h = Mesh(), 12.0
    a, b = 0.5, L - 0.5
    m.quad(vec(a, -8, -0.9), vec(b, -8, -0.9), vec(b, -2, -0.9), vec(a, -2, -0.9), row="dark", seg=8)
    m.box((a, -2, -0.9), (b, 2.4, 1), side="trim", top="steel", bevel=0.2, skip="ZxXy", seg=8)
    m.quad(vec(a, 2.4, 0), vec(b, 2.4, 0), vec(b, 9.0, 0.7), vec(a, 9.0, 0.7), row="hull" if kind else "tech", seg=8, u0=kind * 0.37)
    m.quad(vec(a, 9.0, 0.7), vec(b, 9.0, 0.7), vec(b, 9.4, 0.7), vec(a, 9.4, 0.7), row="white" if kind else "amber", seg=12)
    m.box((a, 9.4, -0.8), (b, h, 7), side="trim", top="deck", bottom="dark", bevel=0.25, skip="ZxX", seg=8)
    buttress(m, 0, h, False)
    m.lamp((L / 2, 8.8, -1.3), (0, -1, -0.25), (L * 0.8, 0.6), "white" if kind else "amber", 420 if kind else 380)
    flood(m, h, 800)
    return m


def octagon(hw, hh, cut=0.42):
    """Clockwise from the top left, as seen looking into the rock."""
    return np.array([(-hw * cut, hh), (hw * cut, hh), (hw, hh * cut), (hw, -hh * cut), (hw * cut, -hh), (-hw * cut, -hh), (-hw, -hh * cut), (-hw, hh * cut)])


GATE = 32.0
MOUTH = octagon(10.4, BORE + 0.4)


def gate():
    """A tunnel mouth in the wall. Heights are the arena's own, not the lane's."""
    m, c, h = Mesh(), GATE / 2, 27.0
    lip = MOUTH + [c, BORE_Y]
    ring = octagon(13.2, BORE + 3.0) + [c, BORE_Y]
    out = np.array([(8, h - 3), (GATE - 8, h - 3), (GATE - 1.6, 18), (GATE - 1.6, 6), (GATE - 8, -12), (8, -12), (1.6, 6), (1.6, 18)], float)
    ply = lambda o, z: np.array([(x, y, z) for x, y in o])
    # Hole to collar to wall, a ring at a time.
    m.loft([ply(lip, 1.4), ply(lip, -2.2)], "steel", inward=True)
    for a, b, za, zb, row in ((MOUTH * 1.03 + [c, BORE_Y], MOUTH * 1.075 + [c, BORE_Y], -2.3, -2.3, "amber"), (lip, ring, -2.2, -2.2, "paint"), (ring, ring, -2.2, 0.0, "steel"), (ring, out, 0.0, 0.0, "tech")):
        p, q = ply(a, za), ply(b, zb)
        for i in range(8):
            j = (i + 1) % 8
            m.quad(p[i], p[j], q[j], q[i], row=row, seg=9, u0=0.1)
    # Fill the corners the octagon leaves.
    for x0, x1 in ((1.6, 8.0), (GATE - 8.0, GATE - 1.6)):
        m.quad(vec(x0, 18, 0.02), vec(x1, 18, 0.02), vec(x1, h - 3, 0.02), vec(x0, h - 3, 0.02), row="hull", seg=9)
        m.quad(vec(x0, -12, 0.02), vec(x1, -12, 0.02), vec(x1, 6, 0.02), vec(x0, 6, 0.02), row="hull", seg=9, tile=9)
    m.box((1.6, h - 3, -1.2), (GATE - 1.6, h, 7), side="trim", top="deck", bottom="dark", bevel=0.25, skip="ZxX", seg=9)
    for x in (0.0, GATE):
        m.box((x - 2.2, -12, -2.6), (x + 2.2, h + 3, 7), side="paint", top="steel", bevel=0.5, skip="Zy", seg=14, v=(0.1, 0.9))
        m.solid_box((x - 2.2, -12, -2.6), (x + 2.2, h + 3, 7))
        m.box((x - 1.0, 4, -3.0), (x + 1.0, h - 1, -2.5), side="dark", top="steel", bevel=0.1, skip="Z", seg=30)
        for y in (9, 15, 21):
            m.bar(vec(x - 0.45, y, -3.05), vec(x + 0.45, y, -3.05), vec(x + 0.45, y + 2.4, -3.05), vec(x - 0.45, y + 2.4, -3.05), "amber")
    for s in (-1, 1):
        m.lamp((c + s * 12, 20, -5), (-s * 0.5, -0.8, 0.5), 3, "white", 900)
        m.lamp((c + s * 11.5, BORE_Y, -3.4), (0, 0, -1), (1, 8), "amber", 260)
    # Solid: the same collar, flat.
    p, q = ply(lip, -1.6), ply(out + (out - [c, BORE_Y]) * [0.12, 0], -1.6)
    p[4:6, 1] = lip[4:6, 1]
    tri = [t for i in range(8) for t in ((i, (i + 1) % 8, 8 + (i + 1) % 8), (i, 8 + (i + 1) % 8, 8 + i))]
    m.add_solid(np.concatenate([p, q]), tri)
    r = ply(lip, 1.4)
    m.add_solid(np.concatenate([p, r]), tri)
    for x0, x1 in ((-0.4, 8.0), (GATE - 8.0, GATE + 0.4)):
        for y0, y1 in ((18, h), (-12, 6)):
            m.add_solid([(x0, y0, -1.6), (x1, y0, -1.6), (x1, y1, -1.6), (x0, y1, -1.6)], [(0, 1, 2), (0, 2, 3)])
    m.add_solid([(-0.4, h - 3, -1.6), (GATE + 0.4, h - 3, -1.6), (GATE + 0.4, h, -1.6), (-0.4, h, -1.6)], [(0, 1, 2), (0, 2, 3)])
    return m


# ---- assembly ---------------------------------------------------------------
class Wall:
    """What each stretch of a loop wears: (start, length, kind)."""

    def __init__(self, loop, gates):
        self.loop, self.parts = loop, []
        cuts = sorted(gates)
        if not cuts:
            cuts, stretches = [], [(0.0, loop.length)]
        else:
            stretches = [((g + GATE / 2), (n - GATE / 2) if n > g else (n + loop.length - GATE / 2)) for g, n in zip(cuts, cuts[1:] + cuts[:1])]
        for g in cuts:
            self.parts.append((g - GATE / 2, GATE, "gate"))
        for a, b in stretches:
            count = max(1, int(round((b - a) / 24)))
            if not cuts:
                count += count % 2
            for k in range(count):
                L = (b - a) / count
                s = a + k * L
                x, z = loop.frame(s + L / 2)[0][0]
                tall = min(np.hypot(x, z + 255) - 125, np.hypot(x, z - 255) - 125, np.hypot(x, z) - 112) < 0
                self.parts.append((s, L, "tall" if tall else "low"))

    def level(self, s, L):
        """A section stands level, on the highest ground it crosses; its plinth runs down to the rest."""
        return float(self.loop.frame(np.linspace(s, s + L, 7))[2].max())

    def crown(self, s):
        """Height of the top of the built wall at s, a little early at every step down."""
        out = np.full(len(s), np.inf)
        for a, L, kind in self.parts:
            near = np.mod(s - a + 5, self.loop.length) <= L + 10
            out = np.where(near, np.minimum(out, 27.0 if kind == "gate" else self.level(a, L) + (26 if kind == "tall" else 12)), out)
        return out


BENCHES = (0.32, 0.64)           # quarry terraces, as fractions of the rock's height


def lean(y, crown):
    """How far back the rock stands at height y above a wall that ends at `crown`."""
    f = np.clip((y - crown) / np.maximum(TOP - crown, 1), 0, 1)
    benches = sum(np.clip((f - b) / 0.03, 0, 1) for b in BENCHES)
    return 5.2 + 3.2 * f + 3.0 * benches


def relief(c, n, y, f, crown):
    """Offset of the rock face behind the wall line, at heights y (fraction f of the way up)."""
    X, Z = np.broadcast_to(c[:, 0] + n[:, 0] * 8, y.shape), np.broadcast_to(c[:, 1] + n[:, 1] * 8, y.shape)
    bulge = 3.4 * noise(X, y * 0.5, Z, 34, 1) + 1.9 * noise(X, y * 0.8, Z, 12, 2) + 0.8 * noise(X, y, Z, 5.5, 3)
    return np.maximum(lean(y, crown) + bulge * np.clip(f * 6, 0.25, 1), 2.6)


def rock(m, wall):
    loop = wall.loop
    levels = np.array([0, 0.1, 0.21, 0.31, 0.355, 0.44, 0.54, 0.63, 0.675, 0.77, 0.88, 1.0])
    cols, rows = int(round(loop.length / 3.4)), len(levels) - 1
    s = np.linspace(0, loop.length, cols + 1)
    c, n, _ = loop.frame(s)
    crown = wall.crown(s)
    f = levels[:, None]
    y = (crown - 1.6) * (1 - f) + TOP * f
    o = relief(c, n, y, f, crown)
    tile = 25.0
    turns = round(loop.length / tile)
    y = np.concatenate([y, np.full((1, cols + 1), TOP + 0.6), np.full((1, cols + 1), TOP)])
    o = np.concatenate([o, o[-1:] + 7, o[-1:] + 26])
    o = loop.rein(s, o)
    v = np.concatenate([y[:-2] + o[:-2] * 0.8, y[-3:-2] + 16, y[-3:-2] + 35]) / tile
    pos = np.stack([c[:, 0] + n[:, 0] * o, y, c[:, 1] + n[:, 1] * o], -1)
    e1 = np.empty_like(pos)
    e1[:, 1:-1] = pos[:, 2:] - pos[:, :-2]
    e1[:, 0] = e1[:, -1] = pos[:, 1] - pos[:, -2]
    e2 = np.gradient(pos, axis=0)
    nrm = -unit(np.cross(e1, e2))
    uv = np.stack([np.broadcast_to(s / loop.length * turns, y.shape), -v], -1)
    m._grid("ROCK", pos.reshape(-1, 3), uv.reshape(-1, 2), cols, rows + 2, nrm=nrm.reshape(-1, 3))
    # Solid: a coarser sheet just proud of the drawn rock, closed onto the ledge.
    cs = np.linspace(0, loop.length, int(round(loop.length / 6.4)) + 1)
    c, n, base = loop.frame(cs)
    crown = wall.crown(cs)
    g = levels[[0, 2, 3, 4, 6, 7, 8, 10, 11], None]
    hs = (crown - 1.6) * (1 - g) + (TOP + 4) * g
    off = [np.full(len(cs), -1.0), *loop.rein(cs, relief(c, n, hs, g, crown)) - 0.7]
    sheet(m, c, n, off, [crown, crown, *hs[1:]])


def sheet(m, c, n, off, ys):
    k, w = len(ys), len(c)
    p = np.stack([np.stack([c[:, 0] + n[:, 0] * o, y, c[:, 1] + n[:, 1] * o], -1) for o, y in zip(off, ys)]).reshape(-1, 3)
    i = (np.arange(w - 1)[None] + np.arange(k - 1)[:, None] * w).ravel()
    m.add_solid(p, np.concatenate([np.stack([i, i + w + 1, i + 1], 1), np.stack([i, i + w, i + w + 1], 1)]))


def walls(m, loops):
    crossings = {id(l): [] for l in loops}
    bores = []
    for a, b in TUNNELS:
        a, b = np.array(a, float), np.array(b, float)
        d = unit(b - a)
        mid = (a + b) / 2
        ends = []
        for sign in (-1, 1):
            t = np.arange(0, 140, 0.1)
            q = mid + sign * d * t[:, None]
            hit = q[np.argmax(over(*q.T) < 0)]
            loop = min(loops, key=lambda l: np.min(np.hypot(*(l.p - hit).T)))
            s = loop.nearest(*hit)
            crossings[id(loop)].append(s)
            ends.append((loop, s, hit))
        bores.append((ends, d))
    built = []
    for loop in loops:
        w = Wall(loop, crossings[id(loop)])
        built.append(w)
        for k, (s, L, kind) in enumerate(sorted(w.parts)):
            if kind == "gate":
                m.merge(gate(), loop.bend(s))
                continue
            z = loop.frame(s + L / 2)[0][0][1]
            x = loop.frame(s + L / 2)[0][0][0]
            accent = "amber" if np.hypot(x, z) < 130 else ("blue" if z < 0 else "red")
            part = tall_wall(L, k % 3, accent) if kind == "tall" else low_wall(L, k % 2, accent)
            level = w.level(s, L)
            m.merge(part, loop.bend(s, level))
            cs = np.linspace(s, s + L, 5)
            c, n, base = loop.frame(cs)
            h = 26 if kind == "tall" else 12
            sheet(m, c, n, [np.full(5, -1.0)] * 2, [base - 4, np.full(5, level + h)])
        rock(m, w)
    for ends, d in bores:
        tunnel(m, ends, d)
    return built


def bore_ring(centre, side, r, grow=0.0):
    o = octagon(BORE + grow, BORE + grow)
    return np.stack([centre[0] + side[0] * o[:, 0], BORE_Y + o[:, 1], centre[1] + side[1] * o[:, 0]], 1)


def tunnel(m, ends, d):
    (la, sa, pa), (lb, sb, pb) = ends
    side = np.array([d[1], -d[0]])                      # to the right, looking along d
    length = np.linalg.norm(pb - pa)
    rows = ["tech", "dark", "hull", "tech", "deck", "tech", "hull", "dark"]
    inset = 9.0
    for loop, s, hit, sign in ((la, sa, pa, 1), (lb, sb, pb, -1)):
        lip = MOUTH + [GATE / 2, BORE_Y]
        q = np.array([(x, y, 1.4) for x, y in lip])
        q, _ = loop.bend(s - GATE / 2)(q, q)
        if sign < 0:                                    # seen from the far side: swap left and right
            q = q[[1, 0, 7, 6, 5, 4, 3, 2]]
        r = bore_ring(hit + d * sign * inset, side, BORE)
        m.loft([q, r], rows=rows, inward=True, seg=5)
        m.add_solid(np.concatenate([q, r]), [t for i in range(8) for t in ((i, (i + 1) % 8, 8 + (i + 1) % 8), (i, 8 + (i + 1) % 8, 8 + i))])
    bays = max(2, int(round((length - 2 * inset) / 12)))
    ts = np.linspace(inset, length - inset, bays + 1)
    rings = [bore_ring(pa + d * t, side, BORE) for t in ts]
    m.loft(rings, rows=rows, inward=True, seg=4.5)
    for a, b in zip(rings[::2], rings[2::2] if len(rings) % 2 else rings[2::2] + [rings[-1]]):
        m.add_solid(np.concatenate([a, b]), [t for i in range(8) for t in ((i, (i + 1) % 8, 8 + (i + 1) % 8), (i, 8 + (i + 1) % 8, 8 + i))])
    for k, t in enumerate(ts):
        a, b = (bore_ring(pa + d * (t + e), side, BORE) for e in (-0.7, 0.7))
        c, e = (bore_ring(pa + d * (t + x), side, BORE, -0.45) for x in (-0.7, 0.7))
        m.loft([c, e], "paint", inward=True)
        for p, q in ((a, c), (e, b)):
            for i in range(8):
                j = (i + 1) % 8
                f = [p[i], p[j], q[j], q[i]]
                want = -d if p is a else d
                if -np.cross(f[2] - f[0], f[3] - f[1]) @ vec(want[0], 0, want[1]) < 0:
                    f = [f[1], f[0], f[3], f[2]]
                m.quad(*f, row="steel")
    for t0, t1 in zip(ts, ts[1:]):
        mid, half = pa + d * (t0 + t1) / 2, (t1 - t0) / 2 - 1.4
        for s in (-1, 1):
            lo = np.array([side[0] * s * 6.6, 4.9 - 0.55, side[1] * s * 6.6])
            hi = np.array([side[0] * s * 5.75, 5.75, side[1] * s * 5.75])
            along = vec(d[0], 0, d[1]) * half
            base = vec(mid[0], BORE_Y, mid[1])
            f = [base + lo - along, base + lo + along, base + hi + along, base + hi - along]
            if -np.cross(f[2] - f[0], f[3] - f[1]) @ (-lo) < 0:
                f = [f[1], f[0], f[3], f[2]]
            m.quad(*f, row="white")
            m.lamp(base + (lo + hi) / 2 * 0.95, -(lo + hi), (0.8, half * 2), "white", 260)


# ---- ground -----------------------------------------------------------------
def ground_sheet(m):
    cell = 5.0
    g = np.arange(-EXT, EXT + 0.1, cell) + 1.5
    X, Z = np.meshgrid(g, g, indexing="xy")
    f = over(X, Z)
    relief = 0.45 * noise(X, X * 0, Z, 26, 11) + 0.2 * noise(X, X * 0, Z, 9, 12)
    Y = ground(X, Z) + relief * np.clip((paved(X, Z) - 2) / 8, 0, 1)
    k = len(g)
    e = 1.0
    nx = ground(X - e, Z) - ground(X + e, Z)
    nz = ground(X, Z - e) - ground(X, Z + e)
    gy, gx = np.gradient(relief, cell)
    nrm = unit(np.stack([nx / (2 * e) - gx, np.ones_like(X), nz / (2 * e) - gy], -1)).reshape(-1, 3)
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    uv = np.stack([X / 15, -Z / 15], -1).reshape(-1, 2)
    i = (np.arange(k - 1)[None] + np.arange(k - 1)[:, None] * k).ravel()
    keep = np.min(np.stack([f.ravel()[i], f.ravel()[i + 1], f.ravel()[i + k], f.ravel()[i + k + 1]]), 0) < 3
    i = i[keep]
    tri = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
    used, inv = np.unique(tri, return_inverse=True)
    m.add("GROUND", pos[used], nrm[used], uv[used], inv.reshape(-1, 3))
    # Solid ground on a coarser grid, level with the paving.
    cell = 9.0
    g = np.arange(-EXT, EXT + 0.1, cell) + 1.5
    X, Z = np.meshgrid(g, g, indexing="xy")
    f, Y, k = over(X, Z).ravel(), ground(X, Z) + 0.15, len(g)
    i = (np.arange(k - 1)[None] + np.arange(k - 1)[:, None] * k).ravel()
    i = i[np.min(np.stack([f[i], f[i + 1], f[i + k], f[i + k + 1]]), 0) < 4]
    p = np.stack([X, Y, Z], -1).reshape(-1, 3)
    m.add_solid(p, np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)]))


ROADS = [([(0, -214), (0, -143), (20, -120), (0, -98), (0, -46)], 14), ([(-37, -254), (-88, -240), (-112, -222), (-206, -145), (-246, 0), (-206, 145), (-112, 222), (-88, 240), (-37, 254)], 12)]
ROADS += [(turn(p), w) for p, w in ROADS]
PLAZAS = [((0.0, -255.0), 42.0), ((0.0, 255.0), 42.0), ((0.0, 0.0), 47.0)]
APRON = (66.0, -297.0, -262.0)


def smooth_line(pts, step=5.0):
    p = np.array(pts, float)
    for _ in range(4):
        q = np.empty((2 * len(p) - 2, 2))
        q[0::2], q[1::2] = p[:-1] * 0.75 + p[1:] * 0.25, p[:-1] * 0.25 + p[1:] * 0.75
        p = np.concatenate([p[:1], q, p[-1:]])
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    t = np.linspace(0, s[-1], int(round(s[-1] / step)) + 1)
    return np.stack([np.interp(t, s, p[:, 0]), np.interp(t, s, p[:, 1])], 1)


LINES = [(smooth_line(p), w) for p, w in ROADS]


def paved(x, z):
    """Distance to the nearest paving; the ground lies flat beneath it."""
    d = np.full(np.shape(x), 1e9)
    for line, w in LINES:
        for a, b in zip(line[::2], np.append(line[2::2], line[-1:], 0)):
            if np.any(a != b):
                d = np.minimum(d, _seg(x, z, a, b) - w / 2)
    for (cx, cz), r in PLAZAS:
        d = np.minimum(d, np.hypot(x - cx, z - cz) - r)
    for s in (1, -1):
        d = np.minimum(d, np.maximum(np.abs(x) - APRON[0], np.abs(z * s - (APRON[1] + APRON[2]) / 2) - (APRON[2] - APRON[1]) / 2))
    return d


def road(m, line, width):
    t = unit(np.gradient(line, axis=0))
    r = np.stack([t[:, 1], -t[:, 0]], 1)
    y = ground(*line.T)

    def strip(a, b, ya, yb, row, tile=None, seg=6.0, skip=None):
        p = np.stack([line[:, 0] + r[:, 0] * a, y + ya, line[:, 1] + r[:, 1] * a], 1)
        q = np.stack([line[:, 0] + r[:, 0] * b, y + yb, line[:, 1] + r[:, 1] * b], 1)
        u = 0.0
        for i in range(len(line) - 1):
            w = (abs(b - a) or abs(yb - ya)) / max(1, round(abs(b - a) / tile) if tile else 1)
            if not skip or i % skip == 0:
                f = [p[i], p[i + 1], q[i + 1], q[i]]
                m.quad(*f, row=row, tile=tile, seg=seg, u0=u)
            u += np.linalg.norm(line[i + 1] - line[i]) * (256 if row in ("deck", "trim") else 32) / SHEET / w

    h = width / 2
    strip(h, -h, 0.3, 0.3, "deck", tile=4)
    for s in (-1, 1):
        for a, b, ya, yb, row, skip in ((s * h, s * (h + 0.5), 0.3, 0.55, "steel", None), (s * (h + 0.5), s * (h + 1.1), 0.55, 0.55, "steel", None),
                                        (s * (h + 1.1), s * (h + 1.9), 0.55, -0.5, "dark", None), (s * (h + 0.62), s * (h + 0.98), 0.6, 0.6, "white", 3)):
            if s > 0:
                a, b, ya, yb = b, a, yb, ya
            strip(a, b, ya, yb, row, skip=skip)


def disc(m, cx, cz, rings, y, sides=48, height=0.35):
    """Concentric paving. `rings` is (outer radius, row, tile) from the middle out."""
    a = np.linspace(0, 2 * np.pi, sides + 1)
    ca, sa = np.cos(a), np.sin(a)
    r0 = 0.0
    for r1, row, tile in rings:
        px = {"deck": 256, "hull": 512, "tech": 512, "trim": 256, "hazard": 128}.get(row, 32)
        turns = max(1, round(np.pi * (r0 + r1) * px / SHEET / ((r1 - r0) / max(1, round((r1 - r0) / tile) if tile else 1)))) if r0 else 1
        for i in range(sides):
            p = [vec(cx + ca[i + 1] * r0, y + height, cz + sa[i + 1] * r0), vec(cx + ca[i] * r0, y + height, cz + sa[i] * r0),
                 vec(cx + ca[i] * r1, y + height, cz + sa[i] * r1), vec(cx + ca[i + 1] * r1, y + height, cz + sa[i + 1] * r1)]
            p = [p[2], p[3], p[0], p[1]]
            m.quad(*p, row=row, tile=tile, u0=i / sides * turns, seg=7)
        r0 = r1
    for i in range(sides):
        p = [vec(cx + ca[i] * r0, y + height, cz + sa[i] * r0), vec(cx + ca[i + 1] * r0, y + height, cz + sa[i + 1] * r0)]
        q = [vec(cx + ca[i] * (r0 + 1.6), y - 0.4, cz + sa[i] * (r0 + 1.6)), vec(cx + ca[i + 1] * (r0 + 1.6), y - 0.4, cz + sa[i + 1] * (r0 + 1.6))]
        m.quad(q[0], q[1], p[1], p[0], row="steel")


def paving(m):
    for line, w in LINES:
        road(m, line, w)
    for (cx, cz), r in PLAZAS:
        y = float(ground(np.array(cx), np.array(cz)))
        glow = "amber" if cz == 0 else ("blue" if cz < 0 else "red")
        disc(m, cx, cz, [(r * 0.30, "deck", 4), (r * 0.32, "steel", None), (r * 0.62, "deck", 5), (r * 0.64, "steel", None), (r * 0.66, glow, None),
                         (r * 0.68, "steel", None), (r * 0.93, "deck", 5.5), (r * 0.98, "hazard", None), (r, "steel", None)], y)
        for k in range(12):
            a = (k + 0.5) / 12 * 2 * np.pi
            m.lamp((cx + np.cos(a) * r * 0.65, y + 0.9, cz + np.sin(a) * r * 0.65), (0, 1, 0), 2, glow, 60)
            m.lamp((cx + np.cos(a) * r * 0.8, y + 9, cz + np.sin(a) * r * 0.8), (0, -1, 0), 4, "white", 200)
    for s in (1, -1):
        x, z0, z1 = APRON
        a, b = sorted((s * z0, s * z1))
        y = TEAM[2] + 0.22
        m.floor(-x, x, a, b, y=y, row="deck", tile=5.6, seg=8)
        for z in (a, b):
            m.floor(-x, x, z - 0.6, z + 0.6, y=y + 0.02, row="hazard", seg=12)


def split(m, per_side=4):
    """The map in square chunks, so each is drawn only when it is in view."""
    size = 2 * EXT / per_side
    out = [Mesh() for _ in range(per_side ** 2)]
    cell = lambda q: np.clip(np.floor((q + EXT) / size), 0, per_side - 1).astype(int)
    for mat in m.parts:
        p, n, uv, t = m.arrays(mat)
        c = p[t].mean(1)
        where = cell(c[:, 2]) * per_side + cell(c[:, 0])
        picks = [(k, where == k) for k in range(per_side ** 2)]
        for k, pick in picks:
            if pick.any():
                used, inv = np.unique(t[pick], return_inverse=True)
                out[k].parts.setdefault(mat, []).append((p[used], n[used], uv[used], inv.reshape(-1, 3)))
                out[k].source = getattr(out[k], "source", {})
                out[k].source[mat] = used
    for p, t in m.solid:
        c = p[t].mean(1)
        where = cell(c[:, 2]) * per_side + cell(c[:, 0])
        for k in np.unique(where):
            used, inv = np.unique(t[where == k], return_inverse=True)
            out[k].add_solid(p[used], inv.reshape(-1, 3))
    return out


def plateau(m, cell=16.0):
    """The highland behind the rim. Nobody flies there; it closes the view from above."""
    g = np.arange(-EXT, EXT + 0.1, cell)
    X, Z = np.meshgrid(g, g, indexing="xy")
    f, k = over(X, Z).ravel(), len(g)
    i = (np.arange(k - 1)[None] + np.arange(k - 1)[:, None] * k).ravel()
    i = i[np.max(np.stack([f[i], f[i + 1], f[i + k], f[i + k + 1]]), 0) > 24]
    i = i[np.min(np.stack([f[i], f[i + 1], f[i + k], f[i + k + 1]]), 0) > 14]
    pos = np.stack([X, np.full_like(X, TOP - 0.4), Z], -1).reshape(-1, 3)
    tri = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
    m.add("ROCK", pos, np.tile([0.0, 1.0, 0.0], (len(pos), 1)), pos[:, [0, 2]] / 25, tri)


# Where ships line up on a tunnel mouth, from either end.
_APPROACH = [((-226, -90), (-195, -93)), ((-226, 90), (-195, 93)), ((-75, -69), (-30, -28)), ((-75, 69), (-30, 28))]
APPROACHES = _APPROACH + [((-a[0], -a[1]), (-b[0], -b[1])) for a, b in _APPROACH]


def clear_spot(x, z, road=5.5, wall=5.5):
    """The nearest place to (x, z) that is off the paving and out of the walls."""
    g = np.arange(-24, 24.1, 1.0)
    X, Z = np.meshgrid(x + g, z + g)
    ok = (paved(X, Z) > road) & (over(X, Z) < -wall)
    for line in [pts for pts, _, _ in LANES] + [[a, b] for a, b in APPROACHES]:
        for a, b in zip(line, line[1:]):
            ok &= _seg(X, Z, a, b) > 9.5
    assert ok.any(), f"no room near {x}, {z}"
    i = np.argmin(np.where(ok, np.hypot(X - x, Z - z), np.inf))
    return float(X.ravel()[i]), float(Z.ravel()[i])


def yard(m):
    """Stores, plant and masts along the lanes: cover to fight round, clear of the roads."""
    spots = [(-150, -205), (-190, -166), (-206, -128), (-240, -84), (-222, -48), (-262, -30), (-236, 22), (-256, 62), (-212, 118), (-176, 184),
             (-14, -130), (30, -112), (-74, -192), (74, -192), (-74, -290), (-62, 40), (-54, -58), (52, -62)]
    kinds = (props.cargo, props.tanks, props.generator)
    stands = [(kinds[k % 3](), *clear_spot(x, z)) for k, (x, z) in enumerate(spots)] + [(props.mast(), 64.0, 0.0)]
    for part, x, z in stands:
        n = into_rock(np.array(x), np.array(z), 3.0)
        yaw = float(np.arctan2(n[0], n[1]))                 # long side along the wall
        y = float(ground(np.array(x), np.array(z)))
        for t in (0, 1):
            m.merge(part, place(-x if t else x, y, -z if t else z, yaw + t * np.pi))


def weather(mesh, light):
    """Slow tone variation over rock and ground, so their textures never read as tiles."""
    for mat, amount in (("ROCK", 0.24), ("GROUND", 0.2)):
        if mat in mesh.parts:
            p = mesh.arrays(mat)[0].T
            light[mat] = light[mat] * (1 + amount * noise(*p, 55, 21) + amount * 0.6 * noise(*p, 17, 22))[:, None]
    return light


def build():
    m = Mesh()
    loops = outline()
    walls(m, loops)
    ground_sheet(m)
    paving(m)
    plateau(m)
    yard(m)
    return m, loops
