"""The Moon of the mission's opening, lit from its real shape.

    python tools/moon-kit/bake.py [work-dir] [view] [size]

Reads what `fetch.py` brought (heights, brightness, colour) and writes `content/textures/moon/<view>-*.webp`. Each view
is one half of the globe as the camera sees it, drawn flat (Lambert's equal-area projection), so that no pixel is spent
on what is out of sight. Sunlight is worked out once, here: every point looks along the sun's direction for up to 250 km
to see whether a mountain stands in the way. That is why the shadows in the game are the Moon's own.
"""
import sys
import time
from pathlib import Path

import numpy as np
from numba import njit, prange
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

R = 1737.4                      # km
SUN = (104.0, 0.3)              # where on the Moon the sun is overhead: longitude, latitude
SUN_HALF = np.radians(0.267)    # half the width of the sun in the sky, which is how soft a shadow's edge is
CURVE = 3.0                     # brightness is stored as its cube root, which keeps the night side clean
FULL = 1.25                     # the brightness stored as white
HEIGHTS = (-9.2, 10.8)          # km, black to white in the relief map
OUT = Path(__file__).resolve().parents[2] / "content/textures/moon"

VIEWS = {
    # centre, half-width in degrees, full size, and where the camera is: the angle light is scattered into
    "far-side": dict(centre=(163.7, -48.0), cap=58.0, size=3072, eye=(174.4, -21.3, 3200.0)),
    "near-side": dict(centre=(18.0, 4.0), cap=82.0, size=4096, eye=(18.0, 5.0, 4000.0)),
}


def direction(lon, lat):
    lon, lat = np.radians(lon), np.radians(lat)
    return np.array([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)])


def frame(centre):
    """The centre of a view, and the directions its picture calls right and up."""
    c = direction(*centre)
    east = np.cross([0, 0, 1.0], c)
    east /= np.linalg.norm(east)
    return c, east, np.cross(c, east)


def points(view, size):
    """Unit vectors to every pixel; NaN outside the disc."""
    c, east, north = frame(view["centre"])
    half = 2 * np.sin(np.radians(view["cap"]) / 2)
    a = (np.arange(size, dtype=np.float32) + 0.5) / size * 2 - 1
    x, y = np.meshgrid(a * half, -a * half)
    rr = x * x + y * y
    k = np.sqrt(np.clip(1 - rr / 4, 0, None))
    p = (1 - rr / 2)[..., None] * c + (k * x)[..., None] * east + (k * y)[..., None] * north
    return p.astype(np.float32), rr <= half * half


def grid(p, shape):
    """Row and column of each point in a map of the whole Moon, longitude -180 to 180."""
    h, w = shape
    lat, lon = np.arcsin(np.clip(p[..., 2], -1, 1)), np.arctan2(p[..., 1], p[..., 0])
    return np.stack([(0.5 - lat / np.pi) * h - 0.5, (lon / (2 * np.pi) + 0.5) * w - 0.5])


def sample(data, p):
    return map_coordinates(data, grid(p, data.shape), order=1, mode="grid-wrap")


@njit(fastmath=True)
def height(dem, x, y, z):
    h, w = dem.shape
    n = 1 / np.sqrt(x * x + y * y + z * z)
    v = (0.5 - np.arcsin(z * n) / np.pi) * h - 0.5
    u = (np.arctan2(y, x) / (2 * np.pi) + 0.5) * w - 0.5
    v = min(max(v, 0.0), h - 1.001)
    i, j = int(v), int(np.floor(u))
    a, b = v - i, u - j
    j0, j1 = j % w, (j + 1) % w
    return (dem[i, j0] * (1 - b) + dem[i, j1] * b) * (1 - a) + (dem[i + 1, j0] * (1 - b) + dem[i + 1, j1] * b) * a


@njit(parallel=True, fastmath=True)
def light(dem, pts, inside, sun, earth, eye, step, soft):
    """Sunlight and earthlight leaving every point towards the camera, for a surface of even brightness."""
    size = pts.shape[0]
    out = np.zeros((size, size, 2), np.float32)
    for r in prange(size):
        for c in range(size):
            if not inside[r, c]:
                continue
            x, y, z = pts[r, c, 0], pts[r, c, 1], pts[r, c, 2]
            # Two directions along the ground.
            s = np.sqrt(x * x + y * y) + 1e-9
            ex, ey = -y / s, x / s
            nx, ny, nz = -z * ey, z * ex, x * ey - y * ex
            d = step / R
            ge = (height(dem, x + ex * d, y + ey * d, z) - height(dem, x - ex * d, y - ey * d, z)) / (2 * step)
            gn = (height(dem, x + nx * d, y + ny * d, z + nz * d) - height(dem, x - nx * d, y - ny * d, z - nz * d)) / (2 * step)
            sx, sy, sz = x - ge * ex - gn * nx, y - ge * ey - gn * ny, z - gn * nz
            n = 1 / np.sqrt(sx * sx + sy * sy + sz * sz)
            sx, sy, sz = sx * n, sy * n, sz * n
            h0 = height(dem, x, y, z)
            vx, vy, vz = eye[0] - x * R, eye[1] - y * R, eye[2] - z * R
            vn = 1 / np.sqrt(vx * vx + vy * vy + vz * vz)
            out_cos = max(0.03, (sx * vx + sy * vy + sz * vz) * vn)

            up = x * sun[0] + y * sun[1] + z * sun[2]        # sine of the sun's height over the horizon
            facing = sx * sun[0] + sy * sun[1] + sz * sun[2]
            if up > -0.12 and facing > 0:
                seen = 1.0
                if up < 0.75:
                    # The way to the sun along the ground, and the steepest thing standing on it.
                    tx, ty, tz = sun[0] - up * x, sun[1] - up * y, sun[2] - up * z
                    tn = 1 / np.sqrt(tx * tx + ty * ty + tz * tz)
                    tx, ty, tz = tx * tn, ty * tn, tz * tn
                    elevation = np.arcsin(up)
                    worst = -1.0
                    dist = step
                    while dist < 250:
                        a = dist / R
                        ca, sa = np.cos(a), np.sin(a)
                        h = height(dem, x * ca + tx * sa, y * ca + ty * sa, z * ca + tz * sa)
                        if h > -50:
                            rise = np.arctan2((R + h) * ca - (R + h0), (R + h) * sa)
                            if rise > worst:
                                worst = rise
                                if worst > elevation + soft:
                                    break
                        dist = dist * 1.035 + step * 0.45
                    seen = min(1.0, max(0.0, (elevation - worst + soft) / (2 * soft)))
                    seen = seen * seen * (3 - 2 * seen)
                # Dust throws light back differently from paint: a full moon does not darken to its edge.
                out[r, c, 0] = seen * (0.55 * 2 * facing / (facing + out_cos) + 0.45 * facing)
            glow = sx * earth[0] + sy * earth[1] + sz * earth[2]
            if glow > 0:
                out[r, c, 1] = 0.55 * 2 * glow / (glow + out_cos) + 0.45 * glow
    return out


def albedo(work):
    """How bright the ground itself is, 0 to 1, without the shadows that are in the photographs near the poles."""
    a = np.load(work / "clem.npy")[..., 0]
    hole = a < 10
    lat = np.abs(np.linspace(90, -90, len(a)))[:, None]
    weight = np.where(hole, 0, 1).astype(np.float32)
    broad = gaussian_filter(a * weight, 14, mode=("nearest", "wrap")) / (gaussian_filter(weight, 14, mode=("nearest", "wrap")) + 1e-3)
    grown = gaussian_filter(hole.astype(np.float32), 2.5, mode=("nearest", "wrap"))
    fill = np.clip(grown * 6, 0, 1)
    polar = np.clip((lat - 48) / 14, 0, 1)
    even = 0.35 * broad + 0.65 * 105                        # the pole pictures say little about the ground
    a = a * (1 - fill) + broad * fill
    a = a * (1 - polar) + even * polar
    # Its darkest plains return 7% of the light and its brightest young craters some 25%.
    return np.clip(0.028 + a / 255 * 0.36, 0.05, 0.36).astype(np.float32)


def colour(work, p):
    """The faint differences in tint: blue where the lava holds titanium, brown where it does not."""
    bands = np.load(work / "bands.npy")
    blue, red = bands[..., 0], bands[..., 1]
    good = (blue > 0) & (red > 0) & (np.abs(np.linspace(90, -90, len(bands)))[:, None] < 65)
    ratio = np.where(good, blue / np.maximum(red, 1), np.nan)
    middle = np.nanmedian(ratio)
    ratio = np.clip(np.nan_to_num(ratio / middle, nan=1.0), 0.8, 1.25)
    ratio = gaussian_filter(ratio, 1.2, mode=("nearest", "wrap"))
    r = np.clip((sample(ratio, p) - 1) * 2.2, -0.24, 0.24)
    return np.stack([0.5 - r * 0.75, 0.5 - r * 0.1, 0.5 + r], -1)


# --- where people live --------------------------------------------------------

CITIES = [  # longitude, latitude, size in km, brightness
    (24.0, 1.2, 40, 1.0), (31.5, 9.0, 30, 0.6), (-1.5, 9.5, 34, 0.9), (-20.1, 9.6, 46, 1.0), (-38.0, 8.1, 30, 0.7),
    (-47.5, 23.7, 34, 0.8), (-9.3, 51.6, 32, 0.8), (-32.0, 44.0, 40, 0.7), (-11.4, -43.3, 34, 0.7), (-39.9, -17.5, 34, 0.7),
    (-68.0, -5.5, 36, 0.7), (4.0, 29.5, 28, 0.6), (-4.0, -8.5, 36, 0.7), (-23.5, -20.0, 30, 0.6), (-57.0, 2.0, 24, 0.5),
    (-14.0, -58.0, 30, 0.6), (-3.8, 25.5, 26, 0.6), (-26.0, 32.5, 24, 0.5), (3.0, -30.0, 28, 0.6),
    (150.0, -62.0, 34, 0.8), (132.4, -75.0, 40, 0.9), (176.0, -69.0, 26, 0.6), (-178.0, -36.0, 24, 0.5),
]


def lights(view, size, sun, cities=CITIES, camps=700, deep=()):
    """Domes and their suburbs, the lines between them, and mining camps. All drawn as points of light."""
    rng = np.random.default_rng(33)
    c, east, north = frame(view["centre"])
    half = 2 * np.sin(np.radians(view["cap"]) / 2)
    spots, power = [], []

    def put(p, w):
        spots.append(p / np.linalg.norm(p, axis=-1, keepdims=True))
        power.append(np.broadcast_to(w, len(p)).astype(np.float64))

    def town(at, km, count, bright):
        """A few centres that have grown into each other, thinning out from each."""
        e = np.cross([0, 0, 1.0], at)
        e /= np.linalg.norm(e)
        n = np.cross(at, e)
        lobes = max(1, int(rng.integers(2, 6) * min(1, km / 12)))
        cx, cy, wide = rng.normal(0, km * 0.4, lobes), rng.normal(0, km * 0.4, lobes), km * rng.uniform(0.12, 0.4, lobes)
        which = rng.choice(lobes, count, p=wide / wide.sum())
        r, a = rng.exponential(wide[which]), rng.uniform(0, 2 * np.pi, count)
        x, y = cx[which] + r * np.cos(a), cy[which] + r * np.sin(a)
        put(at + (x[:, None] * e + y[:, None] * n) / R, rng.lognormal(-1.6, 1.0, count) * bright)
        return e, n

    towns = []
    for lon, lat, km, bright in cities:
        at = direction(lon, lat)
        towns.append(at)
        e, n = town(at, km * 0.8, int(420 * bright * (km / 34) ** 2), bright)
        for _ in range(int(46 * bright)):               # what has grown up around it
            r, a = rng.exponential(130) + km, rng.uniform(0, 2 * np.pi)
            size_ = min(9, 1.2 * rng.pareto(1.5) + 0.8)
            town(at + (r * np.cos(a) * e + r * np.sin(a) * n) / R, size_, int(3 + size_ * 5), 0.6 * bright)
    lines = set()
    for i, a in enumerate(towns):                       # the railway, which is mostly dark
        for angle, j in sorted((np.arccos(np.clip(a @ b, -1, 1)), j) for j, b in enumerate(towns) if j != i)[:2]:
            if angle * R > 1000 or (j, i) in lines:
                continue
            lines.add((i, j))
            s = np.sort(rng.uniform(0, 1, int(angle * R / 9)))
            s = s[np.sin(s * angle * 60 + i) + 0.7 * np.sin(s * angle * 143 + j) > -0.35][:, None]
            side = np.cross(a, towns[j])
            sway = sum(rng.normal(0, 0.006 / k) * np.sin(s * np.pi * k) for k in range(1, 6))
            put(a * (1 - s) + towns[j] * s + side / np.linalg.norm(side) * sway, rng.uniform(0.02, 0.12, len(s)))
    camps = rng.normal(size=(camps, 3))
    for at in camps / np.linalg.norm(camps, axis=1, keepdims=True):
        town(at, 3.0, int(rng.integers(1, 7)), 0.5)

    p, w = np.concatenate(spots), np.concatenate(power)
    dusk = np.clip((0.10 - p @ sun) / 0.12, 0, 1)            # they come on as the sun gets low
    for lon, lat, km in deep:                                # and never go off at the bottom of a canyon
        dusk = np.maximum(dusk, np.linalg.norm(p - direction(lon, lat), axis=1) * R < km)
    ahead = p @ c > np.cos(np.radians(view["cap"]))
    p, w = p[ahead], (w * dusk)[ahead]
    k = np.sqrt(2 / (1 + p @ c))
    x, y = (p @ east) * k / half, (p @ north) * k / half
    img = np.zeros((size, size))
    u, v = (x * 0.5 + 0.5) * size - 0.5, (0.5 - y * 0.5) * size - 0.5
    i, j = np.floor(v).astype(int), np.floor(u).astype(int)
    a, b = v - i, u - j
    for di, dj, f in ((0, 0, (1 - a) * (1 - b)), (0, 1, (1 - a) * b), (1, 0, a * (1 - b)), (1, 1, a * b)):
        np.add.at(img, (np.clip(i + di, 0, size - 1), np.clip(j + dj, 0, size - 1)), w * f)
    sharp = gaussian_filter(img, 0.55)
    haze = gaussian_filter(img, 2.6) * 0.7                    # light on the dust around a town
    return np.sqrt(np.clip(sharp * 0.95 + haze, 0, 1))


def save(name, a, quality, out=OUT):
    out.mkdir(parents=True, exist_ok=True)
    im = Image.fromarray(np.uint8(np.clip(a, 0, 1) * 255 + 0.5))
    im.save(out / f"{name}.webp", quality=quality, method=6)
    print(f"  {name}.webp", im.size, f"{(out / f'{name}.webp').stat().st_size / 1024:.0f} KiB", flush=True)


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "moon-work")
    only = sys.argv[2] if len(sys.argv) > 2 else None
    dem = np.load(work / "dem.npy")[..., 0] * 0.0005          # half metres to km
    ground = albedo(work)
    sun, earth = direction(*SUN), direction(0, 0)
    for name, view in VIEWS.items():
        if only and name != only:
            continue
        if "lights" in sys.argv:                                # just these, to try a change to them
            save(f"{name}-lights", lights(view, view["size"] // 2, sun), 80)
            continue
        t = time.time()
        size = int(sys.argv[3]) if len(sys.argv) > 3 else view["size"]
        p, inside = points(view, size)
        lon, lat, km = view["eye"]
        km_per_pixel = 4 * np.sin(np.radians(view["cap"]) / 2) * R / size
        lit = light(dem, p, inside, sun, earth, direction(lon, lat) * (R + km), max(0.45, km_per_pixel * 0.55), SUN_HALF)
        a = sample(ground, p)
        # Sunlight, and the light of the Earth on what the sun does not reach: 10,000 times less, but the camera is set for it.
        day = a * lit[..., 0] * np.pi + a * lit[..., 1] * 0.05
        day = np.where(inside, day / FULL, 0)
        print(name, size, f"{km_per_pixel:.2f} km a pixel, {time.time() - t:.0f} s, brightest {np.percentile(day, 99.9):.2f}", flush=True)
        curve = np.clip(day, 0, 1) ** (1 / CURVE)
        save(f"{name}-day", curve, 84)
        save(f"{name}-day-small", np.asarray(Image.fromarray(np.float32(np.clip(day, 0, 1))).resize((size // 2, size // 2), Image.BOX)) ** (1 / CURVE), 84)
        save(f"{name}-lights", lights(view, size // 2, sun), 80)
        half, _ = points(view, 1024)
        save(f"{name}-relief", (sample(dem, half) - HEIGHTS[0]) / (HEIGHTS[1] - HEIGHTS[0]), 90)
        tint, _ = points(view, 256)
        save(f"{name}-tint", colour(work, tint), 88)


if __name__ == "__main__":
    main()
