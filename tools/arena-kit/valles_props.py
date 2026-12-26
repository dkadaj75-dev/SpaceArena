"""What stands in the canyon. As in `station_props`, everything is in the arena's own coordinates."""
from types import SimpleNamespace

import numpy as np

import props
import station_props as parts
import valles as site
from mesh import Mesh, place, unit, vec
from rift import smooth_line
from station_props import TAU, lamp_post, mast_light, pipe, radiators, rail_fence, rover, turned

ALOFT = 17.0            # height of a repair gate's middle over the ground
# (x, height over the ground, z, yaw)
GATES = [(-138.0, ALOFT, 2.0, 1.45), (52.0, ALOFT, -112.0, 0.9), (244.0, ALOFT, 74.0, -0.7)]


def flat(level, **where):
    """A stand-in for the station's ground, to build one of its pieces on and set it down somewhere else."""
    return SimpleNamespace(height=lambda x, z: np.zeros(np.shape(x)) + level, **where)


def borrowed(fn, ground, *shift):
    kept, parts.st = parts.st, ground
    try:
        return Mesh().merge(fn(), place(*shift))
    finally:
        parts.st = kept


def air_plant():
    """What the town breathes: air is drawn in below, split, and stored as oxygen in the stack."""
    m = Mesh()
    cx, cz = site.PLANT
    y = site.LEVEL
    at = lambda a, r, v: vec(cx + np.cos(a) * r, y + v, cz + np.sin(a) * r)
    turned(m, cx, cz, [(19.5, y - 1.0, "trim"), (18.8, y + 1.4, "deck"), (9.2, y + 1.4, "tech"), (8.6, y + 5.2, "hull"), (7.4, y + 6.2, "steel"), (6.0, y + 6.2, None)], n=28, tile=6)
    # The stack: four lit bands of liquid oxygen between white collars, and a crown that lets the rest go.
    v = y + 6.2
    for k in range(4):
        r = 5.8 - k * 0.45
        m.tube((cx, v, cz), (cx, v + 1.3, cz), r + 0.9, n=24, row="hull", caps=("dark", "steel"))
        m.tube((cx, v + 1.3, cz), (cx, v + 5.4, cz), r - 0.5, n=24, row="blue", repeat=6)
        for a in np.linspace(0, TAU, 8, endpoint=False):
            m.tube((cx + np.cos(a) * r, v + 1.2, cz + np.sin(a) * r), (cx + np.cos(a) * r, v + 5.5, cz + np.sin(a) * r), 0.26, n=6, row="steel")
            if k % 2 == 0:
                m.lamp((cx + np.cos(a) * (r + 1.6), v + 3.3, cz + np.sin(a) * (r + 1.6)), (np.cos(a), -0.15, np.sin(a)), (2, 2.8), "blue", 520)
        v += 5.4
    turned(m, cx, cz, [(5.4, v, "hull"), (5.4, v + 1.6, "trim"), (3.2, v + 4.2, "steel"), (3.8, v + 5.4, "dark"), (3.3, v + 5.4, None)], n=24)
    m.tube((cx, v + 5.4, cz), (cx, v + 1.0, cz), 3.3, 2.6, n=20, row="dark", inside=True)
    m.poly(np.array([(cx + np.cos(a) * 2.7, v + 1.2, cz + np.sin(a) * 2.7) for a in np.linspace(0, TAU, 16, endpoint=False)]), "amber", vec(0, 1, 0))
    top = v + 5.4
    # Six intakes round the foot, each a drum with a fan in it, and the ducts that feed the stack.
    for k in range(6):
        a = k / 6 * TAU + TAU / 12
        d, t = vec(np.cos(a), 0, np.sin(a)), vec(-np.sin(a), 0, np.cos(a))
        o = vec(cx, y, cz) + d * 14.2
        m.tube(o + [0, 0.4, 0], o + [0, 4.2, 0], 3.5, n=18, row="tech", tile=4)
        m.tube(o + [0, 4.2, 0], o + [0, 5.2, 0], 3.5, 4.0, n=18, row="paint")
        m.tube(o + [0, 5.2, 0], o + [0, 5.5, 0], 4.0, 3.4, n=18, row="steel")
        m.tube(o + [0, 5.5, 0], o + [0, 3.4, 0], 3.4, 3.1, n=18, row="dark", inside=True)
        m.poly(np.array([o + vec(np.cos(b) * 3.15, 3.5, np.sin(b) * 3.15) for b in np.linspace(0, TAU, 14, endpoint=False)]), "dark", vec(0, 1, 0))
        for b in np.linspace(0, TAU, 6, endpoint=False):
            u, w = vec(np.cos(b), 0, np.sin(b)), vec(-np.sin(b), 0, np.cos(b))
            m.quad(o + u * 0.5 + w * 0.5 + [0, 4.9, 0], o + u * 0.5 - w * 0.5 + [0, 4.4, 0], o + u * 3.0 - w * 0.8 + [0, 4.4, 0], o + u * 3.0 + w * 0.8 + [0, 4.9, 0], row="steel")
        m.tube(o + [0, 4.2, 0], o + [0, 5.4, 0], 0.55, n=8, row="hull", caps=(None, "steel"))
        q = o - d * 3.2 + [0, 2.4, 0]
        m.tube(q, q - d * 3.6, 1.15, n=12, row="trim", tile=4)
        m.lamp(o + d * 4.6 + [0, 4.6, 0], d * 0.5 - [0, 1, 0], 1.0, "white", 260)
        # Buttresses, from between the intakes to the collars of the stack.
        b = a + TAU / 12
        d, t = vec(np.cos(b), 0, np.sin(b)), vec(-np.sin(b), 0, np.cos(b))
        c = vec(cx, y, cz)
        prof = [(16.6, 1.4, 1.1), (14.6, 9.0, 1.0), (10.2, 17.5, 0.8), (6.2, 22.6, 0.6)]
        rings = [np.array([c + d * r - t * w + [0, h, 0], c + d * r + t * w + [0, h, 0], c + d * (r - 2.4) + t * w + [0, h, 0], c + d * (r - 2.4) - t * w + [0, h, 0]]) for r, h, w in prof]
        m.loft(rings, rows=["paint", "hull", "steel", "hull"], seg=7)
        for p, q in zip(rings, rings[1:]):
            m.solid_tube(p.mean(0), q.mean(0), 1.5, n=4)
        if k % 2:
            m.tube(at(b, 15.8, 1.4), at(b, 15.8, 12), 0.12, n=5, row="steel")
    # Beacon.
    m.tube((cx, top - 2, cz), (cx, top + 5, cz), 0.16, n=5, row="steel")
    m.box((cx - 0.3, top + 5, cz - 0.3), (cx + 0.3, top + 5.7, cz + 0.3), side="red", top="red", bevel=0)
    m.solid_tube((cx, y - 1, cz), (cx, y + 5.4, cz), 18.6, 17.6, n=16)
    m.solid_tube((cx, y + 5.4, cz), (cx, top, cz), 6.8, 3.8, n=12)
    return m


def greenhouses():
    """Long glass vaults, warm inside."""
    m = Mesh()
    gx, gz = site.GREENHOUSES
    y = site.LEVEL
    r, half = 5.6, 19.0
    for k in range(3):
        z = gz + (k - 1) * 14.5
        arc = lambda x, q=0.0: np.array([(x, y + 0.9 + np.sin(a) * (r + q), z - np.cos(a) * (r + q)) for a in np.linspace(0, np.pi, 9)])
        m.block((gx - half - 0.6, y - 0.8, z - r - 0.5), (gx + half + 0.6, y + 0.9, z + r + 0.5), side="trim", top="deck", bevel=0.12, seg=8, skip="y")
        for i in range(8):                          # bands along the vault: glass between two strips of light
            x = np.linspace(-half, half, 9)
            for x0, x1 in zip(x, x[1:]):
                p, q = arc(gx + x0), arc(gx + x1)
                m.quad(q[i], q[i + 1], p[i + 1], p[i], row={2: "amber", 5: "amber"}.get(i, "tech"), tile=5, mat="CELL" if i not in (2, 5) else "KIT")
        for x in np.linspace(-half, half, 9):
            p = arc(gx + x, 0.12)
            for a, b in zip(p, p[1:]):
                m.tube(a, b, 0.17, n=5, row="hull", seg=16)
        for s in (-1, 1):
            m.poly(arc(gx + s * half), "hull", vec(s, 0, 0))
            m.box((gx + s * half - 0.6, y + 0.4, z - 1.4), (gx + s * half + 0.6, y + 4.0, z + 1.4), side="hazard", top="steel", bevel=0.1)
            m.lamp((gx + s * (half + 1.6), y + 4.4, z), (s * 0.6, -1, 0), 0.8, "amber", 200)
            m.lamp((gx, y + 5.2, z + s * (r + 1.5)), (0, -0.7, s), (30, 0.6), "amber", 620)
        m.solid_tube((gx - half, y + 0.9, z), (gx + half, y + 0.9, z), r, n=12)
    x = gx + half + 4.5
    m.tube((x, y + 1.9, gz - 15), (x, y + 1.9, gz + 15), 1.5, n=12, row="hull", tile=5, caps=("steel", "steel"))
    m.solid_tube((x, y + 1.9, gz - 15), (x, y + 1.9, gz + 15), 1.5)
    for k in range(3):
        z = gz + (k - 1) * 14.5
        m.tube((gx + half, y + 1.9, z), (x, y + 1.9, z), 1.3, n=10, row="steel")
    return m


def lift():
    """The railway up the wall. It is the only way out of the canyon that is not a ship."""
    m = Mesh()
    x, z0 = site.LIFT
    y = site.LEVEL + 1.0
    m.block((x - 9, y - 1, z0 - 7), (x + 9, y + 8, z0 + 6), side="hull", top="deck", bevel=0.6, tile=8, seg=7, skip="y")
    m.box((x - 9.6, y + 8, z0 - 7.6), (x + 9.6, y + 8.8, z0 + 6.6), side="accent", top="steel", bevel=0.2, seg=8)
    for s in (-5.4, 0, 5.4):
        m.box((x + s - 1.8, y + 0.2, z0 - 7.5), (x + s + 1.8, y + 4.8, z0 - 6.9), side="steel", front="dark", top="steel", bevel=0.1)
        m.quad(vec(x + s + 1.6, y + 5.5, z0 - 7.1), vec(x + s - 1.6, y + 5.5, z0 - 7.1), vec(x + s - 1.6, y + 6.1, z0 - 7.1), vec(x + s + 1.6, y + 6.1, z0 - 7.1), row="white")
        m.lamp((x + s, y + 5.6, z0 - 8.4), (0, -1, -0.6), (3, 0.5), "white", 300)
    # Up the rock: far enough above it to clear every ledge, never turning down again.
    zs = np.arange(z0 + 4, 236, 3.0)
    land = np.array([max(site.height(x + s, z) for s in (-3, 0, 3)) for z in zs])
    rise = np.maximum.accumulate(np.maximum(land + 2.2, y + 6))
    k = np.ones(9) / 9
    rise = np.maximum(np.convolve(np.pad(rise, 4, mode="edge"), k, "valid"), land + 1.6)
    path = np.stack([np.full(len(zs), x), rise, zs], 1)
    for a, b, i in zip(path, path[1:], range(len(path))):
        for s in (-2.2, 2.2):
            m.tube(a + [s, 0, 0], b + [s, 0, 0], 0.34, n=6, row="hull", seg=12)
        m.tube(a + [-2.2, 0, 0], a + [2.2, 0, 0], 0.18, n=5, row="steel")
        m.solid_tube(a, b, 1.6, n=6)
        if i % 3 == 1:
            for s in (-2.2, 2.2):
                g = float(site.height(x + s * 1.3, a[2]))
                if a[1] - g > 1:
                    m.tube((x + s * 1.3, g - 1, a[2]), a + [s, 0, 0], 0.42, 0.3, n=6, row="steel", seg=12)
        if i % 5 == 3:
            m.box(a + [2.6, 0.2, -0.3], a + [3.2, 1.0, 0.3], side="amber", top="amber", bevel=0)
            m.lamp(a + [3.8, 0.8, 0], (0.6, -0.4, -1), 0.8, "amber", 160)
    # The car, a third of the way up and not moving.
    i = int(len(path) * 0.42)
    a, w = path[i], unit(path[i + 1] - path[i])
    up = unit(np.cross(w, vec(1, 0, 0)))
    if up[1] < 0:
        up = -up
    box = lambda u, v: np.array([a + vec(sx * 2.9, 0, 0) + w * sz * 4.4 + up * u + w * v for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    m.loft([box(0.5, 0), box(2.0, 0)], "trim", seg=5)
    m.loft([box(2.0, 0), box(3.5, 0)], "white", seg=5)
    m.loft([box(3.5, 0), box(4.6, 0)], "hull", seg=5)
    m.poly(box(4.6, 0), "deck", up)
    m.lamp(a + up * 2.8 - w * 5.4, -w, (4, 1), "white", 260)
    m.solid_tube(a + up * 2.4 - w * 4.4, a + up * 2.4 + w * 4.4, 2.9, n=6)
    return m


def solar():
    """Rows of cells, tipped at a low sun."""
    m = Mesh()
    sun = np.array(site.SUN)
    side = unit(np.cross(vec(0, 1, 0), sun))
    up = np.cross(sun, side)
    up = -up if up[1] < 0 else up
    side = -side if np.cross(up, side) @ sun > 0 else side
    sx, sz = site.SOLAR
    for row in range(4):
        for k in range(5):
            x, z = sx + (k - 2) * 13.0 + row * 1.5, sz + (row - 1.5) * 13.5
            y = parts.ground(x, z)
            c = vec(x, y + 5.0, z)
            hw, hh = 5.6, 3.3
            p = lambda a, b, o=0.0: c + side * a + up * b + sun * o
            m.quad(p(hw, -hh, 0.12), p(-hw, -hh, 0.12), p(-hw, hh, 0.12), p(hw, hh, 0.12), row="deck", tile=2.2, mat="CELL", seg=6)
            m.quad(p(-hw, -hh, -0.12), p(hw, -hh, -0.12), p(hw, hh, -0.12), p(-hw, hh, -0.12), row="steel")
            for a, b, a1, b1 in ((-hw, -hh, hw, -hh), (hw, -hh, hw, hh), (hw, hh, -hw, hh), (-hw, hh, -hw, -hh), (0, -hh, 0, hh)):
                m.tube(p(a, b, 0.06), p(a1, b1, 0.06), 0.17, n=4, row="hull", seg=12)
            m.tube((x, y - 0.5, z), c - sun * 0.2, 0.3, n=7, row="steel")
            m.box((x - 0.8, y - 0.5, z - 0.8), (x + 0.8, y + 0.4, z + 0.8), side="dark", top="steel", bevel=0.1)
            q = np.array([p(a, b, o) for o in (-0.3, 0.3) for a, b in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh))])
            m.add_solid(q, [(0, 1, 2), (0, 2, 3), (4, 6, 5), (4, 7, 6), (0, 5, 1), (0, 4, 5), (1, 6, 2), (1, 5, 6), (2, 7, 3), (2, 6, 7), (3, 4, 0), (3, 7, 4)])
    return m


def works():
    """The water works: ice from under the floor, melted, cleaned and split."""
    level = 0.8
    return borrowed(parts.refinery, flat(level), site.WORKS[0] - 96, site.LEVEL - level, site.WORKS[1] - 10)


def town():
    """The homes, and everything between the big pieces."""
    px, pz = site.PLANT
    homes = [(x - px, z - pz, r) for x, z, r in site.DOMES]
    m = borrowed(parts.domes, flat(0.6, DOMES=homes), px, site.LEVEL - 0.6, pz)
    for line, w in site.ROADS[:-1]:
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
        t = np.gradient(line, axis=0)
        for k, d in enumerate(np.arange(12, s[-1] - 4, 24)):
            i = int(np.searchsorted(s, d))
            out = np.array([t[i][1], -t[i][0]]) / np.linalg.norm(t[i]) * (w / 2 + 2.2) * (1 if k % 2 else -1)
            lamp_post(m, *(line[i] + out), aim=line[i], colour="white" if k % 3 else "amber")
    for x, z, tall, aim, power in ((-276, -50, 24, (px, pz), 6000), (-200, -34, 24, (px, pz), 6000), (-246, 22, 24, (px, pz), 6000), (-148, -74, 20, site.PAD[:2], 4500),
                                   (-140, 34, 22, site.WORKS, 4600), (-344, 78, 20, site.GREENHOUSES, 4200)):
        mast_light(m, x, z, tall, aim, power)
    rng = np.random.default_rng(8)
    for x, z, yaw, tall in ((-206, -50, 0.2, 2), (-212, -60, 1.5, 1), (-272, -46, -0.5, 2), (-204, 8, 0.8, 2), (-240, 74, 0.1, 2), (-208, 78, 1.5, 1), (-140, -112, 0.4, 2), (-200, 60, 0.0, 1)):
        c = Mesh()
        for k in range(tall):
            props.container(c, rng.uniform(-0.5, 0.5), k * 3.2, 0, ("hull", "tech")[int(rng.integers(2))], rng.uniform(0, 0.8))
        m.merge(c, place(x, parts.ground(x, z) - 0.05, z, yaw))
    for x, z, yaw, cargo in ((-392, -37, 1.4, True), (-330, -36, 4.6, False), (-258, 12, 0.3, False), (-204, 4, 0.9, True), (-203, -52, 2.6, False), (-236, 62, 0.2, True), (-70, -92, 1.7, True), (-226, 74, 0.0, False)):
        rover(m, x, z, yaw, cargo)
    for a, b in (((-262, -48), (-250, -58)), ((-222, -58), (-208, -46)), ((-268, 2), (-258, 14))):
        rail_fence(m, a, b)
    # Lines from the plant to the homes and the water works.
    y = site.LEVEL
    for pts, r in (([(px + 18, y + 1.8, pz + 8), (-196, y + 1.8, 24), (-190, y + 1.8, 48)], 0.8), ([(px - 18, y + 1.8, pz + 6), (-272, y + 1.8, 6), (-288, y + 1.8, 14)], 0.7), ([(px - 6, y + 1.6, pz + 20), (-250, y + 1.6, 26), (-262, y + 1.6, 34)], 0.5)):
        pipe(m, pts, r, "hull" if r > 0.6 else "steel", tile=8, collars=7)
        for a, b in zip(pts, pts[1:]):
            a, b = np.array(a), np.array(b)
            for f in np.arange(0.12, 1, 7 / np.linalg.norm(b - a)):
                p = a + (b - a) * f
                g = parts.ground(p[0], p[2])
                m.box((p[0] - 0.6, g - 0.3, p[2] - 0.9), (p[0] + 0.6, p[1] - r * 0.7, p[2] + 0.9), side="dark", top="steel", bevel=0.08)
            m.solid_tube(a, b, r * 1.1, n=6)
    radiators(m, -330, 34, 0.3, 4)
    for k, (x, z) in enumerate(((-352, 6), (-358, 9), (-355, 0))):
        g = parts.ground(x, z)
        m.tube((x, g - 0.4, z), (x, g + 7.4, z), 2.2, n=14, row="hull", tile=7.8, repeat=1)
        m.tube((x, g + 7.4, z), (x, g + 8.6, z), 2.2, 1.0, n=14, row="paint", caps=(None, "steel"))
        m.solid_tube((x, g - 0.4, z), (x, g + 8.4, z), 2.2)
    return m


def pad():
    x, z, _ = site.PAD
    return borrowed(parts.pad, flat(0.4, PAD=(0.0, 0.0, site.PAD[2])), x, site.LEVEL - 0.6, z)


def rocks():
    """What has come off the wall, and lies where it stopped."""
    m = Mesh()
    rng = np.random.default_rng(21)
    spots = []
    while len(spots) < 560:
        x, z = rng.uniform(-430, 430), rng.uniform(-196, 158)
        big = len(spots) < 90
        inside = float(site.wall(np.array([x]), np.array([z]))[0][0])
        if inside < -26 or rng.random() > 0.14 + np.exp(-((inside - 4) / 30) ** 2) + 0.3 * np.exp(-((x - 16) / 70) ** 2 - ((z - 60) / 60) ** 2):
            continue
        size = rng.uniform(1.8, 6.4) if big else 0.35 + 0.3 * rng.pareto(2.1)
        if size > 6.6 or site.built(np.array([x]), np.array([z]))[0] < size + 2.5 or any(np.hypot(x - a, z - b) < (size + s) * 1.1 for a, b, s in spots[:90]):
            continue
        if any(np.hypot(x - gx, z - gz) < 18 for gx, _, gz, _ in GATES):
            continue
        spots.append((x, z, size))
    for spot in spots:
        parts.boulder(m, rng, *spot, "RED_ROCK")
    return m


def pieces():
    """Every piece by name, standing on this ground."""
    kept, parts.st = parts.st, site
    try:
        return {slug: fn() for slug, (fn, _) in PIECES.items()}
    finally:
        parts.st = kept


PIECES = {"air-plant": (air_plant, "Air Plant"), "town": (town, "Coprates Deep"), "greenhouses": (greenhouses, "Greenhouses"), "lift": (lift, "Canyon Railway"),
          "solar": (solar, "Solar Field"), "works": (works, "Water Works"), "pad": (pad, "Landing Pad"), "rocks": (rocks, "Boulders")}
