"""Mars, for the opening of the second mission: the globe, and Valles Marineris from low above it.

    python tools/moon-kit/mars.py [work-dir] [view] [size]

Reads what `fetch.py ... mars` brought and writes `content/textures/mars/<view>-*.webp`, in the way `bake.py` does the
Moon: flat pictures of what the camera can see, lit once from the real heights, so every shadow is the canyon's own.
Unlike the Moon it has colour, which is stored apart from the light. The air is not in the pictures: the game adds it.
"""
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, zoom

import bake

bake.R = 3396.19                # km. The compiled parts of bake.py read it when they are first used.
SUN = (26.0, -24.0)             # southern summer, early morning over the canyon
HEIGHTS = (-8.4, 21.4)          # km, black to white in the relief map
OUT = bake.OUT.parent / "mars"

VIEWS = {
    "mars": dict(centre=(-56.0, -8.0), cap=80.0, size=3072, eye=(-46.0, -8.0, 7000.0)),
    "valles": dict(centre=(-66.0, -12.0), cap=30.0, size=4096, eye=(-46.0, -17.0, 700.0)),
}
WEST, NORTH, EAST, SOUTH = -112, 30, -12, -45       # the part surveyed eight times finer

# The canyon is where people went first: its floor has the thickest air on the planet and its walls keep out the sky.
CITIES = [
    (-55.5, -14.1, 26, 0.9), (-62.0, -13.2, 30, 0.8), (-67.5, -11.5, 34, 0.9), (-72.5, -9.8, 44, 1.0), (-76.8, -8.0, 34, 0.9), (-83.0, -7.4, 34, 0.9),
    (-88.5, -6.5, 28, 0.7), (-73.5, -6.0, 28, 0.7), (-81.0, -5.0, 26, 0.6), (-97.0, -6.8, 30, 0.7), (-49.0, -13.8, 24, 0.7), (-39.0, -12.0, 26, 0.6),
    (-112.0, 1.5, 34, 0.7), (-104.5, -9.0, 24, 0.5), (-92.0, 13.0, 26, 0.5), (-90.0, -24.0, 24, 0.5), (-121.0, -9.0, 28, 0.6), (-108.0, 24.0, 24, 0.5),
    (-66.0, 20.0, 24, 0.5), (-133.0, 18.0, 30, 0.6), (-80.0, -40.0, 24, 0.5), (-43.0, -50.0, 28, 0.5),
]


def survey(work):
    """Heights of the whole planet in km, with the canyon as sharp as it was measured (or half of that)."""
    coarse = np.load(work / "mars-dem.npy")[..., 0].astype(np.float32) / 1000
    ppd = 64
    fine = np.load(work / "valles-dem.npy")[..., 0].astype(np.float32) / 1000
    fine = (fine[::2, ::2] + fine[1::2, ::2] + fine[::2, 1::2] + fine[1::2, 1::2]) / 4
    big = zoom(coarse, ppd * 180 / len(coarse), order=1, grid_mode=True, mode="nearest").astype(np.float32)
    at = np.s_[(90 - NORTH) * ppd:(90 - SOUTH) * ppd, (WEST + 180) * ppd:(EAST + 180) * ppd]
    # Laid in over a border, so that no seam shows where the two meet.
    y, x = np.indices(fine.shape, dtype=np.float32)
    w = np.clip(np.minimum(np.minimum(x, fine.shape[1] - 1 - x), np.minimum(y, fine.shape[0] - 1 - y)) / 96, 0, 1)
    big[at] = big[at] * (1 - w) + fine * w
    return big


def ground(work):
    """The colour of the ground, 0 to 1, linear."""
    coarse = np.load(work / "mars-rgb.npy")[..., :3].astype(np.float32) / 255
    h, w = coarse.shape[:2]
    a = coarse ** 2.2
    # Viking's mosaic is dark, and its dark plains are far too blue. Measure both against its middle, which is rust.
    a = a / np.median(a[h // 4:3 * h // 4].reshape(-1, 3), 0)
    bright = (a @ np.array([0.5, 0.35, 0.15], np.float32))[..., None]
    rust = np.array([0.205, 0.080, 0.036], np.float32)
    return np.clip(rust * bright ** 0.9 * (a / bright) ** 0.6, 0.01, 0.62)


def fine_ground(work, p, a):
    """The same, with the sharper picture of the canyon where there is one."""
    lat, lon = np.degrees(np.arcsin(np.clip(p[..., 2], -1, 1))), np.degrees(np.arctan2(p[..., 1], p[..., 0]))
    rgb = np.load(work / "valles-rgb.npy", mmap_mode="r")
    v, u = (NORTH - lat) * 128 - 0.5, (lon - WEST) * 128 - 0.5
    inside = (u > 0) & (v > 0) & (u < rgb.shape[1] - 1) & (v < rgb.shape[0] - 1)
    out = np.zeros(p.shape, np.float32)
    for k in range(3):
        from scipy.ndimage import map_coordinates
        band = (np.asarray(rgb[..., k], np.float32) / 255) ** 2.2
        # Only its detail: the mosaic carries the shading of its own day, and that of ours goes on top.
        detail = band / (gaussian_filter(band, 40) + 1e-3)
        out[..., k] = np.where(inside, map_coordinates(detail, [v, u], order=1, mode="nearest"), 1)
    return a * np.clip(1 + (out - 1) * 0.6, 0.5, 1.7)


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "moon-work")
    only = sys.argv[2] if len(sys.argv) > 2 else None
    sun = bake.direction(*SUN)
    dem = None
    colour = ground(work)
    for name, view in VIEWS.items():
        if only and name != only:
            continue
        view = dict(view, size=int(sys.argv[3]) if len(sys.argv) > 3 else view["size"])
        size, t = view["size"], time.time()
        if "lights" not in sys.argv:
            dem = survey(work) if dem is None else dem
            p, inside = bake.points(view, size)
            lon, lat, km = view["eye"]
            km_per_pixel = 4 * np.sin(np.radians(view["cap"]) / 2) * bake.R / size
            lit = bake.light(dem, p, inside, sun, -sun, bake.direction(lon, lat) * (bake.R + km), max(0.7, km_per_pixel * 0.55), np.radians(0.6))
            # Dusty air: some light reaches what the sun does not.
            up = p @ sun
            glow = 0.075 * np.clip((up + 0.10) / 0.35, 0, 1)
            a = np.stack([bake.sample(colour[..., k], p) for k in range(3)], -1)
            if name == "valles":
                a = fine_ground(work, p, a)
            grey = a @ np.array([0.5, 0.35, 0.15], np.float32)
            day = np.where(inside, grey * (lit[..., 0] * np.pi + glow), 0) / 0.95
            print(name, size, f"{km_per_pixel:.2f} km a pixel, {time.time() - t:.0f} s, brightest {np.percentile(day, 99.9):.2f}", flush=True)
            bake.save(f"{name}-day", np.clip(day, 0, 1) ** (1 / bake.CURVE), 84, OUT)
            bake.save(f"{name}-day-small", np.asarray(Image.fromarray(np.float32(np.clip(day, 0, 1))).resize((size // 2, size // 2), Image.BOX)) ** (1 / bake.CURVE), 84, OUT)
            half, _ = bake.points(view, 1024)
            bake.save(f"{name}-relief", (bake.sample(dem, half) - HEIGHTS[0]) / (HEIGHTS[1] - HEIGHTS[0]), 90, OUT)
            step = max(1, size // 512)
            tint = (a / grey[..., None])[step // 2::step, step // 2::step]
            bake.save(f"{name}-tint", np.where(inside[step // 2::step, step // 2::step, None], tint, 1) / 4, 90, OUT)
        deep = [(lon, lat, 260) for lon, lat, *_ in CITIES[:12]]
        bake.save(f"{name}-lights", bake.lights(view, size // 2, sun, CITIES, 110, deep) * (0.6 if name == "mars" else 1), 80, OUT)


if __name__ == "__main__":
    main()
