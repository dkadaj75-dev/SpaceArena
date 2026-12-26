"""The sky over the Valles Marineris map: the real canyon, as seen from its floor.

    python tools/moon-kit/canyon.py [work-dir] [pixels across]

Reads what `fetch.py ... mars` brought and writes `content/skyboxes/valles-marineris.webp`, a full panorama. It stands
at the foot of the north wall of Coprates Chasma and looks outwards along every bearing in turn, 330 km far, over the
true heights (MOLA) and the true colours (Viking). The survey has a point every 463 m, so what is smaller than that is
invented: gullies and ledges where the ground is steep, almost nothing where it is flat. Between the eye and the rock
lies Mars's dust, which is what makes seven kilometres of cliff look like it.

The sun stands where `SUN` in `tools/arena-kit/valles.py` puts it.
"""
import sys
import time
from pathlib import Path

import numpy as np
from numba import njit, prange
from PIL import Image
from scipy.ndimage import gaussian_filter

R = 3396.19                                  # km
WEST, NORTH, PPD = -112.0, 30.0, 128         # the corner of the map, and its points per degree
SITE = (-55.50, -14.10)                      # longitude, latitude: on the floor, with a tall wall on either side
EYE = 0.09                                   # km above the ground
SUN = np.array([0.62, 0.40, -0.675])         # east, up, north
OUT = Path(__file__).resolve().parents[2] / "content/skyboxes/valles-marineris.webp"
DUST = 1 / 58.0                              # light lost per km at the floor of the canyon
CLEAR = 0.36                                 # and what the haze of the map in front of it leaves: nothing out here is nearer than that
THICK = 11.0                                 # km in which the dust thins out by a factor e
LOWEST, HIGHEST = -6.0, 62.0                 # degrees above the horizon between which there may be ground


@njit(fastmath=True, inline="always")
def hash2(i, j):
    h = (i * 374761393 + j * 668265263) & 0xFFFFFFFF
    h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((h ^ (h >> 16)) & 0xFFFFFF) / 0xFFFFFF * 2 - 1


@njit(fastmath=True)
def noise(x, y):
    i, j = int(np.floor(x)), int(np.floor(y))
    a, b = x - i, y - j
    a, b = a * a * (3 - 2 * a), b * b * (3 - 2 * b)
    return (hash2(i, j) * (1 - a) + hash2(i + 1, j) * a) * (1 - b) + (hash2(i, j + 1) * (1 - a) + hash2(i + 1, j + 1) * a) * b


@njit(fastmath=True, inline="always")
def bilinear(m, u, v):
    h, w = m.shape
    u, v = min(max(u, 0.0), w - 1.001), min(max(v, 0.0), h - 1.001)
    i, j = int(v), int(u)
    a, b = v - i, u - j
    return (m[i, j] * (1 - b) + m[i, j + 1] * b) * (1 - a) + (m[i + 1, j] * (1 - b) + m[i + 1, j + 1] * b) * a


@njit(fastmath=True)
def ground(dem, steep, x, y, lon, lat, cosl, away):
    """Height in km at x km east and y km north of the site, with what the survey is too coarse to hold."""
    u = (lon + x / (R * cosl) * 57.29578 - WEST) * PPD - 0.5
    v = (NORTH - lat - y / R * 57.29578) * PPD - 0.5
    h, s = bilinear(dem, u, v), bilinear(steep, u, v)
    size, rough = 0.9, 0.0
    # Down to what a pixel can show. Ridges rather than lumps: this is rock that water and landslides have cut.
    for k in range(7):
        if size < away * 0.0012:
            break
        n = noise(x / size + 17.3 * k, y / size - 9.1 * k)
        rough += size * (0.55 - 1.3 * abs(n)) * (1 + 0.28 * k)
        size *= 0.47
    # Both walls run east and west, so what has come down them has cut north and south.
    for wide, deep in ((1.7, 0.30), (0.62, 0.15), (0.21, 0.055)):
        if wide > away * 0.004:
            rough += deep * 3.2 * (0.5 - 1.25 * abs(noise(x / wide + 3.1, y / (wide * 5) + 8.7)))
    # A ledge where a hard layer crops out.
    band = np.sin(h * 21.0 + 2.2 * np.sin(h * 5.3) + 0.6 * noise(x / 3.0, y / 3.0))
    return h + rough * (0.010 + 0.30 * s) + band * 0.045 * s


@njit(parallel=True, fastmath=True)
def look(dem, steep, tint, across, rows, per, lon, lat, eye, sun):
    """For every pixel of the band: the light the rock there returns (3), how far away it is, and its height. Distance 0 is sky."""
    out = np.zeros((rows, across, 5), np.float32)
    cosl = np.cos(np.radians(lat))
    base = bilinear(dem, (lon - WEST) * PPD - 0.5, (NORTH - lat) * PPD - 0.5) + eye
    flat = np.sqrt(sun[0] ** 2 + sun[2] ** 2)
    for c in prange(across):
        a = (c + 0.5) / across * 2 * np.pi
        ex, ny = np.cos(a), np.sin(a)
        row = rows - 1
        d = 0.35
        while d < 330 and row >= 0:
            x, y = ex * d, ny * d
            h = ground(dem, steep, x, y, lon, lat, cosl, d) - d * d / (2 * R)
            up = np.degrees(np.arctan2(h - base, d))
            top = int(np.floor((HIGHEST - up) * per))
            if top <= row:
                # Which way it faces, measured over what one pixel covers.
                e = max(0.02, d * 0.0011)
                hx = (ground(dem, steep, x + e, y, lon, lat, cosl, d) - ground(dem, steep, x - e, y, lon, lat, cosl, d)) / (2 * e)
                hy = (ground(dem, steep, x, y + e, lon, lat, cosl, d) - ground(dem, steep, x, y - e, lon, lat, cosl, d)) / (2 * e)
                n = 1 / np.sqrt(1 + hx * hx + hy * hy)
                facing = (-hx * sun[0] + sun[1] - hy * sun[2]) * n
                lit = 0.0
                if facing > 0:
                    # Is a mountain in the way of the sun?
                    lit, s, high = 1.0, 0.25, h + d * d / (2 * R)
                    while s < 60:
                        px, py = x + sun[0] / flat * s, y + sun[2] / flat * s
                        u = (lon + px / (R * cosl) * 57.29578 - WEST) * PPD - 0.5
                        v = (NORTH - lat - py / R * 57.29578) * PPD - 0.5
                        gap = high + s * sun[1] / flat - bilinear(dem, u, v)
                        lit = min(lit, 0.5 + gap / (0.03 * s + 0.05))
                        if lit <= 0:
                            lit = 0.0
                            break
                        s *= 1.12
                u = (lon + x / (R * cosl) * 57.29578 - WEST) * PPD - 0.5
                v = (NORTH - lat - y / R * 57.29578) * PPD - 0.5
                s = bilinear(steep, u, v)
                high = h + d * d / (2 * R)
                layer = 0.5 + 0.5 * np.sin(high * 34 + 3.0 * np.sin(high * 9.7) + 0.8 * noise(x / 2.0, y / 2.0))
                shade = (1 - s * 0.55 * layer * (0.4 + 0.6 * (0.5 + 0.5 * noise(x / 1.2, high * 7)))) * (1 + 0.16 * noise(x / 0.35, y / 0.35) + 0.12 * noise(x / 0.09, y / 0.09))
                sky = 0.5 + 0.5 * n
                for r in range(max(0, top), row + 1):
                    for k in range(3):
                        ground_ = bilinear(tint[k], u, v) * shade
                        warm = (1.0, 0.86, 0.72)[k]
                        haze = (1.0, 0.70, 0.46)[k]
                        out[r, c, k] = ground_ * (2.9 * max(0.0, facing) * lit * warm + 0.40 * sky * haze + 0.06 * haze)
                    out[r, c, 3] = d
                    out[r, c, 4] = max(0.0, high - base)
                row = top - 1
            d += max(0.006, d * 0.0011)
    return out


def sky(up, away):
    """Light of the dusty air towards `up` radians above the horizon and `away` radians from the sun."""
    low = np.exp(-np.maximum(np.sin(up), 0) / 0.20)[..., None]
    horizon, zenith = np.array([0.62, 0.350, 0.180]), np.array([0.150, 0.080, 0.046])
    base = zenith + (horizon - zenith) * low
    # Dust throws light forwards; close to the sun it is blue that gets through best.
    glow = 0.95 * np.exp(-away / 0.13)[..., None] * np.array([0.80, 0.90, 1.0]) + 0.50 * np.exp(-away / 0.50)[..., None] * np.array([1.0, 0.76, 0.52])
    disc = 5.0 * np.clip((0.0062 - away) / 0.0016, 0, 1)[..., None]
    return base * (0.80 + 0.2 * np.cos(away))[..., None] + glow + disc


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "moon-work")
    across = int(sys.argv[2]) if len(sys.argv) > 2 else 4096
    started = time.time()
    dem = (np.load(work / "valles-dem.npy")[..., 0] / 1000).astype(np.float32)
    gy, gx = np.gradient(dem, 0.463)
    steep = np.clip(gaussian_filter(np.hypot(gx, gy), 1.2) / 0.62, 0, 1).astype(np.float32)
    rgb = np.load(work / "valles-rgb.npy").astype(np.float32) / 255
    # The mosaic holds the shading of its own day: keep its broad colours, and only some of the detail.
    broad = np.stack([gaussian_filter(rgb[..., k], 9) for k in range(3)])
    fine = np.stack([gaussian_filter(rgb[..., k], 0.7) for k in range(3)])
    tint = np.clip(broad + 0.45 * (fine - broad), 0.02, 1) ** 1.6
    rust = np.array([0.255, 0.105, 0.050])
    level = np.median(tint.reshape(3, -1), 1)
    tint = np.clip(0.45 * tint / level[:, None, None] + 0.55, 0.3, 2.2) * rust[:, None, None]
    tint = tint.astype(np.float32)

    fine_ = 2                                             # drawn twice as fine, then shrunk
    w = across * fine_
    per = w / 360
    rows = int((HIGHEST - LOWEST) * per)
    sun = SUN / np.linalg.norm(SUN)
    seen = look(dem, steep, tint, w, rows, per, *SITE, EYE, sun)
    print(f"canyon {w} x {rows}, {time.time() - started:.0f} s, highest ground {HIGHEST - np.argmax(seen[..., 3].any(1)) / per:.0f} degrees", flush=True)

    def air(first, count):
        v = (np.arange(first, first + count) + 0.5) / (w // 2) * np.pi
        a = (np.arange(w) + 0.5) / w * 2 * np.pi
        up = np.pi / 2 - v
        d = np.stack([np.cos(up)[:, None] * np.cos(a), np.repeat(np.sin(up)[:, None], w, 1), np.cos(up)[:, None] * np.sin(a)], -1)
        away = np.arccos(np.clip(d @ sun, -1, 1))
        return sky(np.repeat(up[:, None], w, 1), away)
    top = int((90 - HIGHEST) * per)
    full = np.zeros((w // 2, w, 3), np.float32)
    for first in range(0, w // 2, 512):
        count = min(512, w // 2 - first)
        full[first:first + count] = air(first, count)
    band = full[top:top + rows]
    d, high = seen[..., 3:4], seen[..., 4:5]
    # The dust between: along a sloping line it thins with height.
    mean = np.where(high > 0.05, THICK / np.maximum(high, 0.05) * (1 - np.exp(-high / THICK)), 1)
    through = CLEAR * np.exp(-DUST * d * mean)
    veil = np.minimum(band, 1.6) * np.array([0.92, 0.92, 0.94])
    band[...] = np.where(d > 0, seen[..., :3] * through + veil * (1 - through), band)
    # Below the last of the ground only the map itself is seen; carry its colour on down.
    last = full[top + rows - 1].mean(0)
    full[top + rows:] = full[top + rows - 1] * 0.35 + last * 0.65
    small = full.reshape(w // 2 // fine_, fine_, across, fine_, 3).mean((1, 3))
    small = small * 1.06
    small = small * (1 + small / 6) / (1 + small)          # bright things roll off instead of clipping
    small = small * 1.52
    small = np.clip(small, 0, 1) ** (1 / 2.2)
    small += np.random.default_rng(1).normal(0, 0.0035, small.shape[:2])[..., None]
    im = Image.fromarray(np.uint8(np.clip(small, 0, 1) * 255 + 0.5))
    im.save(OUT, quality=86, method=6)
    print(OUT, im.size, f"{OUT.stat().st_size / 1024:.0f} KiB, {time.time() - started:.0f} s")


main()
