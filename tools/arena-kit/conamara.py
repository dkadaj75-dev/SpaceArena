"""Conamara Chaos, on Europa: ice that broke into plates, drifted, and froze again. The ground, and what is painted on it.

The place is real, and so is its pattern: flat rafts of old ridged ice, turned out of line, in a frozen slush that is
stained brown with salts from below. A crack runs through it from the Gate, the shaft head of the city under the ice, to
the pit that the aliens are melting. It is deep enough to fly in, and light comes through its walls.

Shares its tools with `station.py`. Units are the arena's, y up, +x east, +z north. Jupiter stands in the west.
"""
import numpy as np

import station as st
from mesh import Mesh, unit
from rift import _hash, _seg, smooth_line
from station import fbm, noise, smooth, window
from valles import spread, steps

HALF_X, HALF_Z = 450.0, 225.0
FAR = 1500.0
FLOOR, CEILING = -80.0, 170.0
SUN = (0.9020, 0.3584, -0.2406)                     # as in tools/moon-kit/europa_sky.py
JUPITER = (-0.9945, 0.1045, 0.0)                    # it never moves; two degrees higher here than from the real place, to clear the ice

# Level ground, at the western end.
LEVEL = 5.0
GATE = (-338.0, 4.0)                                # the shaft down to the city
SHAFT = 13.0
HOMES = [(-384.0, -44.0, 13.0), (-374.0, 58.0, 12.0), (-306.0, 66.0, 10.0)]
PAD = (-268.0, -36.0, 21.0)
DISH = (-392.0, 122.0)
STORE = (-318.0, -88.0)

# The crack: down its middle, from the Gate to the pit.
CRACK = smooth_line([(-216, -4), (-168, 22), (-118, 50), (-62, 44), (-18, 4), (12, -50), (62, -84), (118, -76), (160, -42), (204, -12), (250, 6)])
ALONG = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(CRACK, axis=0), axis=1))])
DEEP = -44.0
HALL = (12.0, -50.0, 58.0)                          # where it opens out
PIT = (262.0, 8.0)
PIT_R = 104.0
POOL_R = 33.0
BOTTOM = -57.0

# What the aliens have hung over it.
RING = (262.0, 42.0, 8.0)
RIFT = (262.0, 138.0, 8.0)

ROADS = [([(-318, -6), (-300, -14), (-288, -24)], 9), ([(-346, -20), (-362, -34), (-370, -38)], 7), ([(-344, 26), (-352, 42), (-362, 50)], 7), ([(-322, 24), (-314, 40), (-310, 52)], 7),
         ([(-330, -18), (-326, -44), (-320, -66)], 8), ([(-250, -26), (-232, -16), (-206, 0)], 8)]
ROADS = [(smooth_line(p), w) for p, w in ROADS]
# Double ridges, the marks Europa is covered in: (points, height, half the gap between the two crests).
RIDGES = [([(-520, 176), (-330, 158), (-120, 128), (60, 78), (210, 118), (520, 206)], 13.0, 11.0), ([(-160, -260), (-96, -120), (-36, -96), (120, -150), (300, -166), (520, -128)], 11.0, 9.0),
          ([(110, 260), (76, 120), (52, 20), (30, 0)], 6.5, 6.0)]
RIDGES = [(smooth_line(p, step=12.0), h, w) for p, h, w in RIDGES]


def road(x, z):
    return st.road(x, z, ROADS)


def levelled(x, z):
    yield np.hypot(x - GATE[0], z - GATE[1]) - 36, LEVEL, 24
    for cx, cz, r in HOMES:
        yield np.hypot(x - cx, z - cz) - r - 5, LEVEL, 16
    yield np.hypot(x - PAD[0], z - PAD[1]) - PAD[2] - 5, LEVEL + 0.4, 22
    yield np.hypot(x - DISH[0], z - DISH[1]) - 13, LEVEL + 9, 26
    yield st.slab(x, z, STORE[0], STORE[1], 26, 17), LEVEL, 18


def along(x, z, reach=80.0):
    """(distance from the middle of the crack, how far down it from its mouth). Past `reach`, only that it is far."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    off, at = np.full(x.shape, 1e3), np.zeros(x.shape)
    for k in range(0, len(CRACK) - 1, 2):
        a, b = CRACK[k], CRACK[min(k + 2, len(CRACK) - 1)]
        lo, hi = np.minimum(a, b) - reach, np.maximum(a, b) + reach
        w = window(x, z, lo[0], hi[0], lo[1], hi[1])
        if not x[w].size:
            continue
        run = np.linalg.norm(b - a)
        t = ((x[w] - a[0]) * (b - a)[0] + (z[w] - a[1]) * (b - a)[1]) / run ** 2
        t = np.clip(t, 0, 1)
        d = np.hypot(x[w] - a[0] - (b - a)[0] * t, z[w] - a[1] - (b - a)[1] * t)
        near = d < off[w]
        off[w] = np.where(near, d, off[w])
        at[w] = np.where(near, ALONG[k] + t * run, at[w])
    return off, at


def built(x, z):
    """Distance to the nearest thing that needs level ground."""
    d = road(x, z)[0]
    for e, _, _ in levelled(x, z):
        d = np.minimum(d, e)
    return d


def rafts(x, z, size=66.0, seed=3):
    """The plates: (distance inside the edge of the nearest, its own random numbers (4), where a point is on it (2))."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    wx, wz = x + 9 * noise(x, z, 41, seed + 60) + 3 * noise(x, z, 13, seed + 61), z + 9 * noise(x, z, 41, seed + 62) + 3 * noise(x, z, 13, seed + 63)
    i, j = np.floor(wx / size), np.floor(wz / size)
    first, second = np.full(x.shape, 1e9), np.full(x.shape, 1e9)
    ci, cj, px, pz = i * 0, j * 0, x * 0, z * 0
    for a in (-1, 0, 1):
        for b in (-1, 0, 1):
            h = i * 0 + seed
            sx = (i + a + 0.5 + 0.78 * (_hash(i + a, j + b, h, 1) - 0.5)) * size
            sz = (j + b + 0.5 + 0.78 * (_hash(i + a, j + b, h, 2) - 0.5)) * size
            d = np.hypot(wx - sx, wz - sz)
            near = d < first
            second = np.where(near, first, np.minimum(second, d))
            first = np.where(near, d, first)
            ci, cj = np.where(near, i + a, ci), np.where(near, j + b, cj)
            px, pz = np.where(near, wx - sx, px), np.where(near, wz - sz, pz)
    own = [_hash(ci, cj, i * 0 + seed, k) for k in (11, 12, 13, 14)]
    return (second - first) / 2, own, (px, pz)


def _raft(x, z):
    """(how much of a point is plate and not slush, height on the plate, the old ridges on it from -1 to 1)."""
    inside, (kind, tall, turn, lean), (px, pz) = rafts(x, z)
    plate = smooth(2.2, 6.5, inside + 1.6 * noise(x, z, 9, 71)) * (kind > 0.22)
    a = turn * np.pi * 2
    c, s = np.cos(a), np.sin(a)
    u, v = px * c + pz * s, pz * c - px * s
    old = np.sin(u / 2.3 + 1.6 * np.sin(v / 31) + 1.2 * np.sin(u / 11 + turn * 9))
    # Here and there one ridge that was bigger than the rest.
    big = np.exp(-((np.abs(u - 9 * (lean - 0.5)) - 3.4) / 1.5) ** 2) * (lean > 0.45)
    top = 2.5 + 8.5 * tall ** 1.6 + 0.055 * (u * (lean - 0.5) + v * (tall - 0.5)) + 0.34 * old + 1.9 * big
    return plate, top, old, big


def ridge(x, z):
    """(height the double ridges add, how brown their troughs are)."""
    up, stain = np.zeros_like(x), np.zeros_like(x)
    for line, tall, gap in RIDGES:
        off = np.full(x.shape, 1e3)
        for a, b in zip(line, line[1:]):
            lo, hi = np.minimum(a, b) - 60, np.maximum(a, b) + 60
            w = window(x, z, lo[0], hi[0], lo[1], hi[1])
            if x[w].size:
                off[w] = np.minimum(off[w], np.abs(_seg(x[w], z[w], a, b)))
        off = off + 2.6 * noise(x, z, 26, 74)
        rise = tall * (0.82 + 0.3 * noise(x, z, 44, 75))
        crest = np.exp(-(np.maximum(off - gap, 0) / (gap * 0.72)) ** 1.5) * smooth(0, gap, off) ** 1.2
        up = np.maximum(up, rise * (crest + 0.22 * np.exp(-(off / (gap * 0.45)) ** 2)))
        stain = np.maximum(stain, np.exp(-(off / (gap * 0.62)) ** 2) + 0.35 * np.exp(-((off - gap * 2.1) / (gap * 0.7)) ** 2))
    return up, stain


# From the floor of the crack (0) to the ice above (1), across its wall.
_ACROSS = np.array([-1e3, 0, 0.10, 0.24, 0.36, 0.44, 0.66, 0.76, 0.86, 1.0, 1e3])
_RISE = np.array([0, 0, 0.06, 0.38, 0.46, 0.52, 0.86, 0.90, 0.985, 1.0, 1.0])


def crack(x, z):
    """(share of the way from its floor to the ice above, height of the floor, distance down it)."""
    off, s = along(x, z)
    near = off < 80
    zero = np.zeros_like(s)
    wide = 34 + 5 * noise(s, zero, 74, 81) + 5 * smooth(60, 0, s)
    foot = 16.5 + 3 * noise(s, zero, 51, 82)
    # Buttresses and clefts in the walls.
    d = off + np.where(near, 3.4 * noise(x, z, 19, 83) + 1.9 * np.abs(noise(x, z, 8.5, 84)), 0)
    t = (d - foot) / (wide - foot)
    q = np.hypot(x - HALL[0], (z - HALL[1]) * 1.12) + 4 * noise(x, z, 24, 85)
    t = np.minimum(t, (q - HALL[2] + 17) / 17)
    floor = DEEP * smooth(-6, 104, s) + (1 - smooth(-6, 104, s)) * 1.5
    floor = floor + 2.2 * noise(x, z, 34, 86) + 0.5 * noise(x, z, 9, 87)
    return np.interp(t, _ACROSS, _RISE), floor, s


def height(x, z):
    if np.ndim(x) == 0:
        return height(np.array([x], float), np.array([z], float))[0]
    x, z = np.asarray(x, float), np.asarray(z, float)
    plate, top, _, _ = _raft(x, z)
    slush = -1.6 + 2.1 * fbm(x, z, 17, 10, 3) + 1.5 * fbm(x, z, 70, 14, 2)
    y = slush * (1 - plate) + top * plate + 1.8 * fbm(x, z, 180, 18, 2)
    up, _ = ridge(x, z)
    y = np.maximum(y, 0.5 * y + up)
    # What closes the map off to the north and south: plates that were pushed up over one another.
    side, end = np.abs(z), np.abs(x)
    heap = smooth(172, 212, side + 9 * noise(x, z, 60, 20)) * (1 - 0.75 * smooth(290, 620, side))
    heap = np.maximum(heap, 0.8 * smooth(408, 452, end + 9 * noise(x, z, 60, 21)) * (1 - 0.9 * smooth(500, 760, end)) * np.where(x < 0, 0.35, 1.0))
    y = y + heap * (17 + 9 * noise(x, z, 74, 22) + 4 * (0.5 - np.abs(noise(x, z, 22, 23)) * 1.7))
    out = smooth(560, 1200, np.hypot(x, z))
    y = y + out * (10 + 16 * fbm(x, z, 330, 24, 3)) * np.where(x < 0, 0.4, 1.0)
    d = road(x, z)[0]
    y = y * smooth(-2, 10, d) + LEVEL * (1 - smooth(-2, 10, d))
    for e, level, fade in levelled(x, z):
        w = 1 - smooth(0, fade, e)
        y = y * (1 - w) + level * w
    open_, floor, _ = crack(x, z)
    floor = np.minimum(floor, y)
    y = floor + (y - floor) * open_
    # The pit: melted from above, so its steps are round and glassy, and the water stands at the bottom.
    q = np.hypot(x - PIT[0], z - PIT[1]) * (1 + 0.035 * noise(x, z, 46, 30))
    t = np.clip((q - POOL_R - 3) / (PIT_R - POOL_R - 3), 0, 1)
    t = 0.45 * t ** 1.25 + 0.55 * steps(t ** 1.25, 0.2, 0.55)
    y = np.where(q < PIT_R, BOTTOM + (y - BOTTOM) * np.clip(t, 0, 1), y)
    y = y + 4.5 * np.exp(-((q - PIT_R - 5) / 7) ** 2) * (0.7 + 0.6 * noise(x, z, 14, 31)) * open_
    # The shaft goes on down under its doors.
    y = y - 14 * smooth(SHAFT + 5.5, SHAFT + 1.5, np.hypot(x - GATE[0], z - GATE[1]))
    return y


def normal(x, z, e=0.6):
    return unit(np.stack([height(x - e, z) - height(x + e, z), np.full(np.shape(x), 2 * e), height(x, z - e) - height(x, z + e)], -1))


# ---- the ground, as triangles -------------------------------------------------------
XS = spread((-HALF_X, 0, 3.75), (0, HALF_X, 3.75))
ZS = spread((-HALF_Z, -160, 5.4), (-160, 96, 3.6), (96, HALF_Z, 5.0))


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
    for mat, x0, pick in (("ICE_WEST", -HALF_X, west), ("ICE_EAST", 0, ~west)):
        q = i[pick]
        flat = np.abs(pos[q, 1] - pos[q + k + 1, 1]) < np.abs(pos[q + 1, 1] - pos[q + k, 1])
        a, b, c, d = q, q + 1, q + k, q + k + 1
        t1 = np.where(flat[:, None], np.stack([a, c, d], 1), np.stack([a, c, b], 1))
        t2 = np.where(flat[:, None], np.stack([a, d, b], 1), np.stack([b, c, d], 1))
        used, inv = np.unique(np.concatenate([t1, t2]), return_inverse=True)
        own = np.stack([(pos[used, 0] - x0) / HALF_X, 1 - (pos[used, 2] + HALF_Z) / (2 * HALF_Z)], 1)
        m.add(mat, pos[used], nrm[used], np.concatenate([own, fine[used]], 1), inv.reshape(-1, 3))
    # What stops a ship is coarser, but not in the crack, where a wall must be where it is seen.
    X, Y, Z, i, k = grid(spread((-HALF_X, -230, 7.0), (-230, 0, 4.2), (0, HALF_X, 4.2)), spread((-HALF_Z, -160, 7), (-160, 96, 4.2), (96, HALF_Z, 5.6)))
    # A crest that falls between two of its points would be shaved off, so it stands a little higher there.
    crest = np.maximum.reduce([Y - (height(X - 2.5, Z) + height(X + 2.5, Z)) / 2, Y - (height(X, Z - 2.8) + height(X, Z + 2.8)) / 2, 0 * Y])
    Y = Y + np.minimum(0.8 * crest, 1.4)
    m.add_solid(np.stack([X, Y, Z], -1).reshape(-1, 3), np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)]))
    return m


def hills():
    """The rest of Conamara: drawn, never touched."""
    m = Mesh()
    grow = lambda start: start + np.cumsum(9 * 1.15 ** np.arange(28))
    g, h = grow(HALF_X), grow(HALF_Z)
    g, h = g[g < FAR], h[h < FAR]
    X, Y, Z, i, k = grid(np.concatenate([-g[::-1], XS[::3], g]), np.concatenate([-h[::-1], ZS[::3], h]))
    # The world curves away: Europa is small.
    away = np.hypot(X, Z)
    Y = Y - np.maximum(away - 700, 0) ** 2 / 26000
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    mid = (pos[i] + pos[i + k + 1]) / 2
    i = i[(np.abs(mid[:, 0]) > HALF_X) | (np.abs(mid[:, 2]) > HALF_Z)]
    tri = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
    used, inv = np.unique(tri, return_inverse=True)
    p = pos[used]
    n = normal(p[:, 0], p[:, 2], 3.0)
    p[:, 1] -= 0.3 * ((np.abs(p[:, 0]) < HALF_X + 1) & (np.abs(p[:, 2]) < HALF_Z + 1))      # tuck under the seam
    m.add("ICE", p, n, np.stack([p[:, 0] + p[:, 1] * 0.3, p[:, 2] + p[:, 1]], 1) / 30, inv.reshape(-1, 3))
    return m


def chunks(m):
    return st.chunks(m, np.linspace(-HALF_X, HALF_X, 9), (-HALF_Z, -30.0, HALF_Z))


# ---- the ground, as a picture ---------------------------------------------------------
CLEAN = np.array([0.56, 0.62, 0.67])
FROST = np.array([0.70, 0.73, 0.75])
SALT = np.array([0.36, 0.240, 0.165])
DEPTH = np.array([0.20, 0.38, 0.50])
SHEET = np.array([0.055, 0.115, 0.165])


def _grid(rows, x0, side):
    pixel = HALF_X / side
    return np.meshgrid(x0 + (np.arange(side) + 0.5) * pixel, (np.arange(rows[0] - 1, rows[-1] + 2) + 0.5) * pixel - HALF_Z, indexing="xy"), pixel


def _pooled(fn, side):
    import os
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max(1, os.cpu_count() or 4)) as pool:
        return list(pool.map(fn, np.array_split(np.arange(side), 48)))


def dust(x0, side=st.SIDE):
    """As `station.dust`, for the square whose west edge is `x0`."""
    ice = st._tile("ice_albedo", HALF_X / side)
    return tuple(np.concatenate(part) for part in zip(*_pooled(lambda rows: _band(rows, x0, side, ice), side)))


def veins(x, z, size, seed, thin=0.05):
    """Fine cracks: where a smooth noise passes through nought."""
    return np.exp(-(noise(x + size * 0.3 * noise(x, z, size * 0.6, seed + 1), z, size, seed) / thin) ** 2)


def _band(rows, x0, side, ice):
    (X, Z), pixel = _grid(rows, x0, side)
    Y = height(X, Z)
    gz, gx = np.gradient(Y, pixel)
    n = unit(np.stack([-gx, np.ones_like(Y), -gz], -1))[1:-1]
    relief = st._relief(X, Z, np.zeros((0, 3)), pixel, SUN)[1:-1]
    X, Y, Z = X[1:-1], Y[1:-1], Z[1:-1]
    steep = smooth(0.90, 0.60, n[..., 1])
    plate, _, old, big = _raft(X, Z)
    _, stain = ridge(X, Z)
    open_, _, _ = crack(X, Z)
    base = 1 + (st._grain(ice, X, Z, 80) - 1) * 0.9
    broad = fbm(X, Z, 130, 50, 3)
    mix = lambda a, b, t: a + (b - a) * np.clip(t, 0, 1)[..., None]
    # Clean plates with their old ridges, and between them slush, brown with salt.
    top = mix(CLEAN * np.ones(X.shape + (1,)), FROST, 0.5 + 0.9 * broad)
    top = mix(top, SALT * 1.35, (0.30 * smooth(0.0, -0.95, old) + 0.75 * np.exp(-((big - 0.45) / 0.3) ** 2) * (big > 0.05)) * (0.75 + 0.5 * noise(X, Z, 33, 51)))
    low = mix(SALT * 1.15 * np.ones(X.shape + (1,)), CLEAN * 0.86, 0.34 + 0.75 * fbm(X, Z, 21, 52, 3) + 0.25 * smooth(0, 4, Y))
    colour = mix(low, top, plate)
    colour = mix(colour, SALT * 0.95, stain * (0.72 + 0.45 * noise(X, Z, 15, 53)) * smooth(-9, 0, Y))
    # Fresh faces are blue, in beds, and the frost lies on every ledge.
    beds = 0.5 + 0.5 * np.sin(Y * 0.9 + 1.7 * np.sin(Y * 0.23) + 1.2 * noise(X, Z, 40, 54))
    face = DEPTH * (0.75 + 0.65 * beds)[..., None]
    inner = np.where(open_ < 1, 1 - open_, 0)
    fresh = np.maximum(steep, 0.75 * smooth(0.02, 0.3, inner))
    colour = mix(colour, face, fresh * (0.62 + 0.3 * noise(X, Z, 12, 55)))
    # The floor of the crack is water that came up and froze over: a skin of frost, and dark ice where it is bare.
    bed = smooth(0.12, 0.0, open_)
    bare = smooth(-0.05, 0.4, noise(X, Z, 27, 56) + 0.4 * noise(X, Z, 9, 57))
    floor = mix(FROST * 0.86 * np.ones(X.shape + (1,)), SHEET * 2.4, bare * 0.85)
    floor = mix(floor, FROST * 1.05, (veins(X, Z, 17, 58, 0.035) + 0.6 * veins(X, Z, 7, 59, 0.03)) * bare)
    colour = mix(colour, floor, bed * (1 - steep))
    # The pit: glass, and drips of it, with the brown boiled out to the rim.
    q = np.hypot(X - PIT[0], Z - PIT[1]) * (1 + 0.035 * noise(X, Z, 46, 30))
    turn = np.arctan2(Z - PIT[1], X - PIT[0])
    drip = 0.5 + 0.5 * noise(turn * 13, q * 0.035, 1, 60)
    pit = smooth(PIT_R + 4, PIT_R - 6, q)
    glass = mix(DEPTH * (0.62 + 0.5 * drip)[..., None], SHEET * 1.5, smooth(PIT_R, POOL_R, q))
    colour = mix(colour, glass, pit)
    colour = mix(colour, SALT * 0.6, np.exp(-((q - PIT_R - 7) / 9) ** 2) * (0.5 + 0.6 * drip) * (1 - 0.8 * inner))
    colour = mix(colour, np.array([0.010, 0.026, 0.040]), smooth(POOL_R + 2, POOL_R - 1, q))
    # Roads, and the paving of the Gate.
    edge, across = road(X, Z)
    colour = colour * (1 + (relief - 1) * 0.55 * smooth(-3, 2, edge + 1.5) * (1 - 0.5 * steep) * smooth(POOL_R, POOL_R + 5, q))[..., None]
    worn = 1 - smooth(-2.6, 2.2, edge + 1.5 * noise(X, Z, 7, 61))
    rut = np.exp(-((np.abs(across) - 1.7) / 0.5) ** 2) + np.exp(-((np.abs(across - 3.9)) / 0.45) ** 2)
    colour = mix(colour, CLEAN * 0.62, worn * 0.6) * (1 - 0.3 * np.clip(rut, 0, 1) * worn)[..., None]
    apron = np.minimum(np.hypot(X - GATE[0], Z - GATE[1]) - 33, st.slab(X, Z, STORE[0], STORE[1], 24, 15) - 0.5)
    slabbed = (1 - smooth(-0.3, 0.3, apron)) * (0.72 + 0.28 * smooth(-0.4, 0.3, noise(X, Z, 19, 63)))
    seam = np.minimum(np.abs((X + 4) % 8 - 4), np.abs((Z + 4) % 8 - 4))
    cell = _hash(np.floor((X + 4) / 8), np.floor((Z + 4) / 8), np.zeros_like(X), 5)
    slabs = np.array([0.21, 0.22, 0.235]) * ((0.86 + 0.28 * cell) * (1 - 0.5 * np.exp(-(seam / 0.17) ** 2)))[..., None]
    colour = mix(colour, slabs, slabbed)
    d = np.hypot(X - PAD[0], Z - PAD[1])
    spoke = 0.5 + 0.5 * noise(np.arctan2(Z - PAD[1], X - PAD[0]) * 9, d * 0.02, 1, 70)
    colour = colour * (1 - 0.45 * spoke * smooth(PAD[2] + 26, PAD[2] - 2, d))[..., None]
    return np.clip(colour * (1 + (base - 1) * (1 - 0.55 * slabbed[..., None])), 0.008, 0.85), n


def shine(x0, side):
    """Light that comes through the ice itself, into the crack and out of the pit."""
    def band(rows):
        (X, Z), _ = _grid(rows, x0, side)
        X, Z = X[1:-1], Z[1:-1]
        open_, _, s = crack(X, Z)
        Y = height(X, Z)
        inside = np.where(open_ < 1, 1 - open_, 0) * smooth(4, -10, Y)
        # Strongest a little below the edge, where the wall is thin, and it dies with depth.
        depth = np.clip(-Y / 44, 0, 1.4)
        beds = 0.5 + 0.5 * np.sin(Y * 0.9 + 1.7 * np.sin(Y * 0.23) + 1.2 * noise(X, Z, 40, 54))
        clear = np.clip(0.55 + 0.9 * noise(X, Z, 38, 90) + 0.4 * noise(X, Z, 13, 91), 0.10, 1.5)
        glow = smooth(0, 0.18, inside) * (0.20 + 0.80 * np.exp(-((depth - 0.45) / 0.42) ** 2)) * clear * (0.62 + 0.55 * beds)
        glow = glow * (1 + 1.2 * (veins(X, Z, 15, 92, 0.04) + 0.7 * veins(X, Z, 6, 93, 0.04)))
        blue = np.array([0.030, 0.150, 0.260]) + np.array([0.02, 0.10, 0.07]) * np.clip(1 - depth, 0, 1)[..., None]
        out = blue * glow[..., None]
        q = np.hypot(X - PIT[0], Z - PIT[1])
        pool = smooth(POOL_R + 7, POOL_R - 6, q)
        swirl = 0.45 + 0.9 * np.clip(fbm(X, Z, 13, 94, 3) + 0.2, 0, 1) + 0.8 * veins(X, Z, 8, 95, 0.06)
        steam = np.exp(-np.maximum(q - POOL_R, 0) / 16) * smooth(PIT_R, PIT_R - 20, q)
        out = out + np.array([0.10, 0.42, 0.52]) * (pool * swirl * (0.35 + 0.65 * np.exp(-(q / 20) ** 2)) + 0.20 * steam)[..., None]
        return out
    return np.concatenate(_pooled(band, side))


PICTURES = (("ICE_WEST", "west", -HALF_X), ("ICE_EAST", "east", 0.0))
