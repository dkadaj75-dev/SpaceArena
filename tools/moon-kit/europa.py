"""Europa, for the opening of the third mission: the globe, and the country round Conamara from low above it.

    python tools/moon-kit/europa.py [work-dir] [view] [size]

Reads what `fetch.py ... europa` brought and writes `content/textures/europa/<view>-*.webp`, stored like the pictures of
the Moon and Mars. Nobody has measured Europa's heights from pole to pole, so unlike those two it is not lit from its
shape: the pictures the Galileo spacecraft took carry their own sunlight, and what is added is only the light of the
globe as a whole. It is the smoothest world there is, which is why this works.

Its colours are nearly all in one line, from clean ice to the brown salts that have come up through the cracks, so they
follow from the brightness.
"""
import re
import sys
import time
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

import bake

bake.R = 1560.8                 # km
SUN = (150.0, 0.0)              # early morning at Conamara, with Jupiter opposite
HEIGHTS = (-1.0, 1.0)           # km, black to white in the relief map: all one grey, for nothing on it stands out from orbit
OUT = bake.OUT.parent / "europa"
VIEWS = {
    "europa": dict(centre=(178.0, 2.0), cap=84.0, size=3072),
    "conamara": dict(centre=(92.0, 9.0), cap=17.0, size=4096),
}
GATE = (87.3, 9.7)

# Few people live above the ice: what shines is the gate, the stations along the ridges and the road between them.
CITIES = [(87.3, 9.7, 9, 0.9), (93.5, 11.5, 5, 0.5), (84.6, 12.9, 5, 0.5), (90.8, 6.9, 5, 0.4), (98.0, 8.6, 6, 0.5), (81.5, 6.0, 5, 0.4),
          (221.0, -12.0, 12, 0.6), (246.0, 20.0, 12, 0.6), (232.0, 34.0, 10, 0.5), (238.0, -31.0, 10, 0.5), (252.0, 4.0, 12, 0.6)]


def globe(work):
    """The whole of it, half a kilometre to a point, longitude -180 to 180. Its large bright and dark parts were taken out when it was put together."""
    a = tifffile.imread(work / "europa-global.tif").squeeze().astype(np.float32) / 255
    return np.roll(a, a.shape[1] // 2, 1)


def strip(work, name, p, blur=0.0):
    """One pass of the spacecraft at the points `p`: brightness against its own surroundings, and where it has any."""
    label = (work / f"{name}.lbl").read_text()
    number = lambda key: float(re.search(key + r"\s*=\s*([-\d.]+)", label)[1])
    a = np.nan_to_num(tifffile.imread(work / f"{name}.tif").squeeze().astype(np.float32))
    there = (a > 0.004).astype(np.float32)
    # Its middle brightness, and how much it varies, over some 40 km.
    wide = 40 / (number("PixelResolution") / 1000)
    small = max(1, int(wide / 12))
    w, k = there[::small, ::small], a[::small, ::small]
    mean = gaussian_filter(k * w, wide / small) / (gaussian_filter(w, wide / small) + 1e-3)
    dev = np.sqrt(gaussian_filter((k - mean) ** 2 * w, wide / small) / (gaussian_filter(w, wide / small) + 1e-3))
    per = np.pi / 180 * bake.R * 1000 / number("PixelResolution")
    lat, lon = np.degrees(np.arcsin(np.clip(p[..., 2], -1, 1))), np.degrees(np.arctan2(p[..., 1], p[..., 0]))
    at = np.stack([(number("MaximumLatitude") - lat) * per - 0.5, (lon - number("MinimumLongitude")) * per - 0.5])
    edge = gaussian_filter(np.minimum(there, 1), 1.0)
    feather = 7000 / number("PixelResolution")
    whole = (edge > 0.98).astype(np.float32)[::4, ::4]
    edge = np.clip(gaussian_filter(whole, feather / 4) * 2 - 1, 0, 1)
    edge = edge * edge * (3 - 2 * edge)
    get = lambda m, scale=1: map_coordinates(m, (at + 0.5) / scale - 0.5, order=1, mode="constant")
    return (get(gaussian_filter(a, blur) if blur else a) - get(mean, small)) / (get(dev, small) + 0.002), get(edge, 4) * get(there)


def ground(work, name, p):
    """How bright the ice is at each point (0 to 1), and how much of it is stained."""
    a = globe(work)
    base = bake.sample(a, p)
    h, w = a.shape[0] // 8, a.shape[1] // 8
    blocks = a[:h * 8, :w * 8].reshape(h, 8, w, 8)
    wide = lambda m, by=7.5: gaussian_filter(m, by, mode=("nearest", "wrap"))
    mean = wide(blocks.mean((1, 3)))
    broad = bake.sample(mean, p)
    # The pictures it is made of were taken by two spacecraft in every light: give their detail the same strength.
    dev = np.sqrt(np.maximum(wide((blocks ** 2).mean((1, 3)), 12) - wide(blocks.mean((1, 3)), 12) ** 2, 0))
    detail = (base - broad) / (0.6 * bake.sample(dev, p) + 0.022)
    if name == "conamara":
        # What was seen best goes on last.
        for strip_, blur, share, much in (("12ESDKLNCL01", 0, 1.0, 1.0), ("E6ESDRKLIN01", 0, 0.62, 1.15), ("E6ESBRTPLN01", 1.2, 0.5, 1.0)):
            fine, there = strip(work, strip_, p, blur)
            detail = detail * (1 - there * share) + np.clip(fine, -3.4, 3.4) * much * (there * share)
    detail = np.clip(detail, -3.4, 3.4)
    lon = np.arctan2(p[..., 1], p[..., 0])
    # The side that trails in its orbit is stained by what Io throws out; the other is cleaner.
    trailing = np.clip(np.cos(lat_of(p)) * np.cos(lon - np.pi / 2), 0, 1)
    dirt = np.clip(0.26 + 0.34 * trailing - (broad - 0.62) * 1.6 - detail * 0.17, 0, 1)
    bright = np.clip(0.70 - 0.20 * trailing + (broad - 0.62) * 0.7 + detail * (0.115 if name == "conamara" else 0.080), 0.10, 0.98)
    return bright, dirt


def lat_of(p):
    return np.arcsin(np.clip(p[..., 2], -1, 1))


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "europa-work")
    only = sys.argv[2] if len(sys.argv) > 2 else None
    sun = bake.direction(*SUN)
    for name, view in VIEWS.items():
        if only and name != only:
            continue
        view = dict(view, size=int(sys.argv[3]) if len(sys.argv) > 3 else view["size"])
        size, t = view["size"], time.time()
        p, inside = bake.points(view, size)
        bright, dirt = ground(work, name, p)
        up = p @ sun
        # Ice throws light on: the edge of the night is soft, and long before it every ridge has a shadow.
        lit = np.clip(up, 0, 1) ** 0.72 * 0.96 + 0.05 * np.clip((up + 0.06) / 0.2, 0, 1)
        low = 1 - np.clip(up / 0.5, 0, 1)
        day = np.where(inside, np.clip(bright + (bright - 0.6) * 0.9 * low, 0.02, 1.2) * lit, 0)
        # And Jupiter lights what the sun does not reach.
        day = day + np.where(inside, bright * 0.012 * np.clip(p[..., 0] + 0.2, 0, 1), 0)
        print(name, size, f"{4 * np.sin(np.radians(view['cap']) / 2) * bake.R / size:.2f} km a pixel, {time.time() - t:.0f} s, brightest {np.percentile(day, 99.9):.2f}", flush=True)
        bake.save(f"{name}-day", np.clip(day / 1.25, 0, 1) ** (1 / bake.CURVE), 84, OUT)
        bake.save(f"{name}-day-small", np.asarray(Image.fromarray(np.float32(np.clip(day / 1.25, 0, 1))).resize((size // 2, size // 2), Image.BOX)) ** (1 / bake.CURVE), 84, OUT)
        half = size // 1024
        ice, salt = np.array([0.94, 1.0, 1.07]), np.array([1.42, 0.92, 0.56])
        tint = ice + (salt - ice) * (gaussian_filter(dirt, half)[half // 2::half, half // 2::half, None])
        bake.save(f"{name}-tint", np.where(inside[half // 2::half, half // 2::half, None], tint, 1) / 4, 92, OUT)
        bake.save(f"{name}-relief", np.full((64, 64), 0.5), 90, OUT)
        bake.save(f"{name}-lights", bake.lights(view, size // 2, sun, CITIES, 60, [(lon, lat, 60) for lon, lat, *_ in CITIES[:6]]), 80, OUT)


if __name__ == "__main__":
    main()
