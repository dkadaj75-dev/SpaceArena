"""Valles Marineris: the floor of a Martian canyon at the foot of its north wall. The ground, and what is painted on it.

The canyon is up to two hundred kilometres wide, so nobody on its floor sees both walls close up. Here the north wall
stands over the map, and to the south there is only a low ridge: past it lie the plain and, seven kilometres high and
blue with distance, the far wall. That part is the real place: the arena's sky is drawn from the survey of Mars by
`tools/moon-kit/canyon.py`.

The town is at the western end. East of it the aliens have been digging, into the pale beds that nobody has explained.

Shares its tools with `station.py`. Units are the arena's, y up, +x east, +z north.
"""
import numpy as np

import station as st
from mesh import Mesh, unit
from rift import _hash, smooth_line
from station import fbm, noise, slab, smooth, window

HALF_X, HALF_Z = 450.0, 225.0
FAR = 1500.0
CEILING = 150.0
SUN = (0.6202, 0.4001, -0.6752)                    # as in tools/moon-kit/canyon.py

# Level ground.
PLANT = (-236.0, -22.0)                             # the town's air plant
DOMES = [(-300.0, 22.0, 15.0), (-332.0, -6.0, 11.0), (-296.0, 62.0, 11.5), (-268.0, 40.0, 8.5)]
PAD = (-172.0, -98.0, 21.0)
WORKS = (-168.0, 52.0)                              # water works: the refinery's shape, on ice instead of dust
SOLAR = (-322.0, -98.0)
GREENHOUSES = (-372.0, 44.0)
LIFT = (-226.0, 92.0)                               # foot of the railway up the wall
LEVEL = 4.0

# What the aliens have done, and where their anchors stand: (x, z, height of the ground there).
PIT = (322.0, -34.0)
PIT_R = 74.0
MESA = (128.0, 84.0)
ANCHORS = [(-44.0, -70.0), MESA, PIT]
RIFT = (150.0, 116.0, -6.0)

ROADS = [([(-440, -30), (-360, -40), (-286, -24), (-262, -20)], 10), ([(-262, -20), (-250, 4), (-262, 20), (-284, 26)], 9), ([(-214, -10), (-196, 14), (-184, 30)], 9),
         ([(-212, -34), (-196, -60), (-186, -80)], 9), ([(-286, -28), (-300, -54), (-316, -76)], 7), ([(-250, 6), (-236, 50), (-228, 84)], 8),
         ([(-312, 32), (-342, 42), (-360, 44)], 7), ([(-152, -92), (-104, -84), (-44, -100), (40, -84), (150, -66), (236, -52)], 8)]
ROADS = [(smooth_line(p), w) for p, w in ROADS]


def road(x, z):
    return st.road(x, z, ROADS)


def levelled(x, z):
    yield np.hypot(x - PLANT[0], z - PLANT[1]) - 34, LEVEL, 24
    for cx, cz, r in DOMES:
        yield np.hypot(x - cx, z - cz) - r - 5, LEVEL, 16
    yield np.hypot(x - PAD[0], z - PAD[1]) - PAD[2] - 4, LEVEL + 0.4, 22
    yield slab(x, z, WORKS[0], WORKS[1], 26, 24), LEVEL, 22
    yield slab(x, z, SOLAR[0], SOLAR[1], 34, 26), LEVEL, 20
    yield slab(x, z, GREENHOUSES[0], GREENHOUSES[1], 24, 22), LEVEL, 18
    yield slab(x, z, LIFT[0], LIFT[1], 12, 9), LEVEL + 1.0, 14
    yield np.hypot(x - ANCHORS[0][0], z - ANCHORS[0][1]) - 14, 5.0, 20


def built(x, z):
    """Distance to the nearest thing that needs level ground."""
    d = road(x, z)[0]
    for e, _, _ in levelled(x, z):
        d = np.minimum(d, e)
    d = np.minimum(d, np.hypot(x - PIT[0], z - PIT[1]) - PIT_R)
    return np.minimum(d, np.hypot(x - MESA[0], z - MESA[1]) - 16)


def foot(x):
    """Where the north wall begins, for each x. It comes down in spurs, with gullies between."""
    zero = np.zeros_like(x)
    spur = 1 - np.sqrt(noise(x, zero, 78, 3) ** 2 + 0.004) * 2.4
    line = 124 + 17 * noise(x, zero, 210, 2) - 17 * spur - 5 * (1 - np.abs(noise(x, zero, 31, 4)) * 2.2)
    # It stands back behind the town and the mesa, and draws away toward the ends of the canyon.
    line = line + 22 * np.exp(-((x + 262) / 110) ** 2) + 20 * np.exp(-((x - 128) / 60) ** 2)
    return line + 120 * smooth(480, 1400, np.abs(x)) + 90 * noise(x, zero, 620, 5) * smooth(450, 900, np.abs(x))


# How high the wall is, so far in: fallen rock first, then cliff, a shelf, cliff again, and the plateau.
_IN = np.array([-1e4, 0, 30, 52, 60, 84, 92, 108, 118, 146, 160, 190, 240, 330, 1e4])
_UP = np.array([0, 0, 12, 29, 40, 82, 87, 93, 112, 164, 176, 206, 226, 236, 238.0])


def wall(x, z):
    """(distance inside the north wall's foot, height it adds)."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    d = z - foot(x + 20 * noise(x, z, 88, 8) + 6 * noise(x, z, 27, 9))
    warp = d + 7 * noise(x, z, 38, 6) * smooth(10, 60, d) + 3 * noise(x, z, 14, 7) * smooth(10, 50, d)
    return -d, np.interp(warp, _IN, _UP)


def steps(v, size, sharp=0.7):
    """A slope cut into terraces."""
    t = v / size
    k = np.floor(t)
    return (k + smooth(sharp, 1.0, t - k)) * size


_CRATERS = [(-66.0, 58.0, 15.0), (32.0, 6.0, 11.0), (214.0, 60.0, 13.0), (-120.0, -160.0, 14.0), (402.0, 72.0, 17.0), (96.0, -150.0, 12.0), (-404.0, -120.0, 13.0), (226.0, -148.0, 9.0),
            (4.0, 84.0, 7.0), (62.0, -28.0, 6.0), (-118.0, -10.0, 6.5), (180.0, 8.0, 7.5), (412.0, -146.0, 10.0), (-20.0, -16.0, 5.0)]


def height(x, z):
    if np.ndim(x) == 0:
        return height(np.array([x], float), np.array([z], float))[0]
    x, z = np.asarray(x, float), np.asarray(z, float)
    inside, up = wall(x, z)
    d = -inside
    cliff = smooth(20, 70, d) * (1 - 0.6 * smooth(170, 300, d))
    wx, wz = x + 14 * noise(x, z, 60, 20), z + 14 * noise(x, z, 60, 21)
    ridge = lambda size, seed: 0.5 - np.abs(noise(wx, wz * 0.45, size, seed)) * 1.7
    y = up + cliff * (13 * ridge(58, 14) + 6 * ridge(25, 15) + 2.2 * noise(wx, wz, 11, 16))
    # Beds of harder and softer rock, the length of the canyon.
    y = y + cliff * 2.2 * np.sin(y * 2 * np.pi / 15 + 1.5 * noise(x, z, 160, 17))
    # The floor: gentle swells, and a slide that came off the wall and ran out over it.
    y = y + 3.0 * fbm(x, z, 130, 10, 3) + 0.5 * fbm(x, z, 15, 18, 2)
    lobe = smooth(1.05, 0.72, np.hypot((x - 16) / 84, (z - 128) / 122) * (1 + 0.16 * noise(x, z, 50, 24))) * smooth(60, -10, d)
    y = y + lobe * (6 + 1.7 * np.sin(np.hypot((x - 16) * 0.8, z - 190) / 4.4 + 2 * noise(x, z, 40, 25)) + 2.4 * noise(x, z, 17, 26))
    # Dunes: a long slope to windward, a short one in the lee.
    sand = smooth(-0.15, 0.35, noise(x, z, 170, 30) + 0.9 * np.exp(-((x + 30) / 190) ** 2 - ((z + 140) / 46) ** 2) - 0.25) * smooth(20, -30, d)
    phase = (x * 0.86 - z * 0.5 + 15 * noise(x, z, 95, 31) + 4 * noise(x, z, 30, 32)) / 27
    t = phase - np.floor(phase)
    y = y + sand * (4.6 + 1.5 * noise(x, z, 60, 33)) * np.where(t < 0.74, smooth(0, 0.74, t), smooth(1, 0.74, t))
    for cx, cz, cr in _CRATERS:
        at = window(x, z, cx - 3 * cr, cx + 3 * cr, cz - 3 * cr, cz + 3 * cr)
        if x[at].size:
            q = np.hypot(x[at] - cx, z[at] - cz) / cr * (1 + 0.11 * noise(x[at], z[at], cr * 1.1, 19) + 0.05 * noise(x[at], z[at], cr * 0.4, 22))
            lip = 0.10 * cr
            y[at] += np.where(q < 1, 0.34 * cr * (q * q - 1) + lip, lip * np.exp(-((q - 1) * 2.1) ** 2))
    # The ridge that ends the map to the south, and beyond it the plain.
    s = -z
    crest = 30 + 13 * noise(x, np.zeros_like(x), 120, 34) + 6 * noise(x, np.zeros_like(x), 44, 35)
    rise = np.where(s < 214, smooth(150, 214, s), smooth(330, 214, s))
    y = y + rise * (crest + 7 * (0.5 - np.abs(noise(wx, wz, 34, 36)) * 1.7) + 2.4 * noise(wx, wz, 12, 37))
    y = y - 14 * smooth(230, 420, s) + smooth(300, 700, s) * 9 * fbm(x, z, 210, 38, 3)
    # Broken ground closes the canyon off to the east and the west.
    ends = smooth(372, 470, np.abs(x)) * smooth(30, -40, d)
    y = y + ends * (15 + 15 * fbm(x, z, 90, 39, 3)) * (1 - 0.6 * smooth(560, 900, np.abs(x)))
    # The mesa: pale beds, cut into steps by the wind.
    q = np.hypot((x - MESA[0]) / 1.35, z - MESA[1]) * (1 + 0.10 * noise(x, z, 44, 40) + 0.05 * noise(x, z, 15, 41))
    top = 33 * smooth(58, 19, q)
    y = np.maximum(y, y * smooth(20, 60, q) + steps(top, 5.5) * 0.75 + top * 0.25)
    y = y * smooth(-2, 9, road(x, z)[0]) + _grade(x, z) * (1 - smooth(-2, 9, road(x, z)[0]))
    for e, level, fade in levelled(x, z):
        w = 1 - smooth(0, fade, e)
        y = y * (1 - w) + level * w
    # The dig: a pit in terraces, too regular to be anything's burrow, and what came out of it heaped round the lip.
    q = np.hypot(x - PIT[0], z - PIT[1])
    dig = np.clip((PIT_R - q) / (PIT_R - 20), 0, 1) 
    y = y * smooth(PIT_R - 24, PIT_R + 4, q) - 27 * np.clip(steps(np.maximum(dig, 0), 0.2, 0.62), 0, 1) * (q < PIT_R)
    y = y + 6.5 * np.exp(-((q - PIT_R - 6) / 8) ** 2) * (0.75 + 0.5 * noise(x, z, 16, 42))
    y = y + 4.2 * np.exp(-((np.hypot(x - PAD[0], z - PAD[1]) - PAD[2] - 7.5) / 2.6) ** 2) * smooth(-0.2, 0.1, np.cos(np.arctan2(z - PAD[1], x - PAD[0]) + 0.6))
    for cx, cz, cr in DOMES:
        q = np.hypot(x - cx, z - cz)
        y = y + 3.3 * np.exp(-((q - cr - 0.8) / 2.6) ** 2) * smooth(1.5, 5, np.abs(st._door(x - PLANT[0], z - PLANT[1], cx - PLANT[0], cz - PLANT[1])))
    return y


def _grade(x, z):
    """Height of a road: the swell of the land under it, without the lumps."""
    return 3.6 + 1.2 * noise(x, z, 190, 43)


def normal(x, z, e=0.6):
    return unit(np.stack([height(x - e, z) - height(x + e, z), np.full(np.shape(x), 2 * e), height(x, z - e) - height(x, z + e)], -1))


# ---- the ground, as triangles -------------------------------------------------------
def spread(*stops):
    """Grid lines from (from, to, about how far apart) runs."""
    out = [np.array([stops[0][0]])]
    for a, b, step in stops:
        out.append(np.linspace(a, b, max(1, int(round((b - a) / step))) + 1)[1:])
    return np.concatenate(out)


XS = spread((-HALF_X, 0, 4.6), (0, HALF_X, 4.6))
ZS = spread((-HALF_Z, -120, 4.4), (-120, 96, 4.6), (96, HALF_Z, 2.9))


def grid(g, h):
    X, Z = np.meshgrid(g, h, indexing="xy")
    k = len(g)
    i = (np.arange(k - 1)[None] + np.arange(len(h) - 1)[:, None] * k).ravel()
    return X, height(X, Z), Z, i, k


def ground():
    """The map as a mesh, west and east."""
    m = Mesh()
    X, Y, Z, i, k = grid(XS, ZS)
    nrm = normal(X, Z).reshape(-1, 3)
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    run = lambda a, b, axis: np.concatenate([np.zeros_like(np.take(a, [0], axis)), np.cumsum(np.hypot(np.diff(a, axis=axis), np.diff(b, axis=axis)), axis)], axis)
    fine = np.stack([run(X, Y, 1), -run(Z, Y, 0)], -1).reshape(-1, 2) / st.TILE
    west = pos[i, 0] < -1e-6
    for mat, x0, pick in (("MARS_WEST", -HALF_X, west), ("MARS_EAST", 0, ~west)):
        q = i[pick]
        flat = np.abs(pos[q, 1] - pos[q + k + 1, 1]) < np.abs(pos[q + 1, 1] - pos[q + k, 1])
        a, b, c, d = q, q + 1, q + k, q + k + 1
        t1 = np.where(flat[:, None], np.stack([a, c, d], 1), np.stack([a, c, b], 1))
        t2 = np.where(flat[:, None], np.stack([a, d, b], 1), np.stack([b, c, d], 1))
        used, inv = np.unique(np.concatenate([t1, t2]), return_inverse=True)
        own = np.stack([(pos[used, 0] - x0) / HALF_X, 1 - (pos[used, 2] + HALF_Z) / (2 * HALF_Z)], 1)
        m.add(mat, pos[used], nrm[used], np.concatenate([own, fine[used]], 1), inv.reshape(-1, 3))
    # What stops a ship is coarser than what is drawn, except where the ground is steep across.
    X, Y, Z, i, k = grid(spread((-HALF_X, 0, 6.6), (0, HALF_X, 6.6)), spread((-HALF_Z, 96, 6.4), (96, HALF_Z, 4.0)))
    # A crest that falls between two of its points would be shaved off, so it stands a little higher there.
    crest = np.maximum.reduce([Y - (height(X - 3.3, Z) + height(X + 3.3, Z)) / 2, Y - (height(X, Z - 3.2) + height(X, Z + 3.2)) / 2, 0 * Y])
    Y = Y + np.minimum(0.8 * crest, 1.2)
    m.add_solid(np.stack([X, Y, Z], -1).reshape(-1, 3), np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)]))
    return m


def hills():
    """The rest of the canyon: drawn, never touched."""
    m = Mesh()
    grow = lambda start: start + np.cumsum(9 * 1.16 ** np.arange(26))
    g = grow(HALF_X)
    g = g[g < FAR]
    h = grow(HALF_Z)
    north, south = h[h < 620], h[h < FAR]
    X, Y, Z, i, k = grid(np.concatenate([-g[::-1], XS[::3], g]), np.concatenate([-south[::-1], ZS[::3], north]))
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    mid = (pos[i] + pos[i + k + 1]) / 2
    i = i[(np.abs(mid[:, 0]) > HALF_X) | (np.abs(mid[:, 2]) > HALF_Z)]
    tri = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
    used, inv = np.unique(tri, return_inverse=True)
    p = pos[used]
    p[:, 1] -= 0.3 * ((np.abs(p[:, 0]) < HALF_X + 1) & (np.abs(p[:, 2]) < HALF_Z + 1))      # tuck under the seam
    n = normal(p[:, 0], p[:, 2], 3.0)
    steep = n[inv.reshape(-1, 3), 1].mean(1) < 0.8
    uv = np.stack([p[:, 0] + p[:, 2] * 0.3, p[:, 2] + p[:, 1]], 1)
    for mat, pick, size in (("RED_ROCK", steep, 26), ("RED_GROUND", ~steep, 34)):
        used, inv_ = np.unique(inv.reshape(-1, 3)[pick], return_inverse=True)
        m.add(mat, p[used], n[used], uv[used] / size, inv_.reshape(-1, 3))
    return m


def chunks(m):
    return st.chunks(m, np.linspace(-HALF_X, HALF_X, 9), (-HALF_Z, 10.0, HALF_Z))


# ---- the ground, as a picture ---------------------------------------------------------
RUST = np.array([0.400, 0.178, 0.088])
PALE = np.array([0.560, 0.352, 0.225])
BASALT = np.array([0.150, 0.092, 0.066])


def dust(x0, side=st.SIDE):
    """As `station.dust`, for the square whose west edge is `x0`."""
    import os
    from concurrent.futures import ThreadPoolExecutor
    pixel = HALF_X / side
    tiles = [st._tile(name, pixel) for name in ("ground_albedo", "rock_albedo")]
    rng = np.random.default_rng(int(x0) + 991)
    px, pz = rng.uniform(x0, x0 + HALF_X, 2200), rng.uniform(-HALF_Z, 100, 2200)
    r = np.minimum(0.45 + 0.3 * rng.pareto(2.0, 2200), 2.4)
    pocks = np.stack([px, pz, r], 1)[built(px, pz) > r]
    with ThreadPoolExecutor(max(1, os.cpu_count() or 4)) as pool:
        bands = list(pool.map(lambda rows: _band(rows, x0, side, *tiles, pocks), np.array_split(np.arange(side), 48)))
    return tuple(np.concatenate(part) for part in zip(*bands))


def _band(rows, x0, side, soil, stone, pocks):
    pixel = HALF_X / side
    X, Z = np.meshgrid(x0 + (np.arange(side) + 0.5) * pixel, (np.arange(rows[0] - 1, rows[-1] + 2) + 0.5) * pixel - HALF_Z, indexing="xy")
    Y = height(X, Z)
    gz, gx = np.gradient(Y, pixel)
    n = unit(np.stack([-gx, np.ones_like(Y), -gz], -1))[1:-1]
    near = (pocks[:, 1] > Z[0, 0] - 8) & (pocks[:, 1] < Z[-1, 0] + 8)
    relief = st._relief(X, Z, pocks[near], pixel, SUN)[1:-1]
    X, Y, Z = X[1:-1], Y[1:-1], Z[1:-1]
    steep = smooth(0.86, 0.62, n[..., 1])
    inside, _ = wall(X, Z)
    high = smooth(8, 45, -inside)
    base = st._grain(soil, X, Z, 80) * (1 - steep[..., None]) + st._grain(stone, X, Z, 81) * steep[..., None]
    base = 1 + (base - 1) * (0.75 + 0.35 * steep[..., None])
    colour = RUST * (1 + 0.18 * fbm(X, Z, 140, 50, 3) + 0.12 * fbm(X, Z, 12, 54, 3))[..., None]
    # Beds in the cliffs: dark lava flows and paler ash between them, the same height all along the canyon.
    level = Y + 2.4 * noise(X, Z, 90, 56) + 0.7 * noise(X, Z, 9, 57)
    bed = 0.55 * np.sin(level * 0.42 + 1.7 * np.sin(level * 0.11)) + 0.45 * np.sin(level * 1.31 + 2.0 * np.sin(level * 0.23))
    beds = np.where(bed[..., None] > 0, RUST * 0.80 + (PALE * 0.72 - RUST * 0.80) * (bed[..., None] * 0.8), RUST * 0.80 + (BASALT * 1.3 - RUST * 0.80) * (-bed[..., None] * 0.95))
    colour = colour + (beds - colour) * (steep * high * 0.9)[..., None]
    # The pale beds: the mesa and the pit are both cut from them.
    q = np.hypot((X - MESA[0]) / 1.35, Z - MESA[1])
    r = np.hypot(X - PIT[0], Z - PIT[1])
    pale = np.maximum(smooth(64, 46, q + 8 * noise(X, Z, 24, 58)), np.maximum(smooth(PIT_R + 5, PIT_R - 7, r), 0.8 * np.exp(-((r - PIT_R - 6) / 11) ** 2)))
    band = np.sin(Y * 3.1 + 0.8 * noise(X, Z, 30, 59)) * 0.5 + 0.5 * np.sin(Y * 1.27 + 1)
    colour = colour + (PALE * (1 + 0.17 * band)[..., None] - colour) * (pale * 0.86)[..., None]
    # Dark sand in the dunes, and blown up against things.
    sand = smooth(-0.15, 0.35, noise(X, Z, 170, 30) + 0.9 * np.exp(-((X + 30) / 190) ** 2 - ((Z + 140) / 46) ** 2) - 0.25) * smooth(20, -30, -inside)
    phase = (X * 0.86 - Z * 0.5 + 15 * noise(X, Z, 95, 31) + 4 * noise(X, Z, 30, 32)) / 27
    t = phase - np.floor(phase)
    ripple = 0.5 + 0.5 * np.sin((X * 0.86 - Z * 0.5 + 3 * noise(X, Z, 11, 64)) * 2 * np.pi / 1.55)
    dark = sand * (0.35 + 0.45 * smooth(0.55, 0.95, t)) * (1 - pale)
    colour = colour * (1 - dark[..., None]) + BASALT * 1.35 * dark[..., None]
    colour = colour * (1 + (ripple - 0.5) * 0.16 * sand)[..., None]
    for cx, cz, cr in _CRATERS:
        at = window(X, Z, cx - 3 * cr, cx + 3 * cr, cz - 3 * cr, cz + 3 * cr)
        if X[at].size:
            d = np.hypot(X[at] - cx, Z[at] - cz) / cr
            colour[at] *= (1 + 0.22 * np.exp(-np.abs(d - 1) * 3.0))[..., None]
    edge, across = road(X, Z)
    colour = colour * (1 + (relief - 1) * smooth(-3, 2, edge + 1.5) * (1 - steep * high))[..., None]
    worn = (1 - smooth(-2.6, 2.2, edge + 1.5 * noise(X, Z, 7, 60)))
    rut = np.exp(-((np.abs(across) - 1.7) / 0.5) ** 2) + np.exp(-((np.abs(across - 3.9)) / 0.45) ** 2)
    colour = colour * ((1 - 0.24 * worn) * (1 - 0.26 * np.clip(rut, 0, 1) * worn))[..., None]
    # Paving in the town: Martian concrete, in slabs, never quite clear of dust.
    apron = np.minimum(np.hypot(X - PLANT[0], Z - PLANT[1]) - 31, slab(X, Z, LIFT[0], LIFT[1], 11, 8) - 0.5)
    apron = np.minimum(apron, slab(X, Z, WORKS[0], WORKS[1], 24, 22) - 0.5)
    slabbed = (1 - smooth(-0.3, 0.3, apron)) * (0.62 + 0.3 * smooth(-0.4, 0.3, noise(X, Z, 19, 63)))
    seam = np.minimum(np.abs((X + 4) % 8 - 4), np.abs((Z + 4) % 8 - 4))
    cell = _hash(np.floor((X + 4) / 8), np.floor((Z + 4) / 8), np.zeros_like(X), 5)
    slabs = np.array([0.27, 0.215, 0.180]) * (0.86 + 0.28 * cell)[..., None] * (1 - 0.5 * np.exp(-(seam / 0.17) ** 2))[..., None]
    colour = colour * (1 - slabbed[..., None]) + slabs * slabbed[..., None]
    d = np.hypot(X - PAD[0], Z - PAD[1])
    spoke = 0.5 + 0.5 * noise(np.arctan2(Z - PAD[1], X - PAD[0]) * 9, d * 0.02, 1, 70)
    colour = colour * (1 - 0.45 * spoke * smooth(PAD[2] + 26, PAD[2] - 2, d))[..., None]
    # Scorched and glassy round each anchor.
    for ax, az in ANCHORS:
        d = np.hypot(X - ax, Z - az)
        spoke = 0.5 + 0.5 * noise(np.arctan2(Z - az, X - ax) * 6, d * 0.03, 1, 71)
        burnt = smooth(26, 6, d + 9 * spoke) * 0.75
        colour = colour * (1 - burnt[..., None]) + np.array([0.045, 0.034, 0.032]) * burnt[..., None]
    return np.clip(colour * (1 + (base - 1) * (1 - 0.55 * slabbed[..., None])), 0.015, 0.85), n


PICTURES = (("MARS_WEST", "west", -HALF_X), ("MARS_EAST", "east", 0.0))
