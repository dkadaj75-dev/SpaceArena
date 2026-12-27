"""The team carriers: one hangar deck for five, open to the side, in a hull twice its length.

+x is the bow, +z the way out of the hangar, y = 0 its deck (shared/src/sim/carriers.ts).
A carrier turns under the arena's sun all match long, so its hull only takes baked shade and
the glow of its own lamps. The hangar is lit by its lamps alone: it is a material of its own,
which the client draws as baked, out of the sun (client/src/game/carrierView.ts).
"""
import numpy as np

import bake
from mesh import Mesh, unit, vec, write_prop

PADS = (-26.0, -13.0, 0.0, 13.0, 26.0)
WALLS = (-19.5, -6.5, 6.5, 19.5)            # between the pads
END, REAR, MOUTH, LIP, CEILING = 33.5, -9.0, 14.0, 15.5, 9.5
# The hull's outline in (z, y), from the hangar's lintel over the roof, down the back and round to its sill.
SKIN = [(LIP, 9.5), (LIP, 11.8), (11.5, 15), (-11, 15), (-17, 10.5), (-17, -2.5), (-11, -8), (10.5, -8), (LIP, -3), (LIP, 0)]
SKIN_ROWS = ["trim", "hull", "hull", "hull", "tech", "hull", "dark", "hull", "trim", "hull"]
CENTRE = np.array([-0.75, 3.5])
HULL_LIGHT, SKY_IN_HALL = 0.35, 0.06
# (z, y, radius, where the bell ends): two that drive the ship and four that turn it.
ENGINES = ((-7.7, 3.4, 5.1, -62.0), (5.9, 3.4, 5.1, -62.0), (-13.4, 11.6, 1.5, -57.5), (11.4, 11.6, 1.5, -57.5), (-13.4, -4.6, 1.5, -57.5), (11.4, -4.6, 1.5, -57.5))
FLAME = {"blue": "ion", "red": "crimson"}


def ring(x, wide=1.0, tall=1.0, dz=0.0, dy=0.0):
    p = (np.array(SKIN) - CENTRE) * (wide, tall) + CENTRE + (dz, dy)
    return np.stack([np.full(len(p), x), p[:, 1], p[:, 0]], 1)


def solid_between(m, a, b):
    """The convex block between two rings, every face turned outward whichever way they run."""
    n = len(a)
    tri = [t for i in range(n) for t in ((i, (i + 1) % n, n + (i + 1) % n), (i, n + (i + 1) % n, n + i))]
    tri += [(0, k, k + 1) for k in range(1, n - 1)] + [(n, n + k + 1, n + k) for k in range(1, n - 1)]
    p, tri = np.concatenate([a, b]), np.array(tri)
    u, v, w = (p[tri[:, k]] for k in range(3))
    inward = np.einsum("ij,ij->i", np.cross(v - u, w - u), u - p.mean(0)) < 0
    tri[inward] = tri[inward, ::-1]
    m.add_solid(p, tri)


def flat(m, x, y, z, w, h, face, row):
    """A small lit or painted plate just proud of a wall that faces `face` along z or x."""
    if face in ("z", "Z"):
        s = 1 if face == "Z" else -1
        p = [vec(x + s * w / 2, y - h / 2, z), vec(x - s * w / 2, y - h / 2, z), vec(x - s * w / 2, y + h / 2, z), vec(x + s * w / 2, y + h / 2, z)]
    else:
        s = 1 if face == "X" else -1
        p = [vec(x, y - h / 2, z - s * w / 2), vec(x, y - h / 2, z + s * w / 2), vec(x, y + h / 2, z + s * w / 2), vec(x, y + h / 2, z - s * w / 2)]
    m.quad(*p, row=row, seg=40)


def block(m, lo, hi, bevel, **k):
    """`Mesh.block` with a wide chamfer, whose four top corners need closing."""
    m.block(lo, hi, bevel=bevel, **k)
    (x0, _, z0), (x1, y1, z1) = lo, hi
    for x, sx in ((x0, 1), (x1, -1)):
        for z, sz in ((z0, 1), (z1, -1)):
            p = [vec(x + sx * bevel, y1 - bevel, z), vec(x, y1 - bevel, z + sz * bevel), vec(x + sx * bevel, y1, z + sz * bevel)]
            m.poly(p, "steel", vec(-sx, 1, -sz))


def hangar(team):
    m = Mesh()
    # Deck: a lane for each pad, plate between.
    for x in PADS:
        m.floor(x - 2.6, x + 2.6, REAR, MOUTH, row="deck", tile=2.6, along="z", seg=2.4)
        for s in (-1, 1):
            a, b = sorted((x + s * 3.05, x + s * 6.5))
            m.floor(a, b, REAR, MOUTH, row="deck", tile=3.45, along="z", seg=2.4, u0=0.31)
            a, b = sorted((x + s * 2.6, x + s * 3.05))
            m.floor(a, b, REAR, MOUTH, row="steel", along="z")
            a, b = sorted((x + s * 2.72, x + s * 2.92))
            m.floor(a, b, REAR + 1, MOUTH, y=0.03, row=team, along="z")
            for z in np.arange(-6, 13, 4.0):
                m.lamp((x + s * 2.82, 0.12, z), (0, 1, 0), (0.3, 4.0), team, 14)
        # Where the ship stands.
        for s in (-1, 1):
            m.floor(x - 2.2, x + 2.2, s * 3.4 - 0.2, s * 3.4 + 0.2, y=0.03, row="hazard")
        # Blast door and its lamp.
        m.box((x - 4.6, 0, REAR), (x + 4.6, 7.4, REAR + 0.5), side="paint", front="hull", top="steel", bevel=0.3, skip="z")
        for s in (-1, 1):
            a, b = sorted((x + s * 0.08, x + s * 3.8))
            m.box((a, 0.9, REAR + 0.45), (b, 6.5, REAR + 0.9), side="steel", front="hull", bevel=0.18, skip="z", u0=0.52 + 0.2 * s, seg=2.4)
            m.box((a, 0, REAR + 0.45), (b, 0.85, REAR + 0.95), side="hazard", bevel=0.05, skip="z")
        m.box((x - 3.6, 6.75, REAR + 0.45), (x + 3.6, 7.1, REAR + 0.7), side=team, top=None, bevel=0, skip="z")
        m.lamp((x, 6.6, REAR + 1.2), (0, -0.5, 1), (7, 0.5), team, 60)
        # Two rows of work lights over every ship.
        m.box((x - 1.5, 9.0, REAR + 2), (x + 1.5, 9.55, MOUTH - 2.5), side="steel", bottom="tech", top=None, bevel=0.12, skip="Y")
        for s in (-1, 1):
            m.floor(min(x + s * 2.6, x + s * 3.2), max(x + s * 2.6, x + s * 3.2), REAR + 2, MOUTH - 2.5, y=9.4, row="white", along="z", down=True)
            for z in (-3.5, 2.5, 8.5):
                m.lamp((x + s * 2.9, 9.3, z), (0, -1, 0), (0.6, 5.5), "white", 95)
    m.floor(-END, END, 12.4, 13.8, y=0.04, row="hazard")
    # Walls and ceiling.
    m.quad(vec(END, 0, REAR), vec(-END, 0, REAR), vec(-END, CEILING, REAR), vec(END, CEILING, REAR), row="tech", tile=4.75, seg=3)
    m.floor(-END, END, REAR, LIP, y=CEILING, row="dark", tile=5, down=True, seg=3)
    for s in (-1, 1):
        w = [vec(s * END, 0, REAR), vec(s * END, 0, LIP), vec(s * END, CEILING, LIP), vec(s * END, CEILING, REAR)]
        m.quad(*(w if s < 0 else (w[1], w[0], w[3], w[2])), row="hull", tile=CEILING, seg=3)
        a, b = sorted((s * END, s * (END - 0.4)))
        m.box((a, 0, -1.5), (b, 5.4, 4.5), side="tech", top="steel", bevel=0.12, skip="xX"[(s + 1) // 2])
        m.box((a, 6.0, -1.5), (b, 6.3, 4.5), side="white", top=None, bevel=0, skip="xX"[(s + 1) // 2])
        m.lamp((s * (END - 0.7), 6.1, 1.5), (-s, -0.6, 0), (0.6, 6), "white", 40)
    # Frames between the pads: a post at the back, a beam overhead, stores along the line.
    for k, x in enumerate(WALLS):
        m.box((x - 0.7, 0, REAR), (x + 0.7, 8.6, REAR + 1.6), side="paint", front="hull", top=None, bevel=0.2, skip="zY")
        m.box((x - 0.7, 8.6, REAR), (x + 0.7, CEILING, LIP), side="paint", bottom="steel", top=None, bevel=0, skip="zYZ")
        for y, r, row in ((8.25, 0.2, "cable"), (7.85, 0.12, "accent")):
            m.tube((x + 0.35, y, REAR + 0.5), (x + 0.35, y, MOUTH - 1.4), r, n=8, row=row, tile=6)
        m.box((x - 0.55, 0, -7.0), (x + 0.55, 1.1, -5.0), side="tech", top="steel", bevel=0.1)
        m.box((x - 0.6, 0, 3.2 + k % 2), (x + 0.6, 1.3, 6.0 + k % 2), side="hull" if k % 2 else "tech", top="trim", bevel=0.12, u0=0.21 * k)
        m.solid_box((x - 0.6, 0, -7.0), (x + 0.6, 1.3, 7.0))
    return m


def posts(m, team):
    """What stands in the hangar's mouth, and its lit frame."""
    for x in (-END - 0.2, *WALLS, END + 0.2):
        m.box((x - 0.75, 0, 12.8), (x + 0.75, CEILING, LIP + 0.35), side="paint", front="hull", top=None, bevel=0.22, skip="Y")
        z = LIP + 0.4
        m.bar(vec(x + 0.24, 1.2, z), vec(x - 0.24, 1.2, z), vec(x - 0.24, 8.4, z), vec(x + 0.24, 8.4, z), row=team)
        m.lamp((x, 4.8, LIP + 0.9), (0, -0.2, 1), (0.6, 7), team, 90)
        m.solid_box((x - 0.75, 0, 12.8), (x + 0.75, CEILING, LIP + 0.4))
    for y, row in ((10.65, team), (-1.5, team)):
        flat(m, 0, y, LIP + 0.04, 2 * END + 1, 0.5, "Z", row)
    m.lamp((0, 10.65, LIP + 0.7), (0, 0, 1), (2 * END, 0.6), team, 320)
    m.lamp((0, -1.5, LIP + 0.7), (0, 0, 1), (2 * END, 0.6), team, 320)
    # The deck's edge.
    m.floor(-END, END, MOUTH, LIP, row="steel", seg=4)


# ---- the ship round it -------------------------------------------------------
# A hull this long is read by its smallest parts: armour laid over the skin in plates with gaps between
# them, plant in the gaps, and windows no taller than a man.
def armour(m, x0, x1, p, q, thick=0.7, row="hull", mat="KIT", u0=0.0, wide=1.0):
    """A plate over the skin between two points of its (z, y) outline, standing off by `thick`."""
    p, q = np.array(p, float), np.array(q, float)
    mid = (p + q) / 2
    p, q = mid + (p - mid) * wide, mid + (q - mid) * wide
    n = np.array([-(q - p)[1], (q - p)[0]])
    n /= np.linalg.norm(n)
    if n @ (mid - CENTRE) < 0:
        n = -n
    e = unit(q - p) * thick * 0.7
    at = lambda x, zy: vec(x, zy[1], zy[0])
    lo = [at(x0, p), at(x1, p), at(x1, q), at(x0, q)]
    i = thick * 0.7
    hi = [at(x0 + i, p + n * thick + e), at(x1 - i, p + n * thick + e), at(x1 - i, q + n * thick - e), at(x0 + i, q + n * thick - e)]
    out = vec(0, n[1], n[0])
    face(m, hi, out, row, mat, u0, seg=7)
    for k in range(4):
        j = (k + 1) % 4
        side = [lo[k], lo[j], hi[j], hi[k]]
        face(m, side, sum(side) / 4 - (sum(lo) + sum(hi)) / 8, "steel", mat, u0, seg=14)


def face(m, pts, out, row, mat="KIT", u0=0.0, **k):
    """`Mesh.quad` for corners whose order as seen from outside is not known."""
    a, b, c, d = pts
    if -np.cross(c - a, d - b) @ out < 0:
        a, b, c, d = b, a, d, c
    m.quad(a, b, c, d, row=row, mat=mat, u0=u0, **k)


def plating(m, team, rng, x0, x1, p, q, step=8.0, rows=("hull", "hull", "hull", "tech"), livery=(), **k):
    """A strake of plates of uneven length from x0 to x1; the ones numbered in `livery` wear the team's paint."""
    n = max(1, int(round((x1 - x0) / step)))
    cuts = np.linspace(x0, x1, n + 1)
    cuts[1:-1] += rng.uniform(-0.18, 0.18, n - 1) * step
    for i in range(n):
        mat = f"LIVERY_{team.upper()}" if i in livery else "KIT"
        armour(m, cuts[i] + 0.22, cuts[i + 1] - 0.22, p, q, row=rows[int(rng.integers(len(rows)))] if i not in livery else "hull", mat=mat, u0=rng.uniform(), **k)


def clutter(m, rng, count, place_, tall=(0.4, 1.5), size=(0.7, 3.0)):
    """Plant: `count` small boxes, `place_()` giving the foot of each."""
    for _ in range(count):
        x, y, z = place_()
        w, d, h = rng.uniform(*size), rng.uniform(size[0], size[1] * 0.6), rng.uniform(*tall)
        m.box((x - w / 2, y, z - d / 2), (x + w / 2, y + h, z + d / 2), side=("tech", "hull", "dark", "trim")[int(rng.integers(4))],
              top=("trim", "steel", "tech")[int(rng.integers(3))], bevel=0, seg=20, u0=rng.uniform())


def windows(m, rng, xs, ys, z, face_, share=0.5):
    for y in ys:
        for x in xs:
            if rng.random() < share:
                flat(m, x, y, z, 0.55, 0.22, face_, "white" if rng.random() < 0.82 else "amber")


def turret(m, x, y, z, side, size=1.0):
    """Two long barrels in a low, sloped house."""
    r = size
    m.tube((x, y - 1.2, z), (x, y + 0.6 * r, z), 2.3 * r, 2.1 * r, n=14, row="trim", caps=(None, "steel"))
    foot = np.array([(-1.9, 0.6, -1.9), (1.9, 0.6, -1.9), (1.9, 0.6, 1.5), (1.2, 0.6, 2.3), (-1.2, 0.6, 2.3), (-1.9, 0.6, 1.5)])
    head = np.array([(-1.4, 2.2, -1.5), (1.4, 2.2, -1.5), (1.4, 2.2, 0.4), (0.9, 2.2, 0.8), (-0.9, 2.2, 0.8), (-1.4, 2.2, 0.4)])
    turned = [ring_ * (r, r, r * side) + (x, y, z) for ring_ in (foot, head)]
    m.loft(turned, "hull", u0=x * 0.1)
    m.poly(turned[1], "tech", vec(0, 1, 0))
    for dx in (-0.75, 0.75):
        a, b = vec(x + dx * r, y + 1.4 * r, z + side * 1.4 * r), vec(x + dx * r, y + 2.3 * r, z + side * 7.4 * r)
        m.tube(a, b, 0.24 * r, 0.17 * r, n=7, row="dark", caps=(None, "dark"))
        m.tube(a, a + (b - a) * 0.32, 0.4 * r, 0.34 * r, n=7, row="steel", caps=(None, "steel"))
    m.solid_box((x - 1.9 * r, y - 0.5, z - 1.9 * r), (x + 1.9 * r, y + 2.2 * r, z + 1.9 * r))


def tower(m, team, rng):
    """The island: a raked bridge with its sensors, guns, and the plant along the roof."""
    def deck(y, x0, x1, z0, z1, cut=1.6):
        return np.array([(x0, y, z0 + cut), (x0 + cut, y, z0), (x1 - cut * 2.2, y, z0), (x1, y, z0 + cut * 1.5), (x1, y, z1 - cut * 1.5), (x1 - cut * 2.2, y, z1), (x0 + cut, y, z1), (x0, y, z1 - cut)])
    levels = [((15, -33, -3, -10.4, 4.6), (18.2, -31.5, -5.5, -9.4, 3.6), "tech"), ((18.2, -29.5, -7.5, -8.6, 2.8), (21.6, -28, -10.5, -7.8, 2.0), "hull"),
              ((21.6, -26.5, -10, -8.6, 2.8), (23.4, -26, -9.2, -9.0, 3.2), "steel"), ((23.4, -26, -9.2, -9.0, 3.2), (25.6, -24.5, -12.5, -7.8, 2.0), "hull")]
    for lo, hi, row in levels:
        a, b = deck(*lo), deck(*hi)
        m.loft([a, b], row, u0=lo[0] * 0.1, seg=7)
        m.poly(b, "trim" if row != "steel" else "steel", vec(0, 1, 0))
    # The bridge's one unbroken window, and lit decks under it.
    for y, x0, x1, z0, z1, h, row in ((22.5, -26.3, -9.4, -8.85, 3.05, 0.62, "white"), (19.0, -29.2, -8.1, -8.45, 2.65, 0.24, team), (16.6, -32.3, -4.1, -9.95, 4.15, 0.22, team)):
        lo, hi = deck(y - h / 2, x0 - 0.06, x1 + 0.1, z0 - 0.06, z1 + 0.06), deck(y + h / 2, x0 - 0.06, x1 + 0.1, z0 - 0.06, z1 + 0.06)
        for i in range(8):
            j = (i + 1) % 8
            face(m, [lo[i], lo[j], hi[j], hi[i]], (lo[i] + lo[j]) / 2 - lo.mean(0), row, seg=40)
    for y in (17.5, 20.2, 20.9):
        windows(m, rng, np.arange(-27, -11, 0.95), (y,), 4.0 if y < 18 else 2.62, "Z", 0.55)
        windows(m, rng, np.arange(-27, -11, 0.95), (y,), -9.8 if y < 18 else -8.42, "z", 0.55)
    m.lamp((-7.6, 22.4, -2.9), (1, -0.6, 0), (8, 0.6), "white", 170)
    # Masts: one tall lattice, two whips, and the flat faces of a radar that need not turn.
    m.tube((-20, 25.6, -2.9), (-20, 33, -2.9), 0.42, 0.14, n=7, row="steel")
    m.solid_box((-20.4, 25.6, -3.3), (-19.6, 33.6, -2.5))       # also keeps the rocks above it (carriers.ts)
    m.box((-20.25, 33, -3.15), (-19.75, 33.6, -2.65), side="red", top="red", bevel=0)
    for y, w in ((27.4, 3.4), (28.7, 2.6), (30.4, 1.8)):
        m.box((-20.12, y, -2.9 - w), (-19.88, y + 0.35, -2.9 + w), side="trim", top="steel", bottom="dark", bevel=0)
        for s in (-1, 1):
            m.tube((-20, y, -2.9 + s * w), (-20, y + 1.3, -2.9 + s * w), 0.07, 0.04, n=4, row="steel")
    for x, z, h in ((-24, -6.6, 5.4), (-24, 0.8, 4.2), (-14, 1.0, 2.4)):
        m.tube((x, 25.6, z), (x, 25.6 + h, z), 0.13, 0.05, n=5, row="steel")
    panel = [vec(-13.4, 25.6, -6.2), vec(-13.4, 25.6, 0.4), vec(-14.8, 29.4, -0.4), vec(-14.8, 29.4, -5.4)]
    back = [p + vec(-0.7, 0, 0) for p in panel]
    face(m, panel, vec(1, 0.3, 0), "tech", seg=4)
    face(m, back, vec(-1, 0, 0), "steel", seg=9)
    for i in range(4):
        j = (i + 1) % 4
        s = [panel[i], panel[j], back[j], back[i]]
        face(m, s, sum(s) / 4 - sum(panel + back) / 8, "paint", seg=9)
    m.solid_box((-33, 15, -10.4), (-3, 18.2, 4.6))
    m.solid_box((-29.5, 18.2, -9), (-9, 25.6, 3.2))
    m.solid_box((-15.5, 25.6, -6.2), (-13.4, 29.4, 0.4))
    # A trench along the roof to the bow, full of plant, with a lit floor.
    for s, z in ((-1, -7.4), (1, 4.6)):
        a, b = sorted((z, z + s * 1.1))
        m.block((-3, 15, a), (40, 16.7, b), side="hull", top="paint", bevel=0.25, seg=9, tile=1.7)
    m.floor(-3, 40, -7.4, 4.6, y=15.25, row="tech", tile=4, seg=8)
    for z in (-6.7, 3.9):
        m.box((-3, 15.25, z - 0.12), (39.5, 15.55, z + 0.12), side=team, top=team, bevel=0, seg=20)
        m.lamp((18, 15.7, z), (0, 0.6, -np.sign(z)), (40, 0.4), team, 190)
    for z, r, row in ((-4.9, 0.42, "cable"), (-3.9, 0.3, "steel"), (1.9, 0.42, "cable"), (2.9, 0.24, "accent")):
        m.tube((-2, 15.9, z), (40, 15.9, z), r, n=7, row=row, tile=9, seg=9)
    for x in np.arange(2, 40, 7.5):
        m.box((x - 0.5, 15.25, -7.2), (x + 0.5, 17.2, 4.4), side="paint", top="steel", bevel=0.2, seg=12)
    for x, w in ((5.7, 4.6), (13.2, 5), (28.2, 5), (35.7, 4.4)):
        m.block((x - w / 2, 15.25, -2.9), (x + w / 2, 17.9, 0.9), side="tech", top="trim", bevel=0.35, u0=x * 0.07)
    m.tube((20.7, 15.2, -1), (20.7, 18.2, -1), 2.2, 1.7, n=16, row="hull", tile=3, caps=(None, "dark"))
    clutter(m, rng, 34, lambda: (rng.uniform(-1, 39), 15.25, rng.uniform(-6.2, 3.4)), (0.3, 1.5), (0.5, 1.9))
    # Guns: heavy ones on the shoulders, light ones by the stern.
    for x, z in ((13, 9.3), (29, 9.3), (13, -11.6), (29, -11.6)):
        turret(m, x, 15.3 if z > 0 else 14.6, z, 1 if z > 0 else -1)
    for x, z in ((-39, 8.2), (-39, -10)):
        turret(m, x, 15.9, z, 1 if z > 0 else -1, 0.72)
    # Flight control, over the mouth.
    block(m, (-7, 11.7, LIP - 2), (7, 14.6, LIP + 2.4), 0.5, side="hull", top="tech", bottom="dark")
    flat(m, 0, 13.5, LIP + 2.46, 12, 0.5, "Z", "white")
    flat(m, 0, 12.4, LIP + 2.46, 12, 0.18, "Z", team)
    m.lamp((0, 13, LIP + 3), (0, -0.4, 1), (11, 0.6), "white", 130)


def prong(m, team, z, y, wide, x0, x1):
    """One arm of the forked bow."""
    side = np.sign(z)
    def cut(x, w, h, dz=0.0, dy=0.0):
        o = np.array([(-0.5, 1), (0.5, 1), (1, 0.45), (1, -0.45), (0.5, -1), (-0.5, -1), (-1, -0.45), (-1, 0.45)]) * (w, h) + (z + dz, y + dy)
        return np.stack([np.full(8, x), o[:, 1], o[:, 0]], 1)
    L = x1 - x0
    rings = [cut(x0, wide, 6.4), cut(x0 + L * 0.42, wide, 6.0), cut(x0 + L * 0.44, wide * 0.86, 5.0), cut(x0 + L * 0.66, wide * 0.84, 4.4, -side * 0.3, -0.3),
             cut(x0 + L * 0.68, wide * 0.94, 4.7, -side * 0.3, -0.3), cut(x1 - 3, wide * 0.7, 2.6, -side * 1.0, -1.2), cut(x1, wide * 0.4, 1.4, -side * 1.3, -1.6)]
    m.loft(rings, rows=["trim", "hull", "tech", "hull", "dark", "hull", "tech", "hull"], tile=3.4, seg=6, u0=z)
    m.poly(rings[-1], "steel", vec(1, 0, 0))
    m.poly(rings[0], "dark", vec(-1, 0, 0))
    for a, b in ((0, 1), (2, 3), (4, 5)):
        solid_between(m, rings[a], rings[b])
    # The inner face glows onto the gun between the arms; the outer one wears the team's paint.
    zi = z - side * (wide * 0.86 + 0.04)
    m.box((x0 + L * 0.45, y - 0.35, min(zi, zi - side * 0.12)), (x0 + L * 0.65, y + 0.05, max(zi, zi - side * 0.12)), side=team, top=team, bottom=team, bevel=0)
    m.lamp((x0 + L * 0.55, y, zi - side * 0.6), (0, 0, -side), (L * 0.2, 0.5), team, 120)
    zo = z + side * (wide + 0.03)
    s = 1 if side > 0 else -1
    a, b = x0 + 2, x0 + L * 0.40
    p = [vec(a, y - 2.6, zo), vec(b, y - 2.6, zo), vec(b, y + 2.6, zo), vec(a, y + 2.6, zo)]
    face(m, p, vec(0, 0, s), "hull", f"LIVERY_{team.upper()}", 0.2, seg=6)
    # And over the shoulder of its long part, a stripe of it.
    q, r_ = rings[2], rings[3]
    i, j = (1, 2) if side > 0 else (0, 7)
    lift = vec(0, 0.05, side * 0.05)
    face(m, [q[i] + lift, r_[i] + lift, r_[j] + lift, q[j] + lift], vec(0, 1, side), "hull", f"LIVERY_{team.upper()}", 0.4, seg=6)


def engines(m, team, rng):
    """Two great drives and four that steer, on a stern full of plant, under a cowl."""
    m.poly(ring(-54, 0.9, 0.86), "dark", vec(-1, 0, 0))
    for lo, hi, row in (((-55.4, -6, -2.0), (-54, 13, 0.4), "tech"), ((-54.7, 11.0, -13), (-54, 11.7, 11), "cable"), ((-54.7, -4.7, -13), (-54, -4.0, 11), "cable")):
        m.box(lo, hi, side=row, top="steel", bottom="steel", bevel=0.15, skip="X")
    for z, y, r, x in ENGINES:
        big = r > 3
        m.tube((x, y, z), (-53.6, y, z), r, r * 0.80, n=28 if big else 14, row="hull" if big else "steel", tile=3.2, seg=7)
        m.tube((x, y, z), (x + 3.4 * r / 5, y, z), r * 0.94, r * 0.62, n=28 if big else 14, row="dark", inside=True)
        n = 24 if big else 14
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)
        disc = lambda rad, dx: np.stack([np.full(n, x + dx), y + np.sin(a) * rad, z + np.cos(a) * rad], 1)
        m.poly(disc(r * 0.64, 3.3 * r / 5), team, vec(-1, 0, 0), u0=1 / 16)       # clear of the strip's gaps
        m.lamp((x - 0.4, y, z), (-1, 0, 0), r * 1.3, team, 420 if big else 60)
        m.solid_tube((x, y, z), (-53.6, y, z), r, r * 0.85, n=8)
        if not big:
            continue
        for k, (dx, w) in enumerate(((0.05, 0.9), (2.4, 0.5), (4.2, 0.5))):
            m.tube((x + dx, y, z), (x + dx + w, y, z), r * (1.04 - 0.03 * k), n=28, row="paint" if k else "steel", seg=9)
        for k in range(10):                                                        # ribs that carry the bell
            t = k / 10 * 2 * np.pi
            c, s = np.cos(t), np.sin(t)
            q = [vec(x + 0.6, y + s * r * w, z + c * r * w) for w in (0.98, 1.13)] + [vec(-54, y + s * r * w, z + c * r * w) for w in (1.10, 0.80)]
            out = vec(0, c, -s)
            for d in (1, -1):
                face(m, [p + out * 0.16 * d for p in q], out * d, "steel", seg=20)
    clutter(m, rng, 1, lambda: (-52, 15.7, 0))
    # A cowl over and under the bells, open at the sides.
    for y0, y1, sign in ((16.2, 14.6, 1), (-9.4, -8.2, -1)):
        lo, hi = min(y0, y1), max(y0, y1)
        m.block((-60.5, lo, -13.5), (-44, hi, 11.5), side="hull", top="hull", bottom="tech", bevel=0.4, tile=3 if sign > 0 else 1.4, seg=7)
        m.box((-60.9, (lo + hi) / 2 - 0.15, -12), (-60.4, (lo + hi) / 2 + 0.15, 10), side=team, top=team, bottom=team, bevel=0, seg=30)
    # Radiators: what a drive like this cannot throw out behind, it glows off.
    for z, lean in ((-11.5, -0.75), (9.0, 0.75)):
        for k in range(5):
            x = -58.6 + k * 3.5
            foot, tip = vec(x, 16.0, z), vec(x - 1.8, 24.5 - k * 0.7, z + lean * 8)
            for w0, w1, row, t in ((2.9, 2.3, "tech", 0.10),):
                p = [foot, foot + vec(w0, 0, 0), tip + vec(w1, 0, 0), tip]
                n = unit(np.cross(p[1] - p[0], p[3] - p[0]))
                for d in (1, -1):
                    face(m, [v + n * t * d for v in p], n * d, row, seg=5, u0=k * 0.3)
                rim = [p[3] + n * t, p[2] + n * t, p[2] - n * t, p[3] - n * t]
                face(m, rim, tip - foot, "amber", seg=20)
                for e, o in (((0, 3), vec(-1, 0, 0)), ((1, 2), vec(1, 0, 0))):
                    face(m, [p[e[0]] + n * t, p[e[1]] + n * t, p[e[1]] - n * t, p[e[0]] - n * t], o, "amber" if o[0] < 0 else "steel", seg=20)
        a, b = vec(-59, 16, z), vec(-41, 16, z)
        m.tube(a + vec(0, 0.3, 0), b + vec(0, 0.3, 0), 0.5, n=8, row="paint", caps=("steel", "steel"), seg=9)
        c, d = vec(-60.4, 24.3, z + lean * 8), vec(-43, 21.8, z + lean * 7.6)
        # Half a metre through: a ship that touches a bare sheet can end up on either side of it.
        n = unit(np.cross(b - a, c - a)) * 0.5
        solid_between(m, [p - n for p in (a, b, d, c)], [p + n for p in (a, b, d, c)])


def hull(team):
    m = Mesh()
    rng = np.random.default_rng(7)
    # Amidships the skin is open where the hangar is; bow and stern are closed.
    xs = np.linspace(-END, END, 5)
    dark = ["trim", "hull", "tech", "tech", "tech", "tech", "dark", "tech", "trim", "hull"]        # what shows between the plates
    m.loft([ring(x) for x in xs], rows=dark, closed=False, tile=3.4, seg=7)
    bow = [ring(END), ring(43), ring(44, 0.90, 0.90), ring(55, 0.80, 0.74, -0.4), ring(56, 0.66, 0.60, -0.6), ring(66, 0.40, 0.34, -0.8, -1.0)]
    stern = [ring(-END), ring(-46), ring(-47, 0.97, 0.96), ring(-54, 0.9, 0.86)]
    m.loft(bow, rows=[*SKIN_ROWS[:6], "tech", *SKIN_ROWS[7:]], tile=3.4, seg=6, u0=0.17)
    m.loft(stern, rows=dark, tile=3.4, seg=6, u0=0.43)
    m.poly(bow[-1], "tech", vec(1, 0, 0))
    for rings in (bow, stern):
        for a, b in zip(rings, rings[1:]):
            if abs(b[0][0] - a[0][0]) > 2:
                solid_between(m, a, b)
    # Armour, strake by strake.
    P = lambda i, f, j: np.array(SKIN[i]) + (np.array(SKIN[j]) - np.array(SKIN[i])) * f
    strake = lambda x0, x1, p, q, **k: plating(m, team, rng, x0, x1, p, q, **k)
    strake(-45.5, 42.5, SKIN[1], SKIN[2], step=9, thick=0.45, wide=0.94)
    strake(-45.5, 42.5, P(2, 0.02, 3), P(2, 0.27, 3), step=7, thick=0.5)
    strake(-45.5, 42.5, P(2, 0.86, 3), P(2, 0.99, 3), step=9, thick=0.5)
    strake(-45.5, 42.5, P(3, 0.03, 4), P(3, 0.97, 4), step=8, livery=(2, 3, 9), thick=0.75)
    strake(-45.5, 42.5, (-17, 10.2), (-17, 5.6), step=7.4, livery=(3, 4), thick=0.9)
    strake(-45.5, 42.5, (-17, 1.2), (-17, -2.4), step=8.6, thick=0.9)
    strake(-45.5, 42.5, P(5, 0.05, 6), P(5, 0.95, 6), step=9.5, thick=0.7)
    strake(-45.5, 42.5, P(7, 0.05, 8), P(7, 0.95, 8), step=9.5, thick=0.5)
    for x0, x1 in ((-45.5, -35.2), (35.2, 42.5)):
        strake(x0, x1, (LIP, 0.4), (LIP, 4.4), step=5, thick=0.6)
        strake(x0, x1, (LIP, 5.4), (LIP, 9.3), step=5, livery=(0,), thick=0.6)
    # The trench down the outer flank: windows, pipes, and the team's light.
    windows(m, rng, np.arange(-44, 42, 0.95), (4.9, 4.3, 2.2, 1.7), -17.05, "z", 0.5)
    flat(m, -1.5, 3.3, -17.06, 86, 0.3, "z", team)
    m.lamp((0, 3.3, -17.8), (0, 0, -1), (80, 0.6), team, 300)
    for k in range(9):
        x = -40 + k * 9.6 + rng.uniform(-1.5, 1.5)
        m.box((x - 0.5, 1.1, -17.8), (x + 0.5, 5.7, -16.9), side="paint", top="steel", bevel=0.15, skip="Z")
    windows(m, rng, np.arange(35.4, 42, 0.95), (4.9,), LIP + 0.05, "Z", 0.8)
    windows(m, rng, np.arange(-45, -35, 0.95), (4.9,), LIP + 0.05, "Z", 0.8)
    # Sponsons with guns on the outer flank.
    for x in (-24, 6, 33):
        m.block((x - 3.6, -1.4, -20.2), (x + 3.6, 2.2, -16.9), side="hull", top="tech", bottom="dark", bevel=0.8, tile=3.6, skip="Z")
        m.box((x - 3, 0.1, -20.35), (x + 3, 0.35, -20.1), side=team, top=team, bevel=0)
        turret(m, x, 2.4, -18.4, -1, 0.55)
    # The bow: two arms, and between them the gun the ship is built round.
    prong(m, team, 9.4, 2.2, 3.7, 37, 77)
    prong(m, team, -11.2, 2.2, 3.7, 37, 77)
    m.tube((58, 1.6, -0.9), (70, 1.6, -0.9), 2.5, 2.1, n=14, row="hull", tile=4, caps=(None, "dark"))
    for k, x in enumerate((61.5, 65, 68.5)):
        m.tube((x, 1.6, -0.9), (x + 0.9, 1.6, -0.9), 2.9, 2.8, n=14, row="steel" if k % 2 else "paint", caps=("steel", "steel"))
    for dy in (-1.15, 1.15):
        m.box((66, 1.6 + dy - 0.45, -1.9), (76, 1.6 + dy + 0.45, 0.1), side="steel", top="dark", bottom="dark", bevel=0.15)
    m.box((69.9, 1.2, -1.5), (75, 2.0, -0.3), side=team, top=team, bottom=team, bevel=0, skip="yY")
    m.lamp((73, 1.6, -0.9), (1, 0, 0), 1.6, team, 90)
    m.solid_box((58, -1, -3.4), (76, 4.2, 1.6))
    for x in (59, 62.5):                                       # braces from the arms to the gun
        for z in (-7.8, 6.0):
            m.box((x - 0.5, 0.9, min(z, -0.9)), (x + 0.5, 2.3, max(z, -0.9)), side="paint", top="steel", bottom="dark", bevel=0.12)
    clutter(m, rng, 16, lambda: (rng.uniform(44, 53), 12.7, rng.uniform(-9, 7)), (0.3, 1.3), (0.6, 2.2))
    engines(m, team, rng)
    # Belly: keel, tanks, a sensor fin and a cradle of pipes.
    m.block((-34, -9.6, -7), (40, -8, 5), side="tech", top=None, bottom="dark", bevel=0.4, tile=1.6)
    for x in (-22, -14, -6, 20, 28):
        m.tube((x, -10.4, -5.4), (x, -10.4, 3.4), 1.9, n=12, row="hull", tile=8, caps=("steel", "steel"))
    fin = [np.array([(x0, y, -1 - w), (x1, y, -1 - w * 0.6), (x1, y, -1 + w * 0.6), (x0, y, -1 + w)]) for y, x0, x1, w in ((-9.2, 0, 15, 1.5), (-15, 3, 11, 0.7))]
    m.loft(fin, "hull", tile=3)
    m.poly(fin[1], team, vec(0, -1, 0))
    solid_between(m, *fin)
    posts(m, team)
    tower(m, team, rng)
    # Solid amidships: roof, belly, back.
    for outline in ([(z, y) for z, y in SKIN[:5]] + [(-17, 9.5)], [(-17, 0)] + SKIN[5:]):
        a, b = (np.array([(x, y, z) for z, y in outline]) for x in (-END, END))
        solid_between(m, a, b)
    m.solid_box((-END, 0, -17.7), (END, CEILING, REAR + 0.95))
    return m


def build(team):
    m, h = hull(team), hangar(team)
    m.parts["HALL"] = h.parts.pop("KIT")
    m.solid += h.solid
    m.lamps += h.lamps
    return m


def only(m, mat):
    part = Mesh()
    part.parts[mat] = m.parts[mat]
    return part


def light(m, samples=96):
    """Baked light of both materials, each against the light it will really stand in."""
    import bpy
    bake.reset()
    bake.add_mesh(m)
    bake.lights(m, sun_dir=None)
    sky = next(n for n in bpy.context.scene.world.node_tree.nodes if n.type == "BACKGROUND").inputs["Color"]
    out = {}
    for mat in m.parts:
        dome, level = (SKY_IN_HALL, 1.0) if mat == "HALL" else (HULL_LIGHT, HULL_LIGHT)
        sky.default_value = (dome, dome, dome, 1)
        out.update(bake.bake(only(m, mat), scene=False, sun_dir=None, samples=samples, engine=lambda n, _=None: np.full((len(n), 3), level)))
    return out


def write(team):
    m = build(team)
    # A flame's space looks along the bow: +z forward, and so +x to port.
    nozzles = [{"pos": [-z, y, x + 1.5], "radius": round(r * 0.62, 2), "length": round(r * 6.4, 1)} for z, y, r, x in ENGINES]
    write_prop(f"carrier-{team}", f"Carrier ({team})", "structure", m, light(m), impact=12, exhaust={"preset": FLAME[team], "nozzles": nozzles})
