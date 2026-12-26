"""What stands on the ground at Station 33. Each function returns a Mesh in the arena's own
coordinates, except the few that are placed more than once (`gate`, `harvester`)."""
from functools import lru_cache

import numpy as np

import props
import station as st
from mesh import Mesh, place, unit, vec
from rift import smooth_line

TAU = 2 * np.pi


def ground(x, z):
    return float(st.height(x, z))


def turned(m, x, z, prof, n=24, **k):
    """A lathe: prof is (radius, height, row of the band above it), bottom to top."""
    for (r0, y0, row), (r1, y1, _) in zip(prof, prof[1:]):
        m.tube((x, y0, z), (x, y1 if abs(y1 - y0) > 1e-3 else y0 + 0.01, z), r0, r1, n=n, row=row, **k)


# Thin parts wear "hull", never "paint": that strip lies beside the red lamp's, which bleeds into it from afar.
def pipe(m, pts, r, row="hull", n=8, tile=None, collars=9.0):
    """A pipe through corner points, with collars along it."""
    pts = [np.array(p, float) for p in pts]
    for a, b in zip(pts, pts[1:]):
        m.tube(a, b, r, n=n, row=row, tile=tile, seg=12)
        length = np.linalg.norm(b - a)
        w = (b - a) / length
        for s in np.arange(0, length + 0.1, max(collars, length / max(1, round(length / collars)))):
            m.tube(a + w * max(0, s - 0.16), a + w * min(length, s + 0.16), r * 1.22, n=n, row="steel", caps=("dark", "dark"))


def lamp_post(m, x, z, tall=9.0, colour="white", aim=(0, 0), power=520):
    """A light on a pole, leaning over what it lights."""
    y = ground(x, z)
    d = np.array([aim[0] - x, aim[1] - z], float)
    d /= np.linalg.norm(d) + 1e-9
    m.box((x - 0.5, y - 0.6, z - 0.5), (x + 0.5, y + 0.9, z + 0.5), side="hazard", top="steel", bevel=0.08)
    m.tube((x, y + 0.9, z), (x, y + tall, z), 0.16, 0.11, n=6, row="steel", seg=20)
    h = vec(x + d[0] * 1.5, y + tall + 0.35, z + d[1] * 1.5)
    m.tube((x, y + tall, z), h, 0.1, n=6, row="steel", seg=20)
    m.box(h - [0.7, 0.05, 0.7], h + [0.7, 0.22, 0.7], side="dark", top="steel", bottom=colour, bevel=0.06)
    m.lamp(h - [0, 0.3, 0], (d[0] * 0.5, -1, d[1] * 0.5), 1.2, colour, power)


def mast_light(m, x, z, tall, aim, power=5200):
    """A floodlight tower."""
    y = ground(x, z)
    m.box((x - 1.5, y - 1, z - 1.5), (x + 1.5, y + 1.2, z + 1.5), side="hazard", top="deck", bevel=0.2)
    for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        m.tube((x + sx * 0.9, y + 1.2, z + sz * 0.9), (x + sx * 0.4, y + tall, z + sz * 0.4), 0.13, n=5, row="hull", seg=30)
    ys = np.linspace(y + 1.2, y + tall, 8)
    for k, (a, b) in enumerate(zip(ys, ys[1:])):
        w0, w1 = (0.9 - 0.5 * (v - y - 1.2) / (tall - 1.2) for v in (a, b))
        s = 1 if k % 2 else -1
        for sz in (-1, 1):
            m.tube((x - s * w0, a, z + sz * w0), (x + s * w1, b, z + sz * w1), 0.07, n=4, row="steel", seg=30)
            m.tube((x + sz * w0, a, z - s * w0), (x + sz * w1, b, z + s * w1), 0.07, n=4, row="steel", seg=30)
    d = unit(vec(aim[0] - x, -(tall + y) * 0.9, aim[1] - z))
    side = unit(np.cross(vec(0, 1, 0), d))
    up = np.cross(d, side)
    c = vec(x, y + tall + 0.9, z)
    for i in (-1, 0, 1):
        for j in (-0.5, 0.5):
            p = c + side * i * 1.15 + up * j * 1.05
            m.tube(p - d * 0.4, p + d * 0.3, 0.36, 0.5, n=8, row="dark", caps=("steel", None))
            m.tube(p + d * 0.2, p + d * 0.28, 0.44, n=8, row="white", caps=(None, "white"))
    m.lamp(c + d * 1.2, d, (3.4, 2.0), "white", power)
    m.solid_tube((x, y - 1, z), (x, y + tall + 1.6, z), 1.4, 0.9, n=6)


def rail_fence(m, a, b, row="hazard"):
    a, b = np.array(a, float), np.array(b, float)
    n = max(1, int(np.linalg.norm(b - a) / 3))
    p = [a + (b - a) * k / n for k in range(n + 1)]
    p = [vec(q[0], ground(*q), q[1]) for q in p]
    for q in p:
        m.tube(q - [0, 0.3, 0], q + [0, 1.1, 0], 0.07, n=5, row="steel")
    for q, r in zip(p, p[1:]):
        for y in (0.6, 1.1):
            m.tube(q + [0, y, 0], r + [0, y, 0], 0.05, n=4, row=row, seg=12)


# ---- the yard round the reactor --------------------------------------------------------
def rover(m, x, z, yaw, cargo=False):
    """A pressurised truck."""
    r = Mesh()
    r.box((-1.1, 0.75, -2.2), (1.1, 1.05, 2.2), side="dark", top="deck", bottom="dark", bevel=0.06)
    r.box((-1.05, 1.05, 0.5), (1.05, 2.5, 2.3), side="hull", top="paint", front="dark", bevel=0.28)
    r.quad(vec(0.85, 1.55, 2.32), vec(-0.85, 1.55, 2.32), vec(-0.85, 2.2, 2.32), vec(0.85, 2.2, 2.32), row="amber")
    if cargo:
        r.box((-1.0, 1.05, -2.1), (1.0, 2.1, 0.3), side="tech", top="trim", bevel=0.1)
    else:
        for z0 in (-1.9, -1.0, -0.1):
            r.tube((-0.95, 1.45, z0), (0.95, 1.45, z0), 0.38, n=8, row="hull", caps=("steel", "steel"))
    for s in (-1, 1):
        for z0 in (-1.6, 0.0, 1.6):
            r.tube((s * 1.05, 0.55, z0), (s * 1.5, 0.55, z0), 0.55, n=10, row="dark", caps=("dark", "steel") if s > 0 else ("steel", "dark"))
        r.box((s * 0.55, 1.1, 2.3), (s * 0.95, 1.35, 2.42), side="white", top="steel", bevel=0)
        r.lamp((s * 0.75, 1.2, 2.7), (0, -0.25, 1), 0.4, "white", 120)
    r.tube((0.7, 2.5, 0.8), (0.7, 3.6, 0.8), 0.04, n=4, row="steel")
    r.solid_box((-1.5, 0, -2.2), (1.5, 2.6, 2.4))
    m.merge(r, place(x, ground(x, z), z, yaw))


def yard():
    """Pipes, cables, light and stores between the big pieces."""
    m = Mesh()
    # Main lines from the reactor to the refinery and the rail, on sleepers.
    for pts, r in (([(26, 2.2, 6), (44, 2.2, 8), (74, 2.6, 8)], 0.85), ([(26, 2.0, 9.4), (44, 2.0, 11), (74, 2.4, 11)], 0.6), ([(24, 1.6, 18), (46, 1.8, 40), (60, 3.0, 53)], 0.6)):
        pipe(m, pts, r, "hull" if r > 0.7 else "steel", tile=8, collars=7)
        for a, b in zip(pts, pts[1:]):
            a, b = np.array(a), np.array(b)
            for f in np.arange(0.12, 1, 7 / np.linalg.norm(b - a)):
                p = a + (b - a) * f
                y = ground(p[0], p[2])
                m.box((p[0] - 0.6, y - 0.3, p[2] - 0.9), (p[0] + 0.6, p[1] - r * 0.7, p[2] + 0.9), side="dark", top="steel", bevel=0.08)
            m.solid_tube(a, b, r * 1.1, n=6)
    # Cable trays out to the domes and the solar field.
    for line in (smooth_line([(-26, -8), (-52, -20), (-76, -14)], 5), smooth_line([(-20, -28), (-54, -78), (-66, -112)], 6), smooth_line([(-24, 20), (-46, 52), (-50, 72)], 6)):
        for a, b in zip(line, line[1:]):
            p, q = vec(a[0], ground(*a), a[1]), vec(b[0], ground(*b), b[1])
            side = unit(np.cross(vec(0, 1, 0), q - p)) * 0.55
            m.quad(p - side + [0, 0.42, 0], q - side + [0, 0.42, 0], q + side + [0, 0.42, 0], p + side + [0, 0.42, 0], row="cable")
            for s in (-1, 1):
                w = [p + side * s + [0, 0.42, 0], q + side * s + [0, 0.42, 0], q + side * s * 1.1 - [0, 0.2, 0], p + side * s * 1.1 - [0, 0.2, 0]]
                m.quad(*(w[::-1] if s > 0 else w), row="steel")
    # Light. Posts along the roads, towers over the work.
    for line, w in st.ROADS:
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
        t = np.gradient(line, axis=0)
        for k, d in enumerate(np.arange(16, s[-1] - 6, 24)):
            i = int(np.searchsorted(s, d))
            out = np.array([t[i][1], -t[i][0]]) / np.linalg.norm(t[i]) * (w / 2 + 2.2) * (1 if k % 2 else -1)
            lamp_post(m, *(line[i] + out), aim=line[i], colour="white" if k % 3 else "amber")
    for x, z, tall, aim, power in ((-45, -25, 24, (0, 0), 6000), (47, -19, 24, (0, 0), 6000), (34, 40, 24, (0, 0), 6000), (-38, 34, 24, (0, 0), 6000),
                                   (126, -70, 20, (104, -96), 4500), (72, -118, 20, (104, -96), 4500), (-44, 66, 22, (-84, 100), 5200), (-150, 150, 20, (-110, 118), 4200),
                                   (124, 38, 22, (98, 14), 4600), (-46, -190, 20, (0, -186), 4200), (46, -190, 20, (0, -186), 4200)):
        mast_light(m, x, z, tall, aim, power)
    # Stores, trucks and barriers.
    rng = np.random.default_rng(4)
    for x, z, yaw, tall in ((-33, -52, 0.2, 2), (-46, -46, 1.5, 1), (52, -36, -0.5, 2), (57, -28, 1.2, 1), (-60, 40, 0.8, 2), (-52, -158, 0.1, 2), (54, -164, 1.5, 2),
                            (60, -156, 0.2, 1), (44, 66, 0.9, 1), (70, 40, 0.4, 2), (72, -76, 0.6, 1)):
        c = Mesh()
        for k in range(tall):
            props.container(c, rng.uniform(-0.5, 0.5), k * 3.2, 0, ("hull", "tech")[int(rng.integers(2))], rng.uniform(0, 0.8))
        m.merge(c, place(x, ground(x, z) - 0.05, z, yaw))
    for x, z, yaw, cargo in ((-9, -70, 0.1, True), (2.5, -101, 3.2, False), (34, -109, 1.7, True), (-62, -10, -1.3, False), (56, 17, 1.2, True), (-49, 45, -0.8, True), (28, 50, 0.4, False), (-14, -178, 0.0, False)):
        rover(m, x, z, yaw, cargo)
    for a, b in (((-34, -30), (-24, -42)), ((24, -42), (34, -31)), ((-36, 24), (-28, 35)), ((-13, -176), (-13, -190)), ((13, -176), (13, -190))):
        rail_fence(m, a, b)
    # Blast barriers down the launch lane, lit so a pilot can find it.
    for z in range(-188, -128, 14):
        for s in (-1, 1):
            x = s * 17.0
            y = ground(x, z)
            m.block((x - 0.8, y - 0.6, z - 3), (x + 0.8, y + 1.7, z + 3), side="hazard", top="steel", bevel=0.25)
            f = x - s * 0.86
            p = [vec(f, y + 0.9, z + 2.4), vec(f, y + 0.9, z - 2.4), vec(f, y + 1.2, z - 2.4), vec(f, y + 1.2, z + 2.4)]
            m.quad(*(p if s > 0 else [p[1], p[0], p[3], p[2]]), row="blue")
            m.lamp((f - s * 0.5, y + 1.1, z), (-s, -0.5, 0), (4, 0.3), "blue", 170)
    return m


# ---- habitat ------------------------------------------------------------------------
def domes():
    """Pressure domes with dust banked against them, and the tunnels from the first to the others."""
    m = Mesh()
    for cx, cz, r in st.DOMES:
        y = 0.6
        up = lambda a: (np.cos(a) * r, y + np.sin(a) * r * 0.82)
        a = np.radians([0, 13, 22, 38, 54, 70, 82])
        rows = ["dark", "trim", "hull", "hull", "paint", "steel", None]
        turned(m, cx, cz, [(*up(q), row) for q, row in zip(a, rows)], n=30)
        rr, yy = up(a[-1])
        m.tube((cx, yy, cz), (cx, yy + 0.8, cz), rr, rr * 0.8, n=18, row="steel", caps=(None, "dark"))
        m.tube((cx, yy + 0.8, cz), (cx, yy + 6.5, cz), 0.09, n=5, row="steel")
        m.box((cx - 0.25, yy + 6.5, cz - 0.25), (cx + 0.25, yy + 7.0, cz + 0.25), side="red", top="red", bevel=0)
        # Ribs, and lit windows between them.
        for k in range(10):
            b = k / 10 * TAU + 0.12
            d = vec(np.cos(b), 0, np.sin(b))
            ring = [vec(cx, 0, cz) + d * (up(q)[0] + 0.1) + vec(0, up(q)[1] + 0.05, 0) for q in np.linspace(0.05, a[-1], 6)]
            for p, q in zip(ring, ring[1:]):
                m.tube(p, q, 0.26, n=5, row="steel", seg=9)
            for e in (0.24, 0.42) if r > 12 else (0.24,):
                b2 = b + TAU / 20
                d2, t2 = vec(np.cos(b2), 0, np.sin(b2)), vec(-np.sin(b2), 0, np.cos(b2))
                lo, hi = up(e), up(e + 0.075)
                w = 1.25
                q = [vec(cx, 0, cz) + d2 * (lo[0] + 0.14) + t2 * s * w + vec(0, lo[1], 0) for s in (1, -1)] + [vec(cx, 0, cz) + d2 * (hi[0] + 0.14) + t2 * s * w + vec(0, hi[1], 0) for s in (-1, 1)]
                m.quad(*q, row="white" if k % 4 else "amber")
                m.lamp(vec(cx, lo[1], cz) + d2 * (lo[0] + 0.8), d2 * 1.0 - [0, 0.35, 0], (2, 0.6), "white" if k % 4 else "amber", 90)
        for q0, q1 in zip(a[:-1], a[1:]):
            m.solid_tube((cx, up(q0)[1], cz), (cx, up(q1)[1], cz), up(q0)[0], up(q1)[0], n=12)
        # Way in, toward the middle of the site.
        d = -unit(vec(cx, 0, cz))
        yaw = float(np.arctan2(d[0], d[2]))
        lock = Mesh()
        lock.box((-2.6, 0, r * 0.8), (2.6, 4.4, r + 4.2), side="hull", top="trim", front="steel", bevel=0.4)
        lock.box((-1.5, 0.3, r + 4.1), (1.5, 3.3, r + 4.4), side="hazard", front="dark", top="steel", bevel=0.1)
        lock.box((-1.2, 3.6, r + 4.1), (1.2, 3.9, r + 4.35), side="amber", front="amber", top="steel", bevel=0)
        lock.box((-2.0, -0.6, r + 4.3), (2.0, 0.3, r + 7.0), side="steel", top="deck", bevel=0.1)
        lock.lamp((0, 3.7, r + 5.2), (0, -1, 0.5), (2, 0.4), "amber", 240)
        lock.solid_box((-2.6, 0, r * 0.8), (2.6, 4.4, r + 4.3))
        m.merge(lock, place(cx, 0.9, cz, yaw))
    (ax, az, ar), others = st.DOMES[0], st.DOMES[1:]
    for bx, bz, br in others:
        a, b = vec(ax, 3.0, az), vec(bx, 3.0, bz)
        w = unit(b - a)
        a, b = a + w * (ar - 1.5), b - w * (br - 1.5)
        m.tube(a, b, 2.3, n=14, row="hull", tile=7)
        m.solid_tube(a, b, 2.3)
        for f in (0.12, 0.5, 0.88):
            p = a + (b - a) * f
            m.tube(p - w * 0.35, p + w * 0.35, 2.65, n=14, row="steel", caps=("dark", "dark"))
    return m


def habitat():
    m = domes()
    # Life support: tanks, scrubbers, and the radiators that keep it all alive.
    for k, (x, z) in enumerate(((-140, -12), (-146, -9), (-143, -18))):
        y = ground(x, z)
        m.tube((x, y - 0.4, z), (x, y + 7.4, z), 2.2, n=14, row="hull", tile=7.8, repeat=1)
        m.tube((x, y + 7.4, z), (x, y + 8.6, z), 2.2, 1.0, n=14, row="paint", caps=(None, "steel"))
        m.solid_tube((x, y - 0.4, z), (x, y + 8.4, z), 2.2)
    pipe(m, [(-140, 5, -12), (-130, 5, -10), (-120, 4, 4)], 0.45)
    radiators(m, -142, 34, 0.35, 4)
    return m


def radiators(m, x, z, yaw, count, tall=11.0):
    """White fins, edge on to the sun."""
    r = Mesh()
    for k in range(count):
        z0 = (k - (count - 1) / 2) * 4.6
        for s, p in ((1, [(-7, z0 + 0.16), (7, z0 + 0.16)]), (-1, [(7, z0 - 0.16), (-7, z0 - 0.16)])):
            (x0, a), (x1, _) = p
            q = [vec(x1, 2, a), vec(x0, 2, a), vec(x0, tall, a), vec(x1, tall, a)]
            r.quad(*q, row="trim", tile=2.25)
        for xx in (-7, 0, 7):
            r.tube((xx, -0.8, z0), (xx, tall + 0.2, z0), 0.24, n=6, row="steel", caps=(None, "dark"))
        r.tube((-7, 2, z0), (7, 2, z0), 0.34, n=8, row="accent")
        r.tube((-7, tall, z0), (7, tall, z0), 0.26, n=8, row="steel")
        r.solid_box((-7.2, 0, z0 - 0.5), (7.2, tall + 0.2, z0 + 0.5))
    span = (count - 1) / 2 * 4.6
    r.tube((-7.6, 1.4, -span - 2), (-7.6, 1.4, span + 2), 0.5, n=8, row="hull")
    m.merge(r, place(x, ground(x, z), z, yaw))


# ---- refinery -------------------------------------------------------------------------
def refinery():
    """Where the dust is cooked: ovens, columns, spheres of cold gas."""
    m = Mesh()
    y = 0.8
    # Compressor hall.
    m.block((78, y - 1, -10), (100, y + 9, 8), side="tech", top="deck", bevel=0.5, tile=9.5, seg=6, skip="y")
    m.box((79, y + 9, -8), (92, y + 12.4, 5), side="hull", top="deck", bevel=0.4, seg=6)
    m.solid_box((79, y + 9, -8), (92, y + 12.4, 5))
    for x in (81.5, 86, 90.5):
        m.tube((x, y + 12.4, -4), (x, y + 17.2, -4), 1.1, 0.9, n=12, row="trim", tile=2.5, caps=(None, "dark"))
        m.solid_tube((x, y + 12.4, -4), (x, y + 17.2, -4), 1.1, n=6)
    for z in (-7, -1, 5):
        m.box((77.5, y + 0.2, z - 2), (78.1, y + 5, z + 2), side="steel", top="steel", back=None, bevel=0.1)
        m.quad(vec(77.45, y + 5.4, z + 2), vec(77.45, y + 5.4, z - 2), vec(77.45, y + 5.8, z - 2), vec(77.45, y + 5.8, z + 2), row="amber")
        m.lamp((76.4, y + 5.4, z), (-1, -0.9, 0), (0.5, 3), "amber", 260)
    # Columns, with walkways.
    for x, z, r, h in ((106, 2, 2.7, 40), (112, -4, 2.0, 32), (112, 7, 1.6, 27)):
        m.tube((x, y - 1, z), (x, y + 2.2, z), r + 1.0, r + 0.5, n=16, row="trim")
        m.tube((x, y + 2.2, z), (x, y + h, z), r, r * 0.92, n=16, row="hull", tile=9.5, seg=7)
        m.tube((x, y + h, z), (x, y + h + 1.8, z), r * 0.92, r * 0.35, n=16, row="paint", caps=(None, "dark"))
        m.tube((x, y + h + 1.8, z), (x, y + h + 6, z), 0.12, n=5, row="steel")
        m.box((x - 0.25, y + h + 6, z - 0.25), (x + 0.25, y + h + 6.5, z + 0.25), side="red", top="red", bevel=0)
        for f in np.arange(8, h, 7.5):
            ring = lambda q, v: np.array([(x + np.cos(a) * q, v, z + np.sin(a) * q) for a in np.linspace(0, TAU, 16, endpoint=False)])
            m.loft([ring(r, y + f), ring(r + 1.5, y + f)], "deck", about=(x, -900, z))
            m.loft([ring(r, y + f - 0.18), ring(r + 1.5, y + f - 0.18)], "dark", about=(x, 900, z))
            m.loft([ring(r + 1.5, y + f - 0.18), ring(r + 1.5, y + f)], "hazard")
            m.tube((x, y + f + 1.0, z), (x, y + f + 1.1, z), r + 1.46, n=16, row="steel")
            m.lamp((x + (r + 2) * 0.7, y + f - 0.6, z - (r + 2) * 0.7), (-0.6, -1, 0.6), 0.7, "white", 130)
        m.solid_tube((x, y - 1, z), (x, y + h + 1.5, z), r + 0.5, r, n=8)
    # Spheres of liquid helium.
    for x, z, r in ((84, 22, 6.0), (98, 25, 6.0), (111, 20, 4.6)):
        c = y + r + 1.6
        lat = np.linspace(-1.35, 1.35, 9)
        turned(m, x, z, [(np.cos(q) * r, c + np.sin(q) * r, "hull" if 1 < k < 6 else "paint") for k, q in enumerate(lat)], n=22)
        m.poly(np.array([(x + np.cos(a) * np.cos(1.35) * r, c + np.sin(1.35) * r, z + np.sin(a) * np.cos(1.35) * r) for a in np.linspace(0, TAU, 12, endpoint=False)]), "steel", vec(0, 1, 0))
        m.tube((x, c - 0.35, z), (x, c + 0.35, z), r * 1.02, n=22, row="accent")
        for k in range(7):
            a = k / 7 * TAU
            p = vec(x + np.cos(a) * r * 0.94, y - 0.6, z + np.sin(a) * r * 0.94)
            m.tube(p, [p[0], c, p[2]], 0.28, n=6, row="steel")
        m.solid_tube((x, y, z), (x, c - r * 0.5, z), r * 0.9, r * 0.9, n=8)
        m.solid_tube((x, c - r * 0.5, z), (x, c + r * 0.5, z), r * 0.96, r * 0.93, n=10)
        m.solid_tube((x, c + r * 0.5, z), (x, c + r * 0.98, z), r * 0.9, r * 0.2, n=10)
    # Overhead pipe rack tying it together.
    for x in (76, 88, 100, 112):
        for z in (11, 15):
            m.tube((x, y - 0.6, z), (x, y + 7.6, z), 0.26, n=6, row="hull")
        m.box((x - 0.3, y + 7.2, 10.2), (x + 0.3, y + 7.7, 15.8), side="steel", top="steel", bevel=0.05)
    for k, z in enumerate((11.2, 12.4, 13.5, 14.7)):
        pipe(m, [(74, y + 8.15, z), (115, y + 8.15, z)], (0.42, 0.3, 0.5, 0.3)[k], ("hull", "steel", "hull", "accent")[k], collars=12)
    m.solid_box((74, y + 7.2, 10.4), (115, y + 8.7, 15.6))
    for x, z, h in ((106, 4.8, 14), (112, 9, 11), (84, 16.4, 12.5), (98, 18.6, 12.5)):
        pipe(m, [(x, y + 8.4, 13), (x, y + h, 13), (x, y + h, z)], 0.3, "steel", collars=20)
    radiators(m, 118, -22, 0.35, 5, 14.0)
    return m


# ---- launch rail ------------------------------------------------------------------------
def driver():
    """The rail that throws canisters home: coils on trestles, up the crater wall."""
    m = Mesh()
    line = smooth_line(st.DRIVER, 2.0)
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
    f = s / s[-1]
    land = np.array([ground(*p) for p in line])
    level = np.maximum.accumulate(6.5 + 47 * f ** 1.7)
    level = np.maximum(level, land + 5.0)
    k = np.ones(25) / 25
    level = np.maximum(np.convolve(np.pad(level, 12, mode="edge"), k, "valid"), land + 3.6)
    path = np.stack([line[:, 0], level, line[:, 1]], 1)
    at = lambda d: np.array([np.interp(d, s, path[:, i]) for i in range(3)])
    ahead = lambda d: unit(at(min(s[-1], d + 1)) - at(max(0, d - 1)))
    # Four rails.
    stops = np.arange(0, s[-1] + 0.1, 6.0)
    for d0, d1 in zip(stops, stops[1:]):
        p, q = at(d0), at(d1)
        w = ahead((d0 + d1) / 2)
        side = unit(np.cross(vec(0, 1, 0), w))
        up = np.cross(w, side)
        for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            o = side * a * 1.25 + up * b * 1.25
            m.tube(p + o, q + o, 0.2, n=6, row="steel" if b > 0 else "hull", seg=12)
        m.tube(p + side * 1.25 - up * 1.25, q - side * 1.25 - up * 1.25, 0.1, n=4, row="steel", seg=12)
        for a in (-1, 1):
            m.tube(p + side * a * 1.25 - up * 1.25, q + side * a * 1.25 + up * 1.25, 0.1, n=4, row="steel", seg=12)
        m.solid_tube(p, q, 2.6, n=6)
    # Coils, brighter toward the muzzle.
    for i, d in enumerate(np.arange(8, s[-1] - 1, 8.0)):
        c, w = at(d), ahead(d)
        side = unit(np.cross(vec(0, 1, 0), w))
        up = np.cross(w, side)
        ring = lambda r, t: np.array([c + w * t + (side * np.cos(a) + up * np.sin(a)) * r for a in np.linspace(0, TAU, 12, endpoint=False) + TAU / 24])
        m.loft([ring(2.9, -0.8), ring(3.3, -0.5), ring(3.3, 0.5), ring(2.9, 0.8)], "trim", about=c)
        m.loft([ring(2.2, 0.8), ring(2.2, -0.8)], "dark", about=c, inward=True)
        m.loft([ring(2.2, -0.8), ring(2.9, -0.8)], "steel", about=c + w * 40)
        m.loft([ring(2.9, 0.8), ring(2.2, 0.8)], "steel", about=c - w * 40)
        m.loft([ring(3.34, -0.16), ring(3.34, 0.16)], "amber", about=c)
        if i % 2 == 0:
            m.lamp(c - up * 4.0, (0, -1, 0), 2.0, "amber", 230)
    # Trestles.
    for d in np.arange(4, s[-1], 14.0):
        c, w = at(d), ahead(d)
        side = unit(np.cross(vec(0, 1, 0), w))
        for a in (-1, 1):
            foot = c + side * a * (2.2 + (c[1] - ground(c[0], c[2])) * 0.22)
            foot[1] = ground(foot[0], foot[2]) - 0.5
            m.tube(foot, c + side * a * 1.5 - [0, 1.6, 0], 0.32, 0.24, n=6, row="hull", seg=16)
            m.box(foot - [1.1, 0.3, 1.1], foot + [1.1, 1.1, 1.1], side="dark", top="steel", bevel=0.15)
            m.solid_tube(foot, c + side * a * 1.5 - [0, 1.6, 0], 0.6, n=5)
        h = (c[1] - ground(c[0], c[2])) * 0.45
        if h > 3:
            q = 2.2 + h * 0.33
            m.tube(c - [0, h, 0] - side * q * 0.8, c - [0, h, 0] + side * q * 0.8, 0.16, n=5, row="steel")
    # Loading house at the foot.
    c, w = at(0), ahead(0)
    yaw = float(np.arctan2(w[0], w[2]))
    house = Mesh()
    house.block((-6, -8, -16), (6, 4.6, 1.5), side="hull", top="deck", bevel=0.5, tile=6.4, seg=6)
    house.box((-6.2, 1.8, -14), (6.2, 2.3, 0), side="amber", top="steel", bottom="steel", bevel=0)
    house.box((-3, 4.6, -12), (3, 7, -5), side="tech", top="deck", bevel=0.3)
    house.lamp((-8, 2, -7), (-1, -1, 0), (0.5, 8), "amber", 500)
    house.lamp((8, 2, -7), (1, -1, 0), (0.5, 8), "amber", 500)
    m.merge(house, place(c[0], c[1], c[2], yaw))
    return m


# ---- machines in the field ---------------------------------------------------------------
def harvester():
    """A strip miner, wide as a house. Faces +z."""
    m = Mesh()
    for s in (-1, 1):
        prof = [(0.0, -7.2), (0.0, 6.0), (1.5, 7.6), (3.0, 6.6), (3.2, -6.6), (1.5, -8.2)]
        a = np.array([(s * 4.6, y, z) for y, z in prof])
        b = np.array([(s * 7.4, y, z) for y, z in prof])
        m.loft([a, b], "dark", seg=3)
        for q, d in ((a, -s), (b, s)):
            m.poly(q, "tech", vec(d, 0, 0))
        for z in np.linspace(-5.6, 5.4, 5):
            m.tube((s * 7.3, 1.4, z), (s * 7.75, 1.4, z), 1.1, n=12, row="steel", caps=("dark", "steel") if s > 0 else ("steel", "dark"))
        for z in np.linspace(-7.0, 6.4, 13):
            m.box((s * 4.5 if s > 0 else -7.5, 3.05, z - 0.18), (s * 7.5 if s > 0 else -4.5, 3.34, z + 0.18), side="steel", top="steel", bevel=0)
    m.box((-4.8, 1.8, -7.5), (4.8, 6.2, 5.5), side="hull", top="deck", bottom="dark", bevel=0.5, tile=4.6, seg=4)
    m.box((-4.2, 6.2, -7.0), (2.0, 9.6, -0.6), side="tech", top="trim", bevel=0.4, seg=4)
    for z in (-5.6, -3.8, -2.0):
        m.tube((-1.1, 9.6, z), (-1.1, 10.8, z), 0.9, 0.7, n=10, row="trim", tile=1.4, caps=(None, "dark"))
    # Cab.
    m.box((1.2, 6.2, 0.6), (5.2, 9.4, 5.0), side="hull", top="paint", front="dark", bevel=0.45, seg=4)
    m.quad(vec(4.7, 7.3, 5.03), vec(1.7, 7.3, 5.03), vec(1.7, 8.8, 5.03), vec(4.7, 8.8, 5.03), row="white")
    m.quad(vec(5.23, 7.4, 1.4), vec(5.23, 7.4, 4.2), vec(5.23, 8.7, 4.2), vec(5.23, 8.7, 1.4), row="white")
    m.lamp((3.2, 8, 6.2), (0, -0.4, 1), (2.6, 1), "white", 240)
    # Boom and bucket wheel.
    for x in (-1.6, 1.6):
        m.tube((x, 4.4, 5.2), (x * 0.7, 4.6, 15.5), 0.5, 0.36, n=8, row="hull", tile=7)
        m.tube((x, 7.4, 4.0), (x * 0.7, 5.2, 15.0), 0.16, n=5, row="steel", seg=20)
    m.quad(vec(-1.0, 4.9, 5.4), vec(-0.8, 5.1, 15), vec(0.8, 5.1, 15), vec(1.0, 4.9, 5.4), row="cable")
    c = vec(0, 4.6, 16.6)
    for s in (-1, 1):
        m.tube(c + [s * 0.8, 0, 0], c + [s * 1.1, 0, 0], 3.4, n=20, row="steel", caps=("tech", "tech"))
    m.tube(c - [0.8, 0, 0], c + [0.8, 0, 0], 2.9, n=20, row="dark")
    for k in range(12):
        a = k / 12 * TAU
        d, t = vec(0, np.cos(a), np.sin(a)), vec(0, -np.sin(a), np.cos(a))
        base = c + d * 3.2
        ring = lambda q, w, h: np.array([q + vec(-w, 0, 0) - t * h, q + vec(w, 0, 0) - t * h, q + vec(w, 0, 0) + t * h, q + vec(-w, 0, 0) + t * h])
        m.loft([ring(base, 1.4, 0.55), ring(base + d * 1.35 + t * 0.3, 1.5, 0.75)], "accent" if k % 3 == 0 else "steel")
        m.poly(ring(base + d * 1.35 + t * 0.3, 1.5, 0.75), "dark", d)
    # Spoil conveyor out of the back, and a mast.
    m.tube((-2.4, 6.6, -7.0), (-2.8, 10.4, -18.0), 0.9, n=8, row="cable", tile=6, caps=(None, "dark"))
    m.tube((-2.4, 2.2, -7.2), (-2.75, 9.4, -16.0), 0.16, n=5, row="steel", seg=20)
    m.tube((-3.4, 9.6, -1.6), (-3.4, 15.4, -1.6), 0.13, n=5, row="steel")
    m.box((-3.65, 15.4, -1.85), (-3.15, 15.9, -1.35), side="red", top="red", bevel=0)
    for x in (-3.8, 3.8):
        m.box((x - 0.7, 5.0, 5.45), (x + 0.7, 5.7, 5.8), side="white", top="steel", bevel=0)
        m.lamp((x, 5.3, 6.6), (0, -0.45, 1), 1.2, "white", 900)
    m.solid_box((-7.5, 0, -7.6), (7.5, 3.4, 7.0))
    m.solid_box((-4.8, 3.4, -7.5), (4.8, 6.2, 5.5))
    m.solid_box((-4.2, 6.2, -7.0), (2.0, 9.8, -0.6))
    m.solid_box((1.2, 6.2, 0.6), (5.2, 9.4, 5.0))
    m.solid_tube((0, 4.6, 5.2), (0, 4.9, 13), 1.4, n=6)
    m.solid_tube(c - [1.4, 0, 0], c + [1.4, 0, 0], 4.4, n=12)
    m.solid_tube((-2.4, 6.6, -7.0), (-2.8, 10.4, -18.0), 1.0, n=6)
    return m


HARVESTERS = [(-128.0, 98.0, 0.0), (-78.0, 128.0, 0.0)]


def miners():
    m = Mesh()
    h = harvester()
    for x, z, yaw in HARVESTERS:
        m.merge(h, place(x, ground(x, z - 2) - 0.1, z, yaw))
    return m


def solar():
    """Rows of cells, tipped at the sun."""
    m = Mesh()
    sun = unit(vec(-0.707, 0.5, -0.5))
    side = unit(np.cross(vec(0, 1, 0), sun))
    up = np.cross(sun, side)
    if up[1] < 0:
        up = -up
    if np.cross(up, side) @ sun > 0:                # +side is on the left, seen from the front
        side = -side
    for row in range(4):
        for k in range(5):
            x, z = -98 + (k - 2) * 13.0 + row * 1.5, -122 + (row - 1.5) * 13.5
            y = ground(x, z)
            c = vec(x, y + 5.2, z)
            hw, hh = 5.6, 3.3
            p = lambda a, b, o=0.0: c + side * a + up * b + sun * o
            m.quad(p(hw, -hh, 0.12), p(-hw, -hh, 0.12), p(-hw, hh, 0.12), p(hw, hh, 0.12), row="deck", tile=2.2, mat="CELL", seg=6)
            m.quad(p(-hw, -hh, -0.12), p(hw, -hh, -0.12), p(hw, hh, -0.12), p(-hw, hh, -0.12), row="steel")
            for a, b, a1, b1 in ((-hw, -hh, hw, -hh), (hw, -hh, hw, hh), (hw, hh, -hw, hh), (-hw, hh, -hw, -hh), (0, -hh, 0, hh)):
                m.tube(p(a, b, 0.06), p(a1, b1, 0.06), 0.17, n=4, row="hull", seg=12)
            m.tube((x, y - 0.5, z), c - sun * 0.2, 0.3, n=7, row="steel")
            for s in (-1, 1):
                m.tube((x, y + 2.0, z), p(s * hw * 0.6, 0, -0.15), 0.12, n=4, row="steel", seg=12)
            m.box((x - 0.8, y - 0.5, z - 0.8), (x + 0.8, y + 0.4, z + 0.8), side="dark", top="steel", bevel=0.1)
            q = np.array([p(a, b, o) for o in (-0.3, 0.3) for a, b in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh))])
            m.add_solid(q, [(0, 1, 2), (0, 2, 3), (4, 6, 5), (4, 7, 6), (0, 5, 1), (0, 4, 5), (1, 6, 2), (1, 5, 6), (2, 7, 3), (2, 6, 7), (3, 4, 0), (3, 7, 4)])
    return m


# ---- landing pad ---------------------------------------------------------------------
def pad():
    """The pad, and the freighter that was meant to leave in the morning."""
    from rift import disc
    m = Mesh()
    cx, cz, r = st.PAD
    y = 1.4
    disc(m, cx, cz, [(3.2, "deck", 3.2), (3.7, "white", None), (9.4, "deck", 5.7), (9.9, "steel", None), (15.0, "deck", 5.1), (15.7, "white", None), (18.8, "deck", 3.1), (20.4, "hazard", None), (r, "steel", None)], y, sides=40, height=0.4)
    for k in range(12):
        a = k / 12 * TAU
        x, z = cx + np.cos(a) * (r + 1.4), cz + np.sin(a) * (r + 1.4)
        m.tube((x, y - 0.4, z), (x, y + 1.0, z), 0.35, n=6, row="dark", caps=(None, "amber"))
        m.lamp((x, y + 1.5, z), (-np.cos(a), -0.35, -np.sin(a)), 0.6, "amber", 150)
    m.solid_tube((cx, y - 1, cz), (cx, y + 0.4, cz), r + 1.0, r, n=20)
    # Lander.
    base = y + 0.4
    oct8 = lambda q, v: np.array([(cx + np.cos(a) * q, base + v, cz + np.sin(a) * q) for a in np.linspace(0, TAU, 8, endpoint=False) + TAU / 16])
    skin = Mesh()
    for a, b, row in ((oct8(5.0, 3.0), oct8(6.4, 3.8), "steel"), (oct8(6.4, 3.8), oct8(6.4, 6.6), "paint"), (oct8(6.4, 6.6), oct8(5.6, 7.4), "steel")):
        skin.loft([a, b], row, seg=3)
    m.parts.setdefault("FOIL", []).extend(skin.parts["KIT"])
    m.poly(oct8(5.0, 3.0), "dark", vec(0, -1, 0))
    m.poly(oct8(5.6, 7.4), "deck", vec(0, 1, 0))
    turned(m, cx, cz, [(3.9, base + 7.4, "steel"), (3.9, base + 8.2, "hull"), (3.9, base + 14.0, "trim"), (3.9, base + 16.0, "hull"), (3.3, base + 19.0, "paint"), (1.5, base + 21.2, "steel"), (1.2, base + 22.2, "steel")], n=20, tile=None)
    m.poly(np.array([(cx + np.cos(a) * 1.2, base + 22.2, cz + np.sin(a) * 1.2) for a in np.linspace(0, TAU, 10, endpoint=False)]), "dark", vec(0, 1, 0))
    for k in range(4):
        a = k / 4 * TAU + TAU / 8
        d = vec(np.cos(a), 0, np.sin(a))
        c = vec(cx, base, cz)
        t = vec(-d[2], 0, d[0])
        foot = c + d * 10.4 + [0, 0.25, 0]
        m.tube(c + d * 6.2 + [0, 6.0, 0], foot + [0, 0.3, 0], 0.42, 0.3, n=8, row="hull", seg=12)
        for s in (-1, 1):
            m.tube(c + d * 5.6 + t * s * 2.4 + [0, 3.6, 0], foot + [0, 1.6, 0] - d * 0.9, 0.18, n=5, row="steel", seg=12)
        m.tube(foot - [0, 0.3, 0], foot + [0, 0.15, 0], 1.5, 1.2, n=12, row="steel", caps=(None, "dark"))
        # Tanks between the legs, bells beneath.
        b = a + TAU / 8
        e = vec(np.cos(b), 0, np.sin(b))
        q = c + e * 6.3
        m.tube(q + [0, 3.6, 0], q + [0, 9.4, 0], 1.7, n=14, row="hull", tile=6, repeat=1)
        m.tube(q + [0, 9.4, 0], q + [0, 10.5, 0], 1.7, 0.7, n=14, row="paint", caps=(None, "steel"))
        m.tube(q + [0, 3.6, 0], q + [0, 2.8, 0], 1.7, 0.8, n=14, row="steel", caps=(None, "dark"))
        n0 = c + e * 2.6
        m.tube(n0 + [0, 3.2, 0], n0 + [0, 1.3, 0], 0.5, 1.25, n=14, row="dark")
        m.tube(n0 + [0, 3.2, 0], n0 + [0, 1.3, 0], 0.45, 1.2, n=14, row="steel", inside=True)
        w = [c + d * 3.96 + t * s * 1.0 + [0, v, 0] for s, v in ((1, 16.6), (-1, 16.6), (-1, 17.6), (1, 17.6))]
        w = [p - d * (0.22 if p[1] > base + 17 else 0.02) for p in w]
        m.quad(*w, row="white" if k % 2 else "amber")
        m.lamp(c + d * 4.6 + [0, 17, 0], d, 1.0, "white", 60)
        m.lamp(c + d * 3 + [0, 2.6, 0], d - [0, 0.8, 0], 1.0, "white", 220)
    m.solid_tube((cx, base + 2.6, cz), (cx, base + 10, cz), 7.4, n=10)
    m.solid_tube((cx, base + 10, cz), (cx, base + 22, cz), 4.0, 2.4, n=10)
    # Fuel bowser and its hose.
    rover(m, cx - 13, cz + 9.5, 2.2, True)
    pipe(m, [(cx - 12, y + 1.4, cz + 8.6), (cx - 7.6, y + 1.0, cz + 5.0), (cx - 5.4, y + 4.6, cz + 2.2)], 0.16, "accent", n=6, collars=30)
    return m


# ---- dish ----------------------------------------------------------------------------
def dish():
    """The long-range antenna on the west shoulder. It points at Earth."""
    m = Mesh()
    x, z = st.DISH
    y = ground(x, z)
    m.tube((x, y - 3, z), (x, y + 2.0, z), 9.0, 8.0, n=20, row="trim", caps=(None, "deck"))
    m.tube((x, y + 2.0, z), (x, y + 11, z), 4.2, 3.2, n=16, row="hull", tile=9)
    m.tube((x, y + 11, z), (x, y + 13.4, z), 4.4, n=16, row="tech", caps=("dark", "deck"))
    m.solid_tube((x, y - 3, z), (x, y + 2, z), 9.0, 8.0, n=12)
    m.solid_tube((x, y + 2, z), (x, y + 14, z), 4.4, n=8)
    d = unit(vec(0.55, 0.62, -0.75))
    c = vec(x, y + 17, z)
    side = unit(np.cross(vec(0, 1, 0), d))
    up = np.cross(d, side)
    R, focus = 15.0, 10.0
    ring = lambda r, back=0.0: np.array([c + d * (r * r / (4 * focus) - back) + (side * np.cos(a) + up * np.sin(a)) * r for a in np.linspace(0, TAU, 28, endpoint=False)])
    radii = [1.4, 5.0, 8.6, 12.0, R]
    for i, (a, b) in enumerate(zip(radii, radii[1:])):
        m.loft([ring(a), ring(b)], "hull" if i % 2 else "paint", about=c + d * 900, inward=True, seg=5)
        m.loft([ring(a, 0.5), ring(b, 0.35)], "tech" if i == 1 else "steel", about=c + d * 900, seg=5)
    m.loft([ring(R, 0.35), ring(R, 0.0)], "accent", about=c)
    m.tube(c - d * 3.4, c - d * 0.3, 2.0, 1.6, n=12, row="dark", caps=("steel", "steel"))
    for s in (-1, 1):
        m.tube(vec(x, y + 13, z) + side * s * 3.0, c - d * 2 + side * s * 2.0, 0.7, n=8, row="hull")
    f = c + d * focus
    for k in range(3):
        a = k / 3 * TAU + 0.5
        m.tube(ring(R)[int(a / TAU * 28) % 28] * 0.12 + ring(12.0)[int(a / TAU * 28) % 28] * 0.88, f, 0.14, n=5, row="steel", seg=20)
    m.tube(f - d * 0.8, f + d * 0.6, 0.9, n=10, row="tech", caps=("dark", "steel"))
    m.box(f + d * 0.6 - 0.3, f + d * 0.6 + 0.3, side="red", top="red", bevel=0)
    for a, b in zip(radii, radii[1:]):
        p, q = ring(a), ring(b)
        n = 14
        p, q = p[::2], q[::2]
        m.add_solid(np.concatenate([p, q]), [t for i in range(n) for t in ((i, (i + 1) % n, n + (i + 1) % n), (i, n + (i + 1) % n, n + i))])
    for k in range(3):
        a = k / 3 * TAU + 0.8
        lx, lz = x + np.cos(a) * 11.5, z + np.sin(a) * 11.5
        lamp_post(m, lx, lz, 6.0, "white", (x, z), 380)
    return m


# ---- repair gate -----------------------------------------------------------------------
GATE = 8.5              # radius of the opening; the field that heals fills it


def gate():
    """A hull shop with no walls: fly through the ring and the arms do the rest. Faces +z, centre at the origin."""
    m = Mesh()
    ang = np.linspace(0, TAU, 12, endpoint=False) + TAU / 24
    ring = lambda r, z: np.stack([np.cos(ang) * r, np.sin(ang) * r, np.full(12, z)], 1)
    a, b = GATE + 0.7, GATE + 3.0
    m.loft([ring(a, -1.7), ring(a, 1.7)], "tech", inward=True, seg=3)
    m.loft([ring(b, 1.7), ring(b, -1.7)], "hull", seg=3)
    for s in (-1, 1):
        lip = [(a, 1.7), (a + 0.35, 2.0), (a + 0.75, 2.0), (b - 0.5, 2.0), (b, 1.7)]
        for (r0, z0), (r1, z1), row in zip(lip, lip[1:], ("steel", "blue", "trim", "steel")):
            m.loft([ring(r0, s * z0), ring(r1, s * z1)], row, about=(0, 0, -s * 900), seg=3)
    for k in range(6):
        t = k / 6 * TAU + TAU / 12
        d, e = vec(np.cos(t), np.sin(t), 0), vec(-np.sin(t), np.cos(t), 0)
        # Outer housings with a welding head reaching in at each.
        for q0, q1, w, h, row in ((b - 0.4, b + 1.5, 1.7, 2.5, "hull"), (b + 1.5, b + 2.1, 1.1, 1.7, "dark")):
            sq = lambda q: np.array([d * q + e * i * w + vec(0, 0, j * h) for i, j in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
            m.loft([sq(q0), sq(q1)], row)
            m.poly(sq(q1), "steel", d)
        m.solid_tube(d * b, d * (b + 2.1), 2.4, 1.9, n=4)
        for s in (-1, 1):
            p = d * (a + 1.5) + vec(0, 0, s * 2.0)
            q = d * (GATE - 0.2) + vec(0, 0, s * 3.4)
            m.tube(p, d * (a + 0.9) + vec(0, 0, s * 3.8), 0.3, n=7, row="hull")
            m.tube(d * (a + 0.9) + vec(0, 0, s * 3.8), q, 0.22, 0.14, n=7, row="steel")
            m.tube(q, q - d * 0.6, 0.2, 0.06, n=7, row="blue", caps=(None, "blue"))
        m.lamp(d * (GATE + 0.2), -d, (1.5, 2.5), "blue", 420)
    # Legs to the ground.
    for s in (-1, 1):
        foot = vec(s * 9.0, -16.5, 0)
        m.tube(vec(s * 7.2, -9.6, 0), foot, 1.0, 1.3, n=10, row="hull", tile=7)
        for z in (-1, 1):
            m.tube(vec(s * 7.8, -10.4, 0), foot + [0, 1.2, z * 4.4], 0.32, n=6, row="steel", seg=12)
        m.box(foot + [-2.4, -2.5, -5.4], foot + [2.4, 1.4, 5.4], side="hazard", top="deck", bevel=0.3)
        m.solid_tube(vec(s * 7.2, -9.6, 0), foot, 1.3, n=6)
        m.solid_box(foot + [-2.4, -2.5, -5.4], foot + [2.4, 1.4, 5.4])
    for (r0, r1, z0, z1, flip) in ((a, a, -1.8, 1.8, 0), (b + 0.2, b + 0.2, 1.8, -1.8, 0), (a, b + 0.2, 1.8, 1.8, 0), (b + 0.2, a, -1.8, -1.8, 0)):
        p, q = ring(r0, z0), ring(r1, z1)
        m.add_solid(np.concatenate([p, q]), [t for i in range(12) for t in ((i, 12 + (i + 1) % 12, (i + 1) % 12), (i, 12 + i, 12 + (i + 1) % 12))])
    return m


# (x, height over the ground, z, yaw)
GATES = [(-62.0, 17.0, -62.0, 0.75), (66.0, 17.0, -44.0, -0.6), (10.0, 17.0, 96.0, 1.45)]


# ---- rocks ------------------------------------------------------------------------------
@lru_cache
def _ball(level):
    t = (1 + 5 ** 0.5) / 2
    v = [unit(p) for p in [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t), (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]]
    f = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8), (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(level):
        mid, out = {}, []

        def half(a, b):
            k = (min(a, b), max(a, b))
            if k not in mid:
                mid[k] = len(v)
                v.append(unit(v[a] + v[b]))
            return mid[k]
        for a, b, c in f:
            ab, bc, ca = half(a, b), half(b, c), half(c, a)
            out += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        f = out
    return np.array(v), np.array(f)


def boulder(m, rng, x, z, size, mat="ROCK"):
    from mesh import orient
    from rift import _value
    v, f = _ball(2 if size > 2.6 else 1 if size > 0.9 else 0)
    off = rng.uniform(0, 90, 3)
    squash = rng.uniform(0.72, 1.2, 3) * [1, 0.78, 1]
    a = rng.uniform(0, TAU)
    c, s = np.cos(a), np.sin(a)

    def shape(v):
        q = v * (1 + 0.42 * _value(*(v * 1.3 + off).T, 3) + 0.2 * _value(*(v * 3.1 + off).T, 4))[:, None] * squash
        return q @ np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]) * size + vec(x, ground(x, z) + size * 0.22, z)
    p = shape(v)
    tri = p[f]
    n = unit(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]))
    out = np.sign((n * (tri.mean(1) - p.mean(0))).sum(1))[:, None]
    n = n * out
    q, nn = tri.reshape(-1, 3), np.repeat(n, 3, 0)
    idx = np.arange(len(q)).reshape(-1, 3)
    if size > 0.9:                             # worn smooth
        soft = np.zeros_like(p)
        np.add.at(soft, f.ravel(), nn)
        q, nn, idx = p, unit(soft), f
    uv = np.stack([q[:, 0] * 0.8 + q[:, 1] * 0.6, q[:, 2] * 0.8 - q[:, 1] * 0.6], 1) / 9
    m.add(mat, q, nn, uv, orient(q, nn, idx))
    if size > 1.7:
        v, f = _ball(1)                        # the same rock, felt more coarsely than it is seen
        m.add_solid(shape(v), f)


def rocks():
    """Boulders shed by the wall and thrown out by craters."""
    m = Mesh()
    rng = np.random.default_rng(12)
    spots = []
    while len(spots) < 420:
        x, z = rng.uniform(-262, 262, 2)
        big = len(spots) < 58
        inside, _ = st.wall(np.array([x]), np.array([z]))
        # Thickest at the foot of the wall.
        if inside[0] < 24 or rng.random() > 0.22 + np.exp(-((inside[0] - 80) / 46) ** 2):
            continue
        size = rng.uniform(1.7, 4.8) if big else 0.3 + 0.28 * rng.pareto(2.2)
        if size > 5.2 or st.built(np.array([x]), np.array([z]))[0] < size + 2.5 or any(np.hypot(x - a, z - b) < (size + s) * 1.1 for a, b, s in spots[:58]):
            continue
        if any(np.hypot(x - gx, z - gz) < 17 for gx, _, gz, _ in GATES):
            continue
        spots.append((x, z, size))
    for spot in spots:
        boulder(m, rng, *spot)
    return m


def bays():
    """Three of the bays and the hall Lunar Rift uses, let into the south wall."""
    south = [("launch-bay-blue", x, st.DECK, st.BAY_Z, 0.0) for x in st.BAYS] + [("launch-hall-blue", 0, st.DECK, st.BAY_Z, 0.0)]
    made = {"launch-bay-blue": props.launch_bay("blue"), "launch-hall-blue": props.launch_hall("blue")}
    out = []
    for slug, x, y, z, yaw in south:
        m = Mesh()
        m.merge(made[slug], place(x, y, z, yaw))
        out.append((slug, x, y, z, yaw, m))
    return out


def reactor():
    m = Mesh()
    m.merge(props.reactor(), place(0, 0.35, 0))
    return m


PIECES = {"reactor": (reactor, "Helium-3 Reactor"), "yard": (yard, "Reactor Yard"), "habitat": (habitat, "Habitat Domes"), "refinery": (refinery, "Refinery"),
          "launch-rail": (driver, "Launch Rail"), "miners": (miners, "Strip Miners"), "solar": (solar, "Solar Field"), "pad": (pad, "Landing Pad"),
          "dish": (dish, "Long-range Antenna"), "rocks": (rocks, "Boulders")}
