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
ENGINES = ((-8.2, 7.4), (6.4, 7.4), (-8.2, -0.6), (6.4, -0.6))      # (z, y)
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


def tower(m, team):
    """Command tower, sensors and guns: everything that stands on the roof."""
    block(m, (-29, 15, -10), (-5, 17.6, 5), 0.5, side="tech", top="hull", tile=2.6)
    block(m, (-26, 17.6, -8), (-9, 21, 3), 0.6, side="hull", top="tech")
    block(m, (-23, 21, -7), (-11.5, 24.6, 2), 0.7, side="hull", top="trim")
    for z, face in ((2.05, "Z"), (-7.05, "z")):
        flat(m, -17.2, 23.2, z, 9.4, 0.55, face, "white")
        flat(m, -17.5, 19.6, z + (1 if z > 0 else -1), 13, 0.35, face, team)
    flat(m, -11.45, 23.2, -2.5, 7.0, 0.55, "X", "white")
    flat(m, -4.95, 16.3, -2.5, 11, 0.4, "X", team)
    m.lamp((-10.8, 22.6, -2.5), (1, -0.6, 0), (6, 0.5), "white", 160)
    m.tube((-19, 24.6, -2.5), (-19, 33, -2.5), 0.45, 0.16, n=8, row="steel")
    m.tube((-21.4, 24.6, -4.6), (-21.4, 29, -4.6), 0.2, 0.1, n=6, row="steel")
    m.solid_box((-19.4, 24.6, -2.9), (-18.6, 33.6, -2.1))       # also keeps the rocks above it (carriers.ts)
    m.box((-19.3, 33, -2.8), (-18.7, 33.6, -2.2), side="red", top="red", bevel=0)
    for y, w in ((27.5, 3.2), (29.6, 2.2)):
        m.box((-19.15, y, -2.5 - w), (-18.85, y + 0.5, -2.5 + w), side="trim", top="steel", bottom="dark", bevel=0.05)
    m.tube((-14, 24.6, -2.5), (-14, 26, -2.5), 0.5, n=10, row="dark")
    d = unit(vec(0.7, 0.55, 0.45))
    m.tube(vec(-14, 26.2, -2.5), vec(-14, 26.2, -2.5) + d * 1.3, 0.5, 2.3, n=18, row="paint")
    m.tube(vec(-14, 26.2, -2.5) + d * 0.1, vec(-14, 26.2, -2.5) + d * 1.28, 0.45, 2.24, n=18, row="steel", inside=True)
    # A spine from the tower to the bow, with plant and pipes on it.
    block(m, (-5, 15, -6), (38, 16.3, 1.5), 0.3, side="trim", top="deck")
    for x, w, h, z, d_, row in ((0, 5, 1.8, -2.4, 4, "tech"), (8, 4, 1.2, -3.4, 3, "hull"), (22, 6, 2.0, -2.2, 4.6, "tech"), (33, 5, 1.3, -2.6, 4, "hull")):
        m.box((x - w / 2, 16.3, z - d_ / 2), (x + w / 2, 16.3 + h, z + d_ / 2), side=row, top="trim", bevel=0.2, u0=x * 0.07)
    for z in (3.2, 4.1):
        m.tube((-4, 15.35, z), (40, 15.35, z), 0.36, n=8, row="cable", tile=8)
    for x, z in ((14.5, 7.6), (30, 7.6), (14.5, -10.2), (30, -10.2)):
        turret(m, x, 15 if z > 0 else 14.2, z, 1 if z > 0 else -1)
    # Flight control, over the mouth.
    block(m, (-7, 11.7, LIP - 2), (7, 14.6, LIP + 2.4), 0.5, side="hull", top="tech", bottom="dark")
    flat(m, 0, 13.3, LIP + 2.46, 12, 0.7, "Z", "white")
    m.lamp((0, 13, LIP + 3), (0, -0.4, 1), (11, 0.6), "white", 130)


def turret(m, x, y, z, side):
    m.tube((x, y - 1.2, z), (x, y + 0.7, z), 2.1, 1.9, n=14, row="trim", caps=(None, "steel"))
    m.box((x - 1.6, y + 0.7, z - 1.4), (x + 1.6, y + 2.2, z + 1.4), side="hull", top="tech", bevel=0.4)
    for dx in (-0.65, 0.65):
        m.tube((x + dx, y + 1.45, z + side * 1.2), (x + dx, y + 1.9, z + side * 5.4), 0.26, 0.2, n=8, row="dark", caps=(None, "dark"))
    m.solid_box((x - 1.9, y - 0.5, z - 1.7), (x + 1.9, y + 2.2, z + 1.7))


def hull(team):
    m = Mesh()
    # Amidships the skin is open where the hangar is; bow and stern are closed.
    xs = np.linspace(-END, END, 5)
    m.loft([ring(x) for x in xs], rows=SKIN_ROWS, closed=False, tile=6, seg=6)
    for x in xs[1:-1]:
        m.box((x - 0.6, 14.9, -11), (x + 0.6, 15.22, 11.4), side="steel", top="paint", bevel=0.06)
    bow = [ring(END), ring(40), ring(41, 0.95, 0.95), ring(50, 0.86, 0.82, -0.4), ring(51, 0.80, 0.74, -0.4), ring(61, 0.42, 0.34, -0.8, -1.2)]
    stern = [ring(-END), ring(-39), ring(-40, 1.05, 1.06), ring(-46, 1.05, 1.06), ring(-47, 0.97, 0.96), ring(-54, 0.9, 0.86)]
    m.loft(bow, rows=SKIN_ROWS, tile=6, seg=6, u0=0.17)
    m.loft(stern, rows=SKIN_ROWS, tile=6, seg=6, u0=0.43)
    m.poly(bow[-1], "tech", vec(1, 0, 0))
    m.poly(stern[-1], "dark", vec(-1, 0, 0))
    for rings in (bow, stern):
        for a, b in zip(rings, rings[1:]):
            if abs(b[0][0] - a[0][0]) > 2:
                solid_between(m, a, b)
    # The bow's lit edge and the sensors under it.
    m.box((60.6, 0.8, -7.4), (61.5, 1.5, 5.4), side=team, top=team, bevel=0)
    m.lamp((62.2, 1.1, -1), (1, 0, 0), (0.6, 12), team, 160)
    for z in (-4.5, -1.5, 1.5):
        m.tube((60.5, -0.6, z), (66.5, -0.6, z), 0.22, 0.1, n=6, row="steel", caps=(None, "dark"))
    # Engines, on a plate with some plant between them.
    for lo, hi, row in (((-54.9, -5.4, -2.2), (-54, 12.2, 0.4), "tech"), ((-54.6, 2.5, -13.6), (-54, 4.3, 12.2), "trim"),
                        ((-54.5, 11.6, -13), (-54, 12.4, 11), "cable"), ((-54.5, -5.6, -13), (-54, -4.8, 11), "cable")):
        m.box(lo, hi, side=row, top="steel", bottom="steel", bevel=0.15, skip="X")
    for z, y in ENGINES:
        m.tube((-60, y, z), (-53.6, y, z), 3.7, 3.0, n=20, row="steel", tile=3.2)
        m.tube((-60, y, z), (-56.6, y, z), 3.5, 2.5, n=20, row="dark", inside=True)
        a = np.linspace(0, 2 * np.pi, 20, endpoint=False)
        m.poly(np.stack([np.full(20, -56.7), y + np.sin(a) * 2.55, z + np.cos(a) * 2.55], 1), team, vec(-1, 0, 0), u0=1 / 16)       # clear of the strip's gaps
        m.lamp((-60.4, y, z), (-1, 0, 0), 5, team, 260)
        m.tube((-60.05, y, z), (-59.2, y, z), 3.85, n=20, row="paint")
        m.solid_tube((-60, y, z), (-53.6, y, z), 3.8, 3.1, n=8)
    # Belly: keel, tanks and a cradle of pipes.
    m.block((-30, -9.6, -7), (36, -8, 5), side="tech", top=None, bottom="dark", bevel=0.4, tile=1.6)
    for x in (-22, -8, 6, 20):
        m.tube((x, -10.2, -5), (x, -10.2, 3), 1.7, n=14, row="hull", tile=8, caps=("steel", "steel"))
    # Cabins: rows of small windows, thinned out so no two decks look alike.
    rng = np.random.default_rng(7)
    for y in (8.2, 6.4, 4.0, 1.2):
        for x in np.arange(-31, 32, 1.6):
            if rng.random() < 0.42:
                flat(m, x, y, -17.05, 0.8, 0.34, "z", "white" if rng.random() < 0.8 else "amber")
    for y in (7.6, 5.4, 2.0):
        for x in (*np.arange(35.5, 40, 1.4), *np.arange(-38.5, -35, 1.4)):
            if rng.random() < 0.7:
                flat(m, x, y, LIP + 0.05, 0.8, 0.34, "Z", "white")
    # Painted bands and a run of plant along the outer flank.
    for x0, x1, y0, y1, row in ((-28, -12, -1.6, 0.0, "trim"), (-4, 26, 9.3, 10.1, "cable"), (4, 14, -1.8, 0.2, "tech")):
        m.box((x0, y0, -17.7), (x1, y1, -16.9), side=row, top="steel", bottom="dark", bevel=0.1, skip="Z")
    flat(m, 0, 2.7, -17.06, 60, 0.4, "z", team)
    m.lamp((0, 2.7, -17.8), (0, 0, -1), (60, 0.6), team, 260)
    posts(m, team)
    tower(m, team)
    # Solid amidships: roof, belly, back.
    for outline in ([(z, y) for z, y in SKIN[:5]] + [(-17, 9.5)], [(-17, 0)] + SKIN[5:]):
        a, b = (np.array([(x, y, z) for z, y in outline]) for x in (-END, END))
        solid_between(m, a, b)
    m.solid_box((-END, 0, -17), (END, CEILING, REAR + 0.95))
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
    for mat, dome, level in (("KIT", HULL_LIGHT, HULL_LIGHT), ("HALL", SKY_IN_HALL, 1.0)):
        sky.default_value = (dome, dome, dome, 1)
        out.update(bake.bake(only(m, mat), scene=False, sun_dir=None, samples=samples, engine=lambda n, _=None: np.full((len(n), 3), level)))
    return out


def write(team):
    m = build(team)
    # A flame's space looks along the bow: +z forward, and so +x to port.
    nozzles = [{"pos": [-z, y, -58.5], "radius": 2.3, "length": 24} for z, y in ENGINES]
    write_prop(f"carrier-{team}", f"Carrier ({team})", "structure", m, light(m), impact=12, exhaust={"preset": FLAME[team], "nozzles": nozzles})
