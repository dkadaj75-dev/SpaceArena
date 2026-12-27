"""The placeable pieces of the lunar complex. Units are the arena's; y 0 is the ground each stands on."""
import numpy as np

from mesh import Mesh, unit, vec


def section(pts):
    """Mirror a right-hand (x, y) half profile, deck to crown, into one open outline."""
    return [(x, y) for x, y in pts] + [(-x, y) for x, y in reversed(pts)]


def at(outline, z):
    return np.array([(x, y, z) for x, y in outline])


# ---- launch bay -------------------------------------------------------------
# The ship waits 2.8 over the deck at the origin and leaves along +z. These
# clearances are what client/src/game/launchCinematic.ts frames its shot inside.
BAY = {"half": 13.0, "rear": -9.0, "mouth": 14.0, "ceiling": 9.5, "side": 10.5, "roof": 13.0, "base": -4.0}
INNER = section([(10.5, 0), (10.5, 2.0), (11, 2.5), (11, 6.0), (9.4, 8.3), (7.8, 9.5)])
OUTER = section([(13, 0), (13, 2.0), (13, 2.5), (13, 6.0), (13, 10.6), (10.6, 13)])


def rib(m, outline, z0, z1, depth, row="hull"):
    """A frame standing proud of the inside of an outline."""
    mid = np.array([0, np.mean([y for _, y in outline])])
    pts = np.array(outline)
    inner = pts + unit(mid - pts) * depth
    inner[[0, -1], 1] = pts[[0, -1], 1]
    a, b = at(inner, z0), at(inner, z1)
    m.loft([a, b], row, closed=False, inward=True)
    for z, d in ((z0, -1), (z1, 1)):
        p, q = at(pts, z), at(inner, z)
        for i in range(len(pts) - 1):
            c = [q[i], q[i + 1], p[i + 1], p[i]]
            if -np.cross(c[2] - c[0], c[3] - c[1])[2] * d < 0:
                c = [c[1], c[0], c[3], c[2]]
            m.quad(*c, row="steel")


def launch_bay(team):
    m = Mesh()
    B = BAY
    zr, zm = B["rear"], B["mouth"]
    # Deck: a dark launch lane between two lit rails, tread plate either side.
    m.floor(-2.6, 2.6, zr, zm, row="deck", tile=2.6, along="z", seg=2)
    for s in (-1, 1):
        a, b = sorted((s * 3.3, s * 10.5))
        m.floor(a, b, zr, zm, row="deck", tile=3.6, along="z", seg=2.4, u0=0.31)
        a, b = sorted((s * 2.6, s * 2.85))
        m.floor(a, b, zr + 1, zm, row="steel", along="z")
        a, b = sorted((s * 2.85, s * 3.05))
        m.floor(a, b, zr, zm, y=0.02, row=team, along="z")
        a, b = sorted((s * 3.05, s * 3.3))
        m.floor(a, b, zr, zm, row="steel", along="z")
        for z in np.arange(-6, 13, 3.0):
            m.lamp((s * 2.95, 0.12, z), (0, 1, 0), (0.3, 3.0), team, 14)
    m.floor(-10.5, 10.5, 12.6, 13.8, y=0.03, row="hazard")
    # Shell: kick plate, equipment band, hull, sloped haunch, ceiling.
    rows = ["trim", "steel", "hull", "tech", "dark", "tech", "dark", "tech", "hull", "steel", "trim"]
    zs = np.linspace(zr, zm, 5)
    m.loft([at(INNER, z) for z in zs], rows=rows, closed=False, inward=True, seg=2.4)
    for z in zs[1:-1]:
        rib(m, INNER, z - 0.45, z + 0.45, 0.6, "paint")
    for z0, z1 in zip(zs, zs[1:]):
        c, half = (z0 + z1) / 2, (z1 - z0) / 2 - 0.9
        for s in (-1, 1):
            # Haunch lights: the room's own light, set in a housing.
            lo, hi = vec(s * 10.05, 7.2, 0), vec(s * 9.55, 7.95, 0)
            nrm = unit(vec(-s * 0.82, -0.57, 0))
            p = [lo + nrm * 0.18, lo + nrm * 0.18, hi + nrm * 0.18, hi + nrm * 0.18]
            zz = (c + s * half, c - s * half, c - s * half, c + s * half)
            m.quad(*[vec(q[0], q[1], z) for q, z in zip(p, zz)], row="white")
            m.lamp(vec(s * 9.6, 7.3, c), (-s * 0.75, -0.66, 0), (0.8, half * 2), "white", 62)
            # Pipe runs above the kick plate.
            for k, (y, r, row) in enumerate(((5.35, 0.16, "steel"), (4.95, 0.11, "accent"))):
                m.tube((s * (10.72 - 0.02 * k), y, z0 + 0.5), (s * (10.72 - 0.02 * k), y, z1 - 0.5), r, n=8, row=row)
        m.box((-1.7, 9.05, c - half), (1.7, 9.6, c + half), side="steel", bottom="tech", top=None, bevel=0.12, skip="Y")
        for s in (-1, 1):
            m.floor(min(s * 2.4, s * 2.9), max(s * 2.4, s * 2.9), c - half, c + half, y=9.44, row="white", along="z", down=True)
            m.lamp((s * 2.65, 9.35, c), (0, -1, 0), (0.6, half * 2), "white", 52)
    # Rear bulkhead with a blast door.
    m.quad(vec(11, 0, zr), vec(-11, 0, zr), vec(-11, 9.5, zr), vec(11, 9.5, zr), row="tech", tile=4.75, seg=2.4)
    m.box((-5.4, 0, zr), (5.4, 7.6, zr + 0.55), side="paint", front="hull", top="steel", bevel=0.35, skip="z", v=(0, 1))
    for s in (-1, 1):
        a, b = sorted((s * 0.08, s * 4.3))
        m.box((a, 0.9, zr + 0.5), (b, 6.7, zr + 0.95), side="steel", front="hull", bevel=0.18, skip="z", u0=0.52 + 0.2 * s, seg=2.4)
        m.box((a, 0, zr + 0.5), (b, 0.85, zr + 1.0), side="hazard", bevel=0.05, skip="z")
        m.box((s * 7.4 - 0.9, 0, zr), (s * 7.4 + 0.9, 6.4, zr + 0.9), side="tech", top="steel", bevel=0.2, skip="z", u0=0.3 * s)
        m.tube((s * 9.4, 0, zr + 0.7), (s * 9.4, 9, zr + 0.7), 0.42, n=12, row="cable", tile=3)
    m.box((-4.2, 6.95, zr + 0.5), (4.2, 7.3, zr + 0.75), side=team, top=None, bevel=0, skip="z")
    m.lamp((0, 6.9, zr + 1.2), (0, -0.5, 1), (8, 0.5), team, 70)
    # Service arms stop well short of the hull; consoles and stores keep to the walls.
    for s in (-1, 1):
        m.box((s * 6.0, 1.0, -2.2), (s * 10.6, 1.7, -0.6), side="trim", top="deck", bottom="dark", bevel=0.12)
        m.box((s * 5.6, 0.85, -2.5), (s * 6.4, 1.95, -0.3), side="accent", top="steel", bottom="dark", bevel=0.15)
        m.box((s * 8.9, 0, -2.0), (s * 9.9, 1.0, -0.8), side="tech", top=None, bevel=0.08, skip="Y")
        m.lamp((s * 6.0, 0.8, -1.4), (0, -1, 0), 1.0, "amber", 6)
    for x, z, w, h, d, row in ((-9.2, 6.2, 1.9, 1.5, 2.6, "hull"), (-9.4, 9.2, 1.6, 2.4, 1.8, "tech"), (9.3, 8.4, 1.8, 1.4, 3.2, "hull"),
                               (9.5, 5.4, 1.4, 1.9, 1.4, "tech")):
        m.block((x - w / 2, 0, z - d / 2), (x + w / 2, h, z + d / 2), side=row, top="steel", bevel=0.12)
    # Outside: armoured shell, a lit mouth frame and a roof with plant on it.
    ze = -11.0
    m.loft([at(OUTER, z) for z in (ze, zm / 2 - 4, zm)], rows=[None, None, "hull", "hull", "dark", "hull", "dark", "hull", "hull", None, None],
           closed=False, tile=6, seg=6)
    for s in (-1, 1):
        w = [vec(s * 13, B["base"], zm), vec(s * 13, B["base"], ze), vec(s * 13, 2.5, ze), vec(s * 13, 2.5, zm)]
        m.quad(*(w if s < 0 else (w[1], w[0], w[3], w[2])), row="tech", seg=8)
    m.quad(vec(-13, B["base"], ze), vec(13, B["base"], ze), vec(13, 11, ze), vec(-13, 11, ze), row="hull", tile=7.5, seg=8)
    lip = [(x * 0.965, y * 0.985 if y > 3 else y) for x, y in INNER]
    front = [at(INNER, zm), at(INNER, zm + 1.5)]
    m.loft([at(lip, zm - 0.3), at(lip, zm + 0.35)], row=team, closed=False, inward=True)
    m.loft([at(lip, zm + 0.35), at(lip, zm + 1.6)], row="paint", closed=False, inward=True)
    ring, outer = at(lip, zm + 1.6), at(OUTER, zm + 1.6)
    for i in range(len(ring) - 1):
        a, b, c, d = ring[i], ring[i + 1], outer[i + 1], outer[i]
        p = [a, b, c, d]
        if -np.cross(p[2] - p[0], p[3] - p[1])[2] < 0:
            p = [b, a, d, c]
        m.quad(*p, row="paint" if i in (0, 1, 9, 10) else "hull", seg=4, v=(0.0, 0.45))
    m.loft([at(OUTER, zm), at(OUTER, zm + 1.6)], row="steel", closed=False)
    for s in (-1, 1):
        for y, h in ((2.2, 4.6), (7.4, 1.0)):
            m.box((s * 11.35, y, zm + 1.5), (s * 12.65, y + h, zm + 1.95), side="dark" if h > 2 else team, top="steel", bevel=0.12, skip="z")
        for k in range(3):
            m.box((s * 11.6, 2.6 + k * 1.35, zm + 1.9), (s * 12.4, 3.5 + k * 1.35, zm + 2.02), side="steel", front="white" if k == 1 else team, top=None, bevel=0, skip="z")
        m.lamp((s * 12.0, 4.6, zm + 2.3), (0, -0.3, 1), (0.8, 3), team, 60)
        m.lamp((s * 8.5, 0.8, zm + 1.2), (-s * 0.6, 0.2, 0.5), 1.2, team, 25)
    m.box((-8.8, 10.7, zm + 1.5), (8.8, 12.2, zm + 1.9), side="steel", front="trim", top="steel", bevel=0.12, skip="z")
    m.lamp((0, 10.4, zm + 2.6), (0, -1, 0.35), (14, 0.6), "white", 160)
    m.box((-7, 13, -8), (-1.5, 14.2, 2), side="tech", top="steel", bevel=0.25)
    m.box((1.6, 13, -6.5), (7.4, 13.8, -1), side="hull", top="tech", bevel=0.2)
    m.tube((4.6, 13, 4.4), (4.6, 14.6, 4.4), 2.1, 1.7, n=16, row="tech", caps=(None, "dark"))
    m.tube((-8.6, 13.5, -10), (-8.6, 13.5, 10), 0.4, n=10, row="cable", tile=8)
    # Threshold and ramp down to the crater floor.
    g = -1.6
    m.quad(vec(13, B["base"], zm + 1.6), vec(-13, B["base"], zm + 1.6), vec(-13, 0, zm + 1.6), vec(13, 0, zm + 1.6), row="tech", seg=4)
    m.floor(-10.6, 10.6, zm - 0.2, zm + 1.6, row="steel", seg=4)
    m.quad(vec(-9, 0, zm + 1.6), vec(9, 0, zm + 1.6), vec(9, g, zm + 10), vec(-9, g, zm + 10), row="deck", tile=2.8, seg=3)
    for s in (-1, 1):
        a = [vec(s * 9, 0.02, zm + 1.6), vec(s * 9.6, 0.02, zm + 1.6), vec(s * 9.6, g + 0.02, zm + 10), vec(s * 9, g + 0.02, zm + 10)]
        m.quad(*(a if s > 0 else (a[1], a[0], a[3], a[2])), row="amber", v=(0, 1))
        w = [vec(s * 9.6, g - 1, zm + 10), vec(s * 9.6, g - 1, zm + 1.6), vec(s * 9.6, 0, zm + 1.6), vec(s * 9.6, g, zm + 10)]
        m.quad(*(w if s < 0 else (w[1], w[0], w[3], w[2])), row="dark")
    # Solid shapes: simple, and never closer to the lane than what is drawn.
    m.solid_box((-13, B["base"], ze), (13, 0, zm + 1.6))
    m.solid_box((-13, 9.5, ze), (13, 13, zm + 1.6))
    m.solid_box((-13, 0, ze), (13, 9.5, zr))
    m.solid_box((-5.4, 0, zr), (5.4, 7.6, zr + 0.95))
    for s in (-1, 1):
        m.solid_box((s * 10.45, 0, zr), (s * 13, 9.5, zm + 1.6))
        m.solid_prism([(s * 10.5, 6.6), (s * 10.5, 9.5), (s * 7.6, 9.5)], zr, zm + 1.6)
        m.solid_box((s * 5.6, 0.85, -2.5), (s * 10.6, 1.95, -0.3))
    m.add_solid([(-9, 0, zm + 1.6), (9, 0, zm + 1.6), (9, g, zm + 10), (-9, g, zm + 10)], [(0, 2, 1), (0, 3, 2)])
    return m


# ---- stores and plant ---------------------------------------------------------
def container(m, x, y, z, row="hull", u0=0.0, size=(7.2, 3.1, 3.0)):
    w, h, d = (v / 2 for v in size)
    m.box((x - w, y, z - d), (x + w, y + 2 * h, z + d), side=row, top="trim", bevel=0.16, u0=u0, seg=9)
    for s in (-1, 1):
        m.box((x + s * w - 0.25, y - 0.02, z - d - 0.1), (x + s * w + 0.25, y + 2 * h + 0.1, z + d + 0.1), side="steel", top="steel", bevel=0.08, seg=9)
    m.box((x - 0.2, y, z - d - 0.07), (x + 0.2, y + 2 * h + 0.07, z + d + 0.07), side="accent", top="accent", bevel=0, seg=9)
    m.solid_box((x - w - 0.25, y, z - d), (x + w + 0.25, y + 2 * h, z + d))


def cargo():
    m = Mesh()
    container(m, 0, 0, -1.7, "hull", 0.0)
    container(m, 0.8, 0, 1.7, "tech", 0.4)
    container(m, -0.6, 3.25, -0.4, "hull", 0.55)
    return m


def tanks():
    m = Mesh()
    m.box((-5, 0, -3), (5, 0.8, 3), side="hazard", top="deck", bevel=0.12, seg=9)
    for z in (-1.5, 1.5):
        m.tube((-4.0, 2.4, z), (4.0, 2.4, z), 1.35, n=14, row="paint", tile=8)
        for x, a in ((-4.0, -0.7), (4.0, 0.7)):
            m.tube((x, 2.4, z), (x + a, 2.4, z), 1.35, 0.8, n=14, row="steel", caps=(None, "dark"))
        for x in (-2.6, 0, 2.6):
            m.tube((x - 0.22, 2.4, z), (x + 0.22, 2.4, z), 1.45, n=14, row="steel" if x else "accent")
            m.box((x - 0.3, 0.7, z - 1.0), (x + 0.3, 1.6, z + 1.0), side="dark", top=None, bevel=0, seg=9)
    m.tube((-3.4, 3.9, -1.5), (-3.4, 3.9, 1.5), 0.2, n=8, row="accent")
    m.box((3.6, 0.8, -0.6), (4.8, 3.4, 0.6), side="tech", top="steel", bevel=0.1, seg=9)
    m.solid_box((-5, 0, -3), (5, 3.9, 3))
    return m


def generator():
    m = Mesh()
    m.box((-3.6, 0, -2.6), (3.6, 0.7, 2.6), side="hazard", top="deck", bevel=0.12, seg=9)
    m.box((-3.0, 0.7, -2.0), (1.2, 4.2, 2.0), side="tech", top="tech", bevel=0.3, seg=9)
    m.tube((2.2, 0.7, 0), (2.2, 5.0, 0), 1.0, 0.8, n=12, row="trim", tile=2.2, caps=(None, "dark"))
    for z in (-2.06, 2.06):
        s = np.sign(z)
        p = [vec(-2.4, 3.2, z), vec(0.6, 3.2, z), vec(0.6, 3.55, z), vec(-2.4, 3.55, z)]
        m.quad(*(p if s < 0 else (p[1], p[0], p[3], p[2])), row="amber", seg=9)
        m.lamp((-0.9, 3.3, z + s * 0.6), (0, -0.6, s), (3, 0.4), "amber", 50)
    m.solid_box((-3.6, 0, -2.6), (3.6, 4.6, 2.6))
    return m


# ---- bases ----------------------------------------------------------------------
def flag_dais(team):
    """The flag's stand: a low lit platform. The flag floats 4.2 over its top."""
    m = Mesh()
    r = lambda rad, y, n=24: np.array([(np.cos(a) * rad, y, np.sin(a) * rad) for a in np.linspace(0, 2 * np.pi, n, endpoint=False)])
    for r0, r1, y0, y1, row in ((9.4, 9.0, -0.1, 0.16, "steel"), (9.0, 8.3, 0.16, 0.16, "trim"), (8.3, 8.1, 0.16, 0.3, "steel"), (8.1, 7.7, 0.3, 0.3, team),
                                (7.7, 5.0, 0.3, 0.3, "deck"), (5.0, 4.8, 0.3, 0.3, "steel"), (4.8, 1.6, 0.3, 0.3, "tech")):
        a, b = r(r0, y0), r(r1, y1)
        for i in range(24):
            j = (i + 1) % 24
            m.quad(a[i], a[j], b[j], b[i], row=row, u0=i * 0.13)
    m.tube((0, 0.3, 0), (0, 0.42, 0), 1.7, 1.5, n=24, row="steel", caps=(None, "dark"))
    for k in range(6):
        a = k / 6 * 2 * np.pi + np.pi / 6
        x, z = np.cos(a) * 11.4, np.sin(a) * 11.4
        m.tube((x, -0.1, z), (x, 0.5, z), 0.85, 0.7, n=8, row="dark", caps=(None, "steel"))
        m.tube((x, 0.5, z), (x, 2.2, z), 0.26, n=8, row=team, caps=(None, "steel"))
        m.lamp((x * 0.94, 1.4, z * 0.94), (-x, -4, -z), 1.0, team, 60)
    m.solid_tube((0, -0.1, 0), (0, 0.3, 0), 9.0, 8.4, n=16)
    return m


def pylon(team):
    """A light tower that says whose crater this is from right across it."""
    m = Mesh()
    ring = lambda w, y: np.array([(-w, y, -w * 0.4), (-w * 0.4, y, -w), (w * 0.4, y, -w), (w, y, -w * 0.4), (w, y, w * 0.4), (w * 0.4, y, w), (-w * 0.4, y, w), (-w, y, w * 0.4)])
    m.box((-3.4, -1, -3.4), (3.4, 1.4, 3.4), side="trim", top="steel", bevel=0.4)
    m.loft([ring(2.6, 1.4), ring(2.2, 9.0)], "hull", seg=9)
    m.loft([ring(2.2, 9.0), ring(1.7, 9.6)], "steel")
    m.loft([ring(1.7, 9.6), ring(1.35, 24.0)], rows=["dark", "steel"] * 4, seg=9)
    for k in range(4):
        a = k * np.pi / 2
        c, s = np.cos(a), np.sin(a)
        f = lambda x, y, z: vec(x * c + z * s, y, -x * s + z * c)
        m.bar(f(-0.4, 10.2, -1.76), f(0.4, 10.2, -1.76), f(0.33, 23.4, -1.42), f(-0.33, 23.4, -1.42), team)
        for y in (11, 17):
            m.lamp(f(0, y + 2, -2.6), f(0, 0, -1), (0.8, 5), team, 220)
    m.loft([ring(1.35, 24.0), ring(2.4, 25.2), ring(2.4, 27.0), ring(1.0, 28.2)], "paint")
    m.poly(ring(1.0, 28.2), "steel", vec(0, 1, 0))
    m.tube((0, 28, 0), (0, 33, 0), 0.12, 0.05, n=6, row="steel")
    m.solid_box((-3.4, -1, -3.4), (3.4, 1.4, 3.4))
    m.solid_tube((0, 1.4, 0), (0, 28, 0), 2.7, 2.2, n=8)
    return m


PLATFORM = {"half": 70.0, "back": -46.0, "front": 29.0, "top": -0.12, "under": -6.5, "foot": -44.0}


def launch_platform():
    """Holds a whole base, bays and hall, over ground that is not level: a slab on legs. Origin as the middle bay's."""
    m = Mesh()
    P = PLATFORM
    x, z0, z1, top, under = P["half"], P["back"], P["front"], P["top"], P["under"]
    m.block((-x, under + 2, z0), (x, top, z1), side="hull", top="deck", bottom="dark", bevel=0.5, tile=2.2, seg=7)
    m.box((-x + 4, under, z0 + 4), (x - 4, under + 2, z1 - 4), side="tech", top=None, bottom="dark", bevel=0, seg=9, skip="Y")
    m.solid_box((-x + 4, under, z0 + 4), (x - 4, under + 2, z1 - 4))
    # The edge the ships leave over: striped, lit, and lit from below.
    m.floor(-x + 1, x - 1, z1 - 1.9, z1 - 0.7, y=top + 0.03, row="hazard", seg=9)
    for y, row in ((top - 1.3, "white"), (under + 2.6, "amber")):
        m.box((-x + 2, y - 0.16, z1), (x - 2, y + 0.16, z1 + 0.12), side=row, top=row, bottom=row, bevel=0, seg=30, skip="z")
    for k in range(6):
        m.lamp((-x + 12 + k * 23.2, top - 1.4, z1 + 1.2), (0, -0.7, 1), (18, 0.5), "white", 130)
    for s in (-1, 1):
        a, b = sorted((s * x, s * (x + 0.12)))
        m.box((a, top - 1.46, z0 + 3), (b, top - 1.14, z1 - 3), side="white", top="white", bottom="white", bevel=0, seg=30)
    for x_ in np.arange(-60, 61, 15.0):                    # beams across the underside
        m.box((x_ - 0.8, under - 1.3, z0 + 6), (x_ + 0.8, under, z1 - 6), side="paint", top=None, bottom="steel", bevel=0, seg=12, skip="Y")
    # Legs, each in its collar, with a brace to the slab.
    for lx in (-56.0, -19.0, 19.0, 56.0):
        for lz in (-34.0, 14.0):
            m.tube((lx, under + 0.2, lz), (lx, P["foot"], lz), 2.6, 3.0, n=14, row="hull", tile=7, seg=7)
            for y in (under - 2.2, under - 13, under - 24):
                m.tube((lx, y, lz), (lx, y - 0.9, lz), 3.2, n=14, row="steel" if y < under - 3 else "accent", caps=("steel", "steel"))
            m.solid_tube((lx, under, lz), (lx, P["foot"], lz), 2.7, 3.1)
            for s in (-1, 1):
                m.tube((lx, under - 9, lz), (lx + s * 9, under - 0.4, lz), 0.65, n=8, row="steel", seg=9)
            m.lamp((lx, under - 4, lz + 3.6), (0, -1, 0.2), 1.5, "amber", 90)
    return m


def flag_tower():
    """A drum on a mast for a flag dais to stand on, clear of whatever is below. Origin at its top."""
    m = Mesh()
    ring = lambda r, y, n=24: np.array([(np.cos(a) * r, y, np.sin(a) * r) for a in np.linspace(0, 2 * np.pi, n, endpoint=False)])
    m.loft([ring(12.6, 0), ring(13.4, -0.5), ring(13.4, -2.0), ring(12.4, -2.6)], "steel", about=(0, -1.2, 0))
    m.loft([ring(12.4, -2.6), ring(5.2, -9.5), ring(3.4, -13)], "hull", seg=6)
    m.poly(ring(12.6, 0), "deck", vec(0, 1, 0))
    m.loft([ring(13.46, -1.1), ring(13.46, -1.45)], "white", about=(0, -1.2, 0), seg=30)
    for k in range(8):
        a = k * np.pi / 4
        c, s = np.cos(a), np.sin(a)
        m.lamp((c * 14.4, -1.3, s * 14.4), (c, -0.6, s), (6, 0.5), "white", 70)
        m.tube((c * 11.8, -2.6, s * 11.8), (c * 3.6, -14, s * 3.6), 0.32, n=6, row="steel", seg=9)
    m.tube((0, -13, 0), (0, -66, 0), 3.4, 4.2, n=16, row="tech", tile=6.6, seg=7)
    for y in (-19, -31, -43, -55):
        m.tube((0, y, 0), (0, y - 1.1, 0), 4.3, n=16, row="accent" if y == -19 else "steel", caps=("steel", "steel"))
        m.loft([ring(4.34, y - 0.45, 16), ring(4.34, y - 0.65, 16)], "amber", about=(0, y - 0.5, 0), seg=30)
    m.solid_tube((0, 0, 0), (0, -2.4, 0), 12.6, 12.6, n=16)
    m.solid_tube((0, -2.4, 0), (0, -13, 0), 12.4, 3.6, n=16)
    m.solid_tube((0, -13, 0), (0, -66, 0), 3.5, 4.3, n=8)
    return m


def launch_hall(team):
    """The block the five bays are docked to, back into the crater wall. Origin as the middle bay's."""
    m = Mesh()
    z0 = -11.0
    m.block((-67, -4, z0 - 16), (67, 17, z0), side="hull", top="deck", bevel=0.6, tile=7, seg=9, skip="y")
    m.box((-66, 14.0, z0 - 1), (66, 16.2, z0 + 0.5), side="trim", top="steel", bottom="dark", bevel=0.2, seg=11, skip="z")
    m.block((-44, -4, z0 - 34), (44, 24, z0 - 5), side="tech", top="deck", bevel=0.6, tile=7, seg=9, skip="y")
    m.box((-43, 21.8, z0 - 6), (43, 22.5, z0 - 4.7), side=team, top="steel", bevel=0, seg=12, skip="z")
    # Control room: canted windows over the launch lane.
    prof = [(z0 - 6, 24), (z0 - 6, 26), (z0 - 3.6, 30), (z0 - 5.2, 32.4), (z0 - 24, 32.4)]
    side = lambda x: np.array([(x, y, z) for z, y in prof])
    a, b = side(17.0), side(-17.0)
    for i, row in enumerate(("trim", "white", "paint", "deck")):
        m.quad(a[i], b[i], b[i + 1], a[i + 1], row=row, seg=8, tile=6 if row == "deck" else None)
    m.quad(vec(-17, 24, z0 - 24), vec(17, 24, z0 - 24), vec(17, 32.4, z0 - 24), vec(-17, 32.4, z0 - 24), row="hull", seg=9)
    for s in (-1, 1):
        p = side(17.0 * s)
        m.poly(np.append(p, [vec(17.0 * s, 24, z0 - 24)], 0), "paint", vec(s, 0, 0))
    for x in np.linspace(-17, 17, 8):
        m.box((x - 0.3, 25.6, z0 - 6.2), (x + 0.3, 30.4, z0 - 3.4), side="dark", top="steel", bevel=0.05, seg=9)
    m.solid_box((-17, 24, z0 - 24), (17, 32.4, z0 - 3.6))
    for x, h in ((-30, 9), (30, 9), (-24, 5)):
        m.tube((x, 24, z0 - 16), (x, 24 + h, z0 - 16), 2.6, 2.0, n=14, row="trim", tile=4.6, caps=(None, "dark"))
        m.solid_tube((x, 24, z0 - 16), (x, 24 + h, z0 - 16), 2.6, 2.0)
    for x in (-52, 52):
        m.box((x - 7, 17, z0 - 13), (x + 7, 20, z0 - 5), side="tech", top="tech", bevel=0.4, seg=9)
        m.solid_box((x - 7, 17, z0 - 13), (x + 7, 20, z0 - 5))
    for x in (-39, -13, 13, 39):
        m.box((x - 0.5, 13.4, z0 + 0.4), (x + 0.5, 16.8, z0 + 1.0), side="dark", top="steel", bevel=0.08)
        m.lamp((x, 20.5, z0 + 2.5), (0, -1, 0.15), (18, 1), "white", 700)
    m.lamp((0, 23, z0 + 1), (0, -0.4, 1), (60, 0.6), team, 900)
    return m


# ---- reactor crater ---------------------------------------------------------------
def reactor():
    """The helium-3 plant in the middle of the map: a lit core in a cradle."""
    m = Mesh()
    ang = np.linspace(0, 2 * np.pi, 16, endpoint=False) + np.pi / 16
    ring = lambda r, y: np.stack([np.cos(ang) * r, np.full(16, y), np.sin(ang) * r], 1)
    m.loft([ring(19, -0.6), ring(18.4, 1.6)], "trim")
    m.loft([ring(18.4, 1.6), ring(11.5, 1.6)], "deck", about=(0, -50, 0), tile=6.0, seg=5)
    m.loft([ring(11.5, 1.6), ring(10.4, 4.6)], "tech")
    m.loft([ring(10.4, 4.6), ring(6.4, 5.4)], "hull", about=(0, -50, 0), seg=5)
    # Core: four lit drums between armoured collars.
    y = 5.4
    for k in range(4):
        m.tube((0, y, 0), (0, y + 1.1, 0), 6.4 - k * 0.35, n=24, row="steel", caps=("dark", "steel"))
        m.tube((0, y + 1.1, 0), (0, y + 3.7, 0), 4.6 - k * 0.3, n=24, row="amber", repeat=6)
        for a in np.linspace(0, 2 * np.pi, 8, endpoint=False):
            r = 5.3 - k * 0.32
            m.tube((np.cos(a) * r, y + 1, np.sin(a) * r), (np.cos(a) * r, y + 3.8, np.sin(a) * r), 0.24, n=6, row="dark")
            if k % 2 == 0:
                m.lamp((np.cos(a) * 6.6, y + 2.4, np.sin(a) * 6.6), (np.cos(a), -0.1, np.sin(a)), (2, 2.4), "amber", 420)
        y += 3.7
    m.tube((0, y, 0), (0, y + 1.6, 0), 5.6, 3.6, n=24, row="paint", caps=("dark", "steel"))
    # Cradle: four buttresses that lean in to hold the crown.
    for k in range(4):
        a = k * np.pi / 2 + np.pi / 4
        c, s = np.cos(a), np.sin(a)
        f = lambda r, yy, t: vec(c * r - s * t, yy, s * r + c * t)
        prof = [(15.5, 1.6, 9.8), (15.0, 9.0, 9.4), (12.5, 16.0, 8.6), (8.6, 21.2, 5.0)]
        rings = [np.array([f(o, yy, -1.5), f(o, yy, 1.5), f(i, yy, 1.5), f(i, yy, -1.5)]) for o, yy, i in prof]
        m.loft(rings, rows=["paint", "hull", "steel", "hull"], seg=6)
        m.poly(rings[-1], "steel", vec(0, 1, 0))
        m.loft([np.array([f(o + 0.1, yy, -0.35), f(o + 0.1, yy, 0.35)]) for o, yy, i in prof], "white", closed=False, about=(0, 8, 0), seg=30)
        for o, yy, i in prof[1:3]:
            m.lamp(f(o + 1.2, yy, 0), f(1, 0, 0), (1, 4), "white", 160)
        # Coolant tank and its feed.
        b = k * np.pi / 2
        c, s = np.cos(b), np.sin(b)
        p = vec(c * 25, 0, s * 25)
        m.tube(p + [0, -0.5, 0], p + [0, 1.0, 0], 4.2, n=16, row="dark", caps=(None, "deck"))
        m.tube(p + [0, 1.0, 0], p + [0, 8.6, 0], 3.3, n=20, row="hull", tile=7.6, repeat=1)
        m.tube(p + [0, 8.6, 0], p + [0, 10.2, 0], 3.3, 1.4, n=20, row="paint", caps=(None, "steel"))
        m.tube(p + [0, 4.6, 0], p + [0, 5.0, 0], 3.45, n=20, row="accent")
        m.tube(p + [-c * 3, 3.2, -s * 3], vec(c * 11, 3.2, s * 11), 0.75, n=10, row="cable", tile=6)
        m.solid_tube(p + [0, -0.5, 0], p + [0, 10.2, 0], 3.6, n=10)
    m.solid_tube((0, -0.6, 0), (0, 1.6, 0), 19, 18.4, n=16)
    m.solid_tube((0, 1.6, 0), (0, 14, 0), 15.6, 14.0, n=8)
    m.solid_tube((0, 14, 0), (0, 21.8, 0), 14.0, 5.6, n=8)
    return m


def mast():
    """A relay mast: the tallest thing in the crater, and the way to tell east from west."""
    m = Mesh()
    m.box((-5, -1, -5), (5, 1.8, 5), side="trim", top="deck", bevel=0.4)
    m.box((-3.2, 1.8, -3.2), (3.2, 6.0, 3.2), side="tech", top="steel", bevel=0.3)
    h, foot, head = 54.0, 3.0, 1.0
    r = lambda y: foot + (head - foot) * (y - 6) / (h - 6)
    ys = np.linspace(6, h, 7)
    for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        m.tube((sx * foot, 6, sz * foot), (sx * head, h, sz * head), 0.42, 0.26, n=6, row="paint", tile=16)
    for k, (a, b) in enumerate(zip(ys, ys[1:])):
        for i in range(4):
            c = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
            p, q = c[i], c[(i + 1) % 4]
            m.tube((p[0] * r(a), a, p[1] * r(a)), (q[0] * r(b), b, q[1] * r(b)), 0.15, n=5, row="steel", seg=30)
            m.tube((p[0] * r(b), b, p[1] * r(b)), (q[0] * r(b), b, q[1] * r(b)), 0.17, n=5, row="steel", seg=30)
    for y, a, size in ((22, 0.6, 3.2), (33, 2.8, 2.6), (43, 4.6, 2.0)):
        d = vec(np.cos(a), 0.25, np.sin(a))
        p = vec(np.cos(a) * r(y), y, np.sin(a) * r(y))
        m.tube(p, p + d * 1.4, 0.3, n=8, row="dark")
        m.tube(p + d * 1.2, p + d * 2.4, size * 0.3, size, n=18, row="paint", caps=("steel", None))
        m.tube(p + d * 1.3, p + d * 2.38, size * 0.28, size * 0.96, n=18, row="steel", inside=True)
        m.tube(p + d * 1.4, p + d * 3.4, 0.12, n=6, row="accent", caps=(None, "red"))
    m.box((-1.6, h, -1.6), (1.6, h + 1.2, 1.6), side="steel", top="steel", bottom="dark", bevel=0.2)
    m.tube((0, h + 1.2, 0), (0, h + 7, 0), 0.16, 0.06, n=6, row="steel")
    m.box((-0.5, h + 1.2, -0.5), (0.5, h + 2.2, 0.5), side="red", top="red", bevel=0)
    for s in (-1, 1):
        m.lamp((s * 5.5, 4, 0), (s, -0.8, 0), 2, "white", 160)
    m.solid_box((-5, -1, -5), (5, 1.8, 5))
    m.solid_box((-3.2, 1.8, -3.2), (3.2, 6, 3.2))
    m.solid_tube((0, 6, 0), (0, h + 1.2, 0), 4.0, 1.7, n=8)
    return m
