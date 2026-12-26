"""Station 33: a helium-3 plant on the floor of a lunar crater. The ground, and what is painted on it.

Unlike Lunar Rift this is open country, so the ground carries its own picture: Cycles bakes the
sunlight over the whole site into an image, sharp shadows and all, and `paint` lays that over dust,
tracks and paving. The lamps are baked apart from the sun and stored as glow, because in the Solo
mission the sun goes out and the station's own lights do not.

Units are the arena's, y up, +z north. The launch bays are in the south wall.
"""
import os
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from mesh import MATERIALS, PROPS, Mesh, unit
from rift import _hash, _seg, smooth_line

HALF = 330.0            # the arena's box, and the outer picture
NEAR = 156.0            # the station itself, painted at twice the detail
FAR = 960.0             # hills nobody reaches
SIDE = 2048             # pixels across each picture
TILE = 15.0             # how much ground one copy of the fine textures covers

BAY_Z, DECK = -214.0, 5.2
BAYS = (-26, 0, 26)
PAD = (104.0, -96.0, 21.0)
FIELD = (-104.0, 112.0, 58.0, 44.0)               # mined ground: centre and half size
DRIVER = [(66, 58), (112, 122), (176, 206)]        # the launch rail, up the north-east wall
DISH = (-196.0, -52.0)
DOMES = [(-92.0, -14.0, 14.0), (-118.0, 14.0, 10.5), (-116.0, -44.0, 10.5)]

# ---- shaping --------------------------------------------------------------------


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


_RNG = np.random.default_rng(1969)
_SLOPE = np.stack([np.cos(_RNG.uniform(0, 2 * np.pi, 4096)), np.sin(_RNG.uniform(0, 2 * np.pi, 4096))], 1)
_SLOPE /= np.linalg.norm(_SLOPE, axis=1, keepdims=True)


def noise(x, z, size, seed):
    """Gradient noise, about -1..1."""
    x, z = np.asarray(x) / size + seed * 17.31, np.asarray(z) / size - seed * 9.73
    i, j = np.floor(x), np.floor(z)
    fx, fz = x - i, z - j
    i, j = i.astype(np.int64), j.astype(np.int64)
    u, w = (t * t * t * (t * (t * 6 - 15) + 10) for t in (fx, fz))

    def at(a, b):
        k = ((i + a) * 73856093 ^ (j + b) * 19349663 ^ seed * 83492791)
        g = _SLOPE[(k ^ k >> 13) & 4095]
        return g[..., 0] * (fx - a) + g[..., 1] * (fz - b)
    return 1.5 * ((at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - w) + (at(0, 1) * (1 - u) + at(1, 1) * u) * w)


def window(x, z, x0, x1, z0, z1):
    """What of (x, z) lies in a rectangle: slices when they are a level grid, which is far quicker."""
    if x.ndim == 2 and x.shape[0] > 1 and x[0, 0] == x[1, 0]:
        a, b = np.searchsorted(x[0], (x0, x1))
        c, d = np.searchsorted(z[:, 0], (z0, z1))
        return slice(c, d), slice(a, b)
    return (x > x0) & (x < x1) & (z > z0) & (z < z1)


def fbm(x, z, size, seed, octaves=3, gain=0.5):
    out, a = 0, 1.0
    for k in range(octaves):
        c, s = np.cos(k * 1.1), np.sin(k * 1.1)
        out = out + a * noise(x * c - z * s, x * s + z * c, size / 2.03 ** k, seed + k)
        a *= gain
    return out


def craters():
    """(x, z, radius) of the small ones, biggest first, clear of anything built."""
    rng = np.random.default_rng(33)
    out = [(38.0, -152.0, 17.0), (-168.0, 62.0, 21.0), (150.0, 78.0, 15.0), (-46.0, 168.0, 14.0), (24.0, 128.0, 19.0), (182.0, -24.0, 18.0)]
    while len(out) < 120:
        x, z = rng.uniform(-300, 300, 2)
        r = 2.4 * rng.pareto(1.5) + 2.2
        if r > 12 or built(np.array(x), np.array(z)) < r * 1.3 or any(np.hypot(x - a, z - b) < (r + c) * 0.9 for a, b, c in out):
            continue
        out.append((x, z, r))
    return sorted(out, key=lambda c: -c[2])


ROADS = [([(0, -196), (0, -120), (-8, -84), (-4, -46)], 13), ([(4, -108), (48, -112), (84, -98)], 9), ([(-42, -14), (-66, -20), (-78, -14)], 8),
         ([(42, 8), (62, 14), (74, 14)], 9), ([(-30, 34), (-54, 58), (-66, 76)], 8), ([(30, 34), (48, 48), (62, 56)], 8), ([(-108, -58), (-116, -84), (-104, -108)], 7)]
ROADS = [(smooth_line(p), w) for p, w in ROADS]


def road(x, z, roads=ROADS):
    """Distance past the nearest road's edge, and across it from its middle."""
    x, z = np.atleast_1d(x), np.atleast_1d(z)
    edge, across = np.full(x.shape, 1e9), np.full(x.shape, 1e9)
    for line, w in roads:
        for a, b in zip(line[::3], np.append(line[3::3], line[-1:], 0)):
            lo, hi = np.minimum(a, b) - 26, np.maximum(a, b) + 26
            at = window(x, z, lo[0], hi[0], lo[1], hi[1])
            if np.any(a != b) and x[at].size:
                d = _seg(x[at], z[at], a, b)
                across[at] = np.where(d - w / 2 < edge[at], d, across[at])
                edge[at] = np.minimum(edge[at], d - w / 2)
    return edge, across


def slab(x, z, cx, cz, hx, hz):
    """Distance outside a rectangle."""
    return np.hypot(np.maximum(np.abs(x - cx) - hx, 0), np.maximum(np.abs(z - cz) - hz, 0))


# (distance past its edge, level, how far it takes to fade back into the land)
def levelled(x, z):
    yield np.hypot(x, z) - 44, 0.0, 26
    yield slab(x, z, 0, -243, 72, 50), DECK - 1.0, 16
    yield slab(x, z, 0, -196, 40, 16), DECK - 1.0, 34
    yield np.hypot(x - PAD[0], z - PAD[1]) - PAD[2] - 4, 1.4, 22
    for cx, cz, r in DOMES:
        yield np.hypot(x - cx, z - cz) - r - 5, 1.0, 16
    yield slab(x, z, 96, 14, 26, 24), 0.8, 20
    yield slab(x, z, -98, -122, 34, 26), 1.2, 20
    yield slab(x, z, FIELD[0], FIELD[1], FIELD[2], FIELD[3]), 1.6, 26
    yield np.hypot(x - DISH[0], z - DISH[1]) - 13, 27.0, 34


def built(x, z):
    """Distance to the nearest thing that needs level ground."""
    d = road(x, z)[0]
    for e, _, _ in levelled(x, z):
        d = np.minimum(d, e)
    return d


def wall(x, z):
    """(distance inside the crater's edge, its height there)."""
    r = np.hypot(x, z) + 1e-9
    c, s = x / r, z / r
    edge = 262 + 20 * noise(c * 1.7, s * 1.7, 1, 3) + 9 * noise(c * 5, s * 5, 1, 4)
    top = 62 + 17 * noise(c * 1.9, s * 1.9, 1, 5) + 7 * noise(c * 6, s * 6, 1, 6)
    return edge - r, top - 17 * smooth(0.35, 1, -0.816 * c - 0.577 * s)      # low toward the sun


_CRATERS = None


def height(x, z):
    global _CRATERS
    if _CRATERS is None:
        _CRATERS = craters()
    if np.ndim(x) == 0:
        return height(np.array([x], float), np.array([z], float))[0]
    x, z = np.asarray(x, float), np.asarray(z, float)
    r = np.hypot(x, z)
    inside, top = wall(x, z)
    climb = 92.0
    t = np.clip(1 - inside / climb, 0, 1)
    face = np.where(inside > 0, smooth(0, 1, t) + 0.035 * np.sin(t * 5 * np.pi) * smooth(0, 0.25, t) * smooth(1, 0.8, t), 1)
    crag = smooth(0.08, 0.5, t) * (1 - 0.55 * smooth(10, 110, -inside))
    y = 5 * smooth(80, 200, r) + top * face
    y = y - smooth(0, 190, -inside) * (top - 16)
    y = y + smooth(470, 860, r) * (52 + 46 * fbm(x, z, 250, 40, 3))
    # Slumped rock on the wall, soft old ground on the floor.
    wx, wz = x + 16 * noise(x, z, 70, 20), z + 16 * noise(x, z, 70, 21)
    ridge = lambda size, seed: 0.5 - np.abs(noise(wx, wz, size, seed)) * 1.6
    rough = 2.0 * fbm(x, z, 64, 10, 2) + crag * (11 * ridge(74, 14) + 5 * ridge(33, 15) + 1.6 * noise(wx, wz, 13, 16))
    rough = rough + 0.5 * fbm(x, z, 15, 18, 2) * (1 - crag)
    for cx, cz, cr in _CRATERS:
        at = window(x, z, cx - 3 * cr, cx + 3 * cr, cz - 3 * cr, cz + 3 * cr)
        if x[at].size:
            d = np.hypot(x[at] - cx, z[at] - cz) / cr * (1 + 0.11 * noise(x[at], z[at], cr * 1.1, 19) + 0.05 * noise(x[at], z[at], cr * 0.4, 22))
            lip = 0.11 * cr
            rough[at] += np.where(d < 1, 0.38 * cr * (d * d - 1) + lip, lip * np.exp(-((d - 1) * 2.1) ** 2))
    y = y + rough * smooth(-1, 9, road(x, z)[0])
    for e, level, fade in levelled(x, z):
        w = 1 - smooth(0, fade, e)
        y = y * (1 - w) + level * w
    # Dug and heaped: the mined strips, the pad's blast wall, and dust banked against the domes.
    fx, fz = np.abs(x - FIELD[0]) / FIELD[2], np.abs(z - FIELD[1]) / FIELD[3]
    y = y - (1.5 + 0.55 * np.sin(x * 2 * np.pi / 7.25)) * smooth(1, 0.94, np.maximum(fx, fz))
    y = y + 1.7 * np.exp(-((np.maximum(np.maximum(fx, fz), 0.8) - 1.035) * 26) ** 2)
    a = np.arctan2(z - PAD[1], x - PAD[0])
    y = y + 3.6 * np.exp(-((np.hypot(x - PAD[0], z - PAD[1]) - PAD[2] - 7.5) / 2.6) ** 2) * smooth(-0.55, -0.35, -np.cos(a - 2.95))
    for cx, cz, cr in DOMES:
        d = np.hypot(x - cx, z - cz)
        y = y + 3.3 * np.exp(-((d - cr - 0.8) / 2.6) ** 2) * smooth(1.5, 5, np.abs(_door(x, z, cx, cz)))
    return y


def _door(x, z, cx, cz):
    """How far off the line from a dome to the middle of the site: its way in is kept clear."""
    n = np.array([-cx, -cz]) / np.hypot(cx, cz)
    off = np.abs((x - cx) * -n[1] + (z - cz) * n[0])
    return np.where((x - cx) * n[0] + (z - cz) * n[1] > 0, off, 99)


def normal(x, z, e=0.6):
    return unit(np.stack([height(x - e, z) - height(x + e, z), np.full(np.shape(x), 2 * e), height(x, z - e) - height(x, z + e)], -1))


# ---- the ground, as triangles -------------------------------------------------------
def lines(step, beyond=3.0):
    """Grid lines: `step` apart over the station, wider toward the hills."""
    near = np.arange(0, NEAR + 0.1, step)
    outer = np.linspace(0, 1, int(round((HALF - NEAR) / (beyond * 2.1))) + 1)[1:]
    outer = NEAR + (HALF - NEAR) * (0.72 * outer + 0.28 * outer ** 2)
    half = np.concatenate([near, outer])
    return np.concatenate([-half[:0:-1], half])


def grid(g, h):
    X, Z = np.meshgrid(g, h, indexing="xy")
    k = len(g)
    i = (np.arange(k - 1)[None] + np.arange(len(h) - 1)[:, None] * k).ravel()
    return X, height(X, Z), Z, i, k


def ground():
    """The site as a mesh in two materials, plus the hills round it."""
    m = Mesh()
    g = lines(3.0)
    X, Y, Z, i, k = grid(g, g)
    nrm = normal(X, Z).reshape(-1, 3)
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    # Fine detail is measured along the surface, so slopes do not stretch it.
    run = lambda a, b, axis: np.concatenate([np.zeros_like(np.take(a, [0], axis)), np.cumsum(np.hypot(np.diff(a, axis=axis), np.diff(b, axis=axis)), axis)], axis)
    fine = np.stack([run(X, Y, 1), -run(Z, Y, 0)], -1).reshape(-1, 2) / TILE
    mid = (pos[i] + pos[i + k + 1]) / 2
    near = np.maximum(np.abs(mid[:, 0]), np.abs(mid[:, 2])) < NEAR
    for mat, half, pick in (("YARD", NEAR, near), ("RIM", HALF, ~near)):
        q = i[pick]
        # Split each cell along the diagonal that bends least.
        flat = np.abs(pos[q, 1] - pos[q + k + 1, 1]) < np.abs(pos[q + 1, 1] - pos[q + k, 1])
        a, b, c, d = q, q + 1, q + k, q + k + 1
        t1 = np.where(flat[:, None], np.stack([a, c, d], 1), np.stack([a, c, b], 1))
        t2 = np.where(flat[:, None], np.stack([a, d, b], 1), np.stack([b, c, d], 1))
        used, inv = np.unique(np.concatenate([t1, t2]), return_inverse=True)
        own = np.stack([(pos[used, 0] + half) / (2 * half), 1 - (pos[used, 2] + half) / (2 * half)], 1)
        m.add(mat, pos[used], nrm[used], np.concatenate([own, fine[used]], 1), inv.reshape(-1, 3))
    # Solid ground is coarser over the station, and the same as the drawn one on the cliffs.
    g = lines(6.0)
    X, Y, Z, i, k = grid(g, g)
    m.add_solid(np.stack([X, Y, Z], -1).reshape(-1, 3), np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)]))
    return m


def hills():
    """What stands beyond the boundary: drawn, never touched."""
    m = Mesh()
    grow = [HALF]
    while grow[-1] < FAR:
        grow.append(grow[-1] + 9 * 1.17 ** (len(grow) - 1))
    outer = np.array(grow)
    inner = lines(3.0)
    inner = inner[np.abs(inner) < HALF - 1e-6][::3]
    g = np.concatenate([-outer[::-1], inner, outer])
    X, Y, Z, i, k = grid(g, g)
    pos = np.stack([X, Y, Z], -1).reshape(-1, 3)
    mid = np.abs((pos[i] + pos[i + k + 1]) / 2)
    i = i[np.maximum(mid[:, 0], mid[:, 2]) > HALF]
    tri = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
    used, inv = np.unique(tri, return_inverse=True)
    p = pos[used]
    p[:, 1] -= 0.25 * (np.maximum(np.abs(p[:, 0]), np.abs(p[:, 2])) < HALF + 1)      # tuck under the seam
    m.add("GROUND", p, normal(p[:, 0], p[:, 2], 3.0), p[:, [0, 2]] / 34, inv.reshape(-1, 3))
    return m


def chunks(m, xs=(-HALF, -NEAR, 0, NEAR, HALF), zs=(-HALF, -NEAR, 0, NEAR, HALF)):
    """The ground in pieces, so each is drawn only when it is in view."""
    cell = lambda q, cuts: np.clip(np.searchsorted(cuts, q, side="right") - 1, 0, len(cuts) - 2)
    out = []
    for k in range((len(xs) - 1) * (len(zs) - 1)):
        iz, ix = divmod(k, len(xs) - 1)
        shift = np.array([(xs[ix] + xs[ix + 1]) / 2, 0, (zs[iz] + zs[iz + 1]) / 2])
        piece = Mesh()
        for mat in m.parts:
            p, n, uv, t = m.arrays(mat)
            c = p[t].mean(1)
            pick = (cell(c[:, 0], xs) == ix) & (cell(c[:, 2], zs) == iz)
            if pick.any():
                used, inv = np.unique(t[pick], return_inverse=True)
                piece.add(mat, p[used] - shift, n[used], uv[used], inv.reshape(-1, 3))
        for p, t in m.solid:
            c = p[t].mean(1)
            pick = (cell(c[:, 0], xs) == ix) & (cell(c[:, 2], zs) == iz)
            used, inv = np.unique(t[pick], return_inverse=True)
            piece.add_solid(p[used] - shift, inv.reshape(-1, 3))
        out.append((shift, piece))
    return out


# ---- the ground, as a picture ---------------------------------------------------------
def _tile(name, pixel):
    """A repeating kit texture, linear, softened to a picture whose pixels are `pixel` units wide."""
    import bpy
    img = bpy.data.images.load(os.path.join(PROPS, "textures", "kit", f"{name}.jpg"), check_existing=True)
    w, h = img.size
    a = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(a)
    a = a.reshape(h, w, 4)[..., :3].astype(np.float64)
    a = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    step = max(1, int(round(pixel / TILE * w)))
    while step > 1:
        a = (a[::2, ::2] + a[1::2, ::2] + a[::2, 1::2] + a[1::2, 1::2]) / 4
        step //= 2
    # Keep the grain and drop the blotches, which are what gives a repeat away.
    h, w = a.shape[:2]
    f = np.hypot(np.fft.fftfreq(h)[:, None] * h, np.fft.fftfreq(w)[None] * w)
    broad = np.fft.ifft2(np.fft.fft2(a, axes=(0, 1)) * np.exp(-(f / 7) ** 2)[..., None], axes=(0, 1)).real
    return a / broad


def _grain(a, x, z, seed):
    """The tile laid twice at odds with itself, one showing through the other in patches."""
    w = smooth(-0.35, 0.35, noise(x, z, 11, seed))[..., None]
    c, s = np.cos(0.9), np.sin(0.9)
    return _sample(a, x, z) * (1 - w) + _sample(a, (x * c - z * s) * 1.31 + 4.7, (x * s + z * c) * 1.31) * w


def _sample(a, x, z):
    h, w = a.shape[:2]
    u, v = (x / TILE % 1) * w - 0.5, (z / TILE % 1) * h - 0.5
    i, j = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = (u - i)[..., None], (v - j)[..., None]
    at = lambda b, c: a[(j + c) % h, (i + b) % w]
    return (at(0, 0) * (1 - fu) + at(1, 0) * fu) * (1 - fv) + (at(0, 1) * (1 - fu) + at(1, 1) * fu) * fv


def tracks():
    """Where things have been driven, off the roads."""
    rng = np.random.default_rng(7)
    out = []
    for a, b in [((-20, -60), (-84, -108)), ((10, -70), (74, -30)), ((74, -34), (92, -72)), ((-46, 60), (30, 118)), ((-60, 40), (-150, 60)), ((60, 40), (24, 96)),
                 ((-20, -150), (-88, -140)), ((20, -170), (100, -126)), ((120, -10), (160, -60)), ((-130, 60), (-160, -20)), ((-160, -20), (-186, -44)), ((64, 60), (110, 106))]:
        a, b = np.array(a, float), np.array(b, float)
        side = np.array([-(b - a)[1], (b - a)[0]])
        out.append(smooth_line([a, a + (b - a) * 0.33 + side * rng.uniform(-0.2, 0.2), a + (b - a) * 0.66 + side * rng.uniform(-0.2, 0.2), b], step=4.0))
    return out


def _pocks():
    """(x, z, radius) of craters too small to be worth triangles."""
    rng = np.random.default_rng(91)
    x, z = rng.uniform(-NEAR, NEAR, (2, 2600))
    r = np.minimum(0.45 + 0.3 * rng.pareto(2.0, 2600), 2.6)
    keep = built(x, z) > r
    return np.stack([x, z, r], 1)[keep]


def _relief(X, Z, pocks, pixel, sun=(-0.707, 0.5, -0.5)):
    """How much brighter small lumps and pits make the ground, seen under the site's sun."""
    y = 0.05 * noise(X, Z, 1.1, 90) + 0.1 * noise(X, Z, 2.7, 91) + 0.028 * noise(X, Z, 0.5, 92)
    for cx, cz, cr in pocks:
        at = window(X, Z, cx - 2.4 * cr, cx + 2.4 * cr, cz - 2.4 * cr, cz + 2.4 * cr)
        if X[at].size:
            d = np.hypot(X[at] - cx, Z[at] - cz) / cr
            y[at] += cr * np.where(d < 1, 0.2 * (d * d - 1) + 0.07, 0.07 * np.exp(-((d - 1) * 2.4) ** 2))
    gz, gx = np.gradient(y, pixel)
    return np.clip(1 - (sun[0] * gx + sun[2] * gz) / sun[1] * 0.8, 0.45, 1.6)


def dust(half, side=SIDE):
    """Colour of the ground before any light falls on it, bottom row first: (side, side, 3), linear.
    And which way it faces. Worked out in bands, on most of the processor's cores."""
    height(0.0, 0.0)                                  # settles the craters before the threads want them
    tiles = [_tile(name, 2 * half / side) for name in ("ground_albedo", "rock_albedo")]
    with ThreadPoolExecutor(max(1, (os.cpu_count() or 4) - 3)) as pool:
        pocks = _pocks()
        bands = list(pool.map(lambda rows: _band(rows, half, side, *tiles, pocks), np.array_split(np.arange(side), 48)))
    return tuple(np.concatenate(part) for part in zip(*bands))


def _band(rows, half, side, soil, stone, pocks):
    at = lambda i: (i + 0.5) / side * 2 * half - half
    s = at(np.arange(side))
    X, Z = np.meshgrid(s, at(np.arange(rows[0] - 1, rows[-1] + 2)), indexing="xy")
    Y = height(X, Z)
    gz, gx = np.gradient(Y, 2 * half / side)
    n = unit(np.stack([-gx, np.ones_like(Y), -gz], -1))[1:-1]
    relief = _relief(X, Z, pocks, 2 * half / side)[1:-1]
    X, Z = X[1:-1], Z[1:-1]
    steep = smooth(0.9, 0.7, n[..., 1])
    base = _grain(soil, X, Z, 80) * (1 - steep[..., None]) + _grain(stone, X, Z, 81) * steep[..., None]
    base = 1 + (base - 1) * 0.85
    tone = 0.255 * (1 + 0.2 * fbm(X, Z, 120, 50, 3) + 0.13 * fbm(X, Z, 11, 54, 3)) * (1 + 0.1 * steep)
    for cx, cz, cr in _CRATERS:                       # young craters throw out bright dust
        at = window(X, Z, cx - 3.4 * cr, cx + 3.4 * cr, cz - 3.4 * cr, cz + 3.4 * cr)
        if cr < 3 or cr > 15 or not X[at].size:
            continue
        d = np.hypot(X[at] - cx, Z[at] - cz) / cr
        ray = 0.5 + 0.5 * noise(np.arctan2(Z[at] - cz, X[at] - cx) * 5, d * 0.2, 1, int(cr * 37))
        tone[at] *= 1 + 0.5 * np.exp(-np.maximum(d - 0.9, 0) * 1.5) * (0.35 + ray) * smooth(3.4, 1.4, d)
    edge, across = road(X, Z)
    apron = np.minimum(np.hypot(X, Z) - 42, np.maximum(np.abs(X) - 38, np.abs(Z + 192) - 14))
    slabbed = 1 - smooth(-0.3, 0.3, apron)
    tone = tone * (1 + (relief - 1) * (1 - slabbed) * smooth(-3, 2, edge + 1.5))
    worn = 1 - smooth(-2.6, 2.2, edge + 1.5 * noise(X, Z, 7, 60))
    tone = tone * (1 - 0.3 * worn)
    rut = np.exp(-((np.abs(across) - 1.7) / 0.5) ** 2) + np.exp(-((np.abs(across - 3.9)) / 0.45) ** 2)
    tone = tone * (1 - 0.28 * np.clip(rut, 0, 1) * worn)
    for line in tracks():
        lo, hi = line.min(0) - 4, line.max(0) + 4
        box = window(X, Z, lo[0], hi[0], lo[1], hi[1])
        x, z = X[box], Z[box]
        if not x.size:
            continue
        d = np.min([_seg(x, z, a, b) for a, b in zip(line, line[1:])], 0)
        tone[box] *= 1 - 0.34 * np.exp(-((np.abs(d) - 1.05) / 0.3) ** 2) * (0.65 + 0.35 * noise(x, z, 2.5, 61))
    # Mined strips: turned dust is darker, the ridges between them catch the light.
    fx, fz = np.abs(X - FIELD[0]) / FIELD[2], np.abs(Z - FIELD[1]) / FIELD[3]
    dug = smooth(1, 0.95, np.maximum(fx, fz))
    tone = tone * (1 - dug * (0.3 + 0.16 * np.sin(X * 2 * np.pi / 7.25 + np.pi)))
    # Sintered paving round the reactor and at the bays: ground melted flat, in slabs.
    seam = np.minimum(np.abs((X + 4) % 8 - 4), np.abs((Z + 4) % 8 - 4))
    cell = _hash(np.floor((X + 4) / 8), np.floor((Z + 4) / 8), np.zeros_like(X), 5)
    slabs = 0.2 * (0.86 + 0.28 * cell) * (1 - 0.5 * np.exp(-(seam / 0.17) ** 2)) * (1 + 0.1 * noise(X, Z, 3, 62))
    tone = tone * (1 - slabbed) + slabs * slabbed
    # Scorch: under the lander, and out of the mouth of each bay.
    d = np.hypot(X - PAD[0], Z - PAD[1])
    spoke = 0.5 + 0.5 * noise(np.arctan2(Z - PAD[1], X - PAD[0]) * 9, d * 0.02, 1, 70)
    tone = tone * (1 - 0.45 * spoke * smooth(PAD[2] + 26, PAD[2] - 2, d))
    for bx in BAYS:
        out = np.clip(Z - (BAY_Z + 22), 0, 60)
        tone = tone * (1 - 0.5 * np.exp(-((X - bx) / (3 + out * 0.09)) ** 2) * np.exp(-out / 22) * (Z > BAY_Z + 22))
    tint = np.array([1.03, 1.0, 0.95])
    return np.clip(tone[..., None] * (1 + (base - 1) * (1 - 0.55 * slabbed[..., None])) * tint, 0.02, 0.8), n


def bake_picture(ob, side, samples, parts=("DIRECT", "INDIRECT")):
    """Light arriving on a ground object, per unit albedo, as an image over its own UVs."""
    import bpy
    began = time.time()
    s = bpy.context.scene
    img = bpy.data.images.new("light", side, side, alpha=False, float_buffer=True)
    img.colorspace_settings.name = "Non-Color"
    nt = ob.data.materials[0].node_tree
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = img
    nt.nodes.active = node
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = False
    bpy.ops.object.bake(type="DIFFUSE", pass_filter=set(parts), target="IMAGE_TEXTURES", margin=8, use_clear=True)
    a = np.empty(side * side * 4, np.float32)
    img.pixels.foreach_get(a)
    nt.nodes.remove(node)
    bpy.data.images.remove(img)
    print(f"BUILT {ob.name} light, {side} px, in {time.time() - began:.0f}s", flush=True)
    return a.reshape(side, side, 4)[..., :3].astype(np.float64)


def soften(a, times=1):
    for _ in range(times):
        for axis in (0, 1):
            a = (np.roll(a, 1, axis) + 2 * a + np.roll(a, -1, axis)) / 4
    return a


def enlarge(a, side):
    while len(a) < side:
        a = a.repeat(2, 0).repeat(2, 1)
        a = soften(a)
    return a


def save_picture(name, linear, quality, site="station"):
    import bpy
    v = np.clip(linear, 0, 1)
    v = np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055)
    h, w = v.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(np.concatenate([v, np.ones((h, w, 1))], -1).astype(np.float32).ravel())
    folder = os.path.join(PROPS, "textures", site)
    os.makedirs(folder, exist_ok=True)
    img.file_format = "JPEG"
    img.filepath_raw = os.path.join(folder, f"{name}.jpg")
    img.save(quality=quality)
    bpy.data.images.remove(img)
    print(f"PICTURE {name}: {os.path.getsize(os.path.join(folder, name + '.jpg')) // 1024} kB", flush=True)


def paint(objects, engine, sun_dir, samples=32, only=(), pictures=(("YARD", "yard", NEAR), ("RIM", "rim", HALF)), dust=dust, site="station", shine=None):
    """Bake and write the pictures the ground's materials wear. Only the sun's own
    light has edges worth the full resolution; the rest is soft, and dear to compute.
    `shine(where, side)` is light that comes out of the ground itself."""
    import bpy
    s = bpy.context.scene
    sun = bpy.data.objects["sun"]
    lamps = [o for o in bpy.data.objects if o.type == "LIGHT" and o != sun]
    sky = next(n for n in s.world.node_tree.nodes if n.type == "BACKGROUND").inputs["Strength"]
    fill = sky.default_value
    for mat, name, where in pictures:
        if only and name not in only:
            continue
        colour, n = dust(where)
        for o in lamps:
            o.hide_render = True
        sky.default_value = 0.0
        day = soften(bake_picture(objects[mat], SIDE, samples // 3, ["DIRECT"]))
        day += enlarge(soften(bake_picture(objects[mat], SIDE // 4, samples, ["INDIRECT"]), 2), SIDE)
        sun.hide_render, sky.default_value = True, fill
        day += enlarge(soften(bake_picture(objects[mat], SIDE // 2, samples), 2), SIDE)
        sun.hide_render, sky.default_value = False, fill
        ratio = day / np.maximum(engine(n.reshape(-1, 3), sun_dir), 1e-3).reshape(SIDE, SIDE, 3)
        save_picture(f"{name}_albedo", colour * np.clip(ratio, 0, 2.2), 88, site)
        if not MATERIALS[mat]["glow"]:
            continue
        for o in lamps:
            o.hide_render = False
        sun.hide_render, sky.default_value = True, 0.0
        night = soften(bake_picture(objects[mat], SIDE // 2, samples * 3 // 2), 2)
        sun.hide_render, sky.default_value = False, fill
        small = (colour[::2, ::2] + colour[1::2, ::2] + colour[::2, 1::2] + colour[1::2, 1::2]) / 4
        save_picture(f"{name}_glow", small * night + (shine(where, SIDE // 2) if shine else 0), 88, site)
