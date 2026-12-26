"""Jupiter, for the sky over Europa: one face of it, taken by the Hubble Space Telescope.

    python tools/moon-kit/jupiter.py [work-dir]

Hubble's pictures of the planets are in a public bucket and in the public domain. These three were taken within five
minutes on 11 December 2016 through a red, a green and a violet filter. Jupiter turns three degrees in that time, so
each is wrapped round the planet first and only then laid on the others.

It is stored with its north up and lit as it is from Europa in the mission: `PHASE` degrees from the left. The sun of
`europa.py` stands there, and Jupiter never moves in Europa's sky.
"""
import sys
from pathlib import Path

import numpy as np
import requests
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.optimize import least_squares

BUCKET = "https://stpubdata.s3.us-east-1.amazonaws.com/hst/public/id9o/"
RED, GREEN, VIOLET = ("id9o05d3q", 0.0), ("id9o05d5q", 4.17), ("id9o05d4q", 1.95)     # and minutes after the first
TURN = 0.6045                    # degrees a minute
FLAT = 0.9351                    # how much shorter it is from pole to pole
PHASE = 30.0
SIZE = 1024
EDGE = 1.02                      # half the picture's width, in Jupiter's radii
OUT = Path(__file__).resolve().parents[2] / "content/textures/europa"


def picture(work, name):
    """The first extension of a FITS file: Hubble's own cleaned and straightened frame."""
    path = work / f"{name}.fits"
    if not path.exists():
        path.write_bytes(requests.get(f"{BUCKET}{name}/{name}_drz.fits", timeout=300).content)
    raw, at = path.read_bytes(), 0
    while True:
        card, end = {}, False
        while not end:
            for i in range(at, at + 2880, 80):
                line = raw[i:i + 80].decode("latin1")
                end = end or line.startswith("END ")
                if line[8:10] == "= ":
                    card[line[:8].strip()] = line[10:].split("/")[0].strip()
            at += 2880
        if int(card["NAXIS"]) == 2:
            w, h = int(card["NAXIS1"]), int(card["NAXIS2"])
            return np.nan_to_num(np.frombuffer(raw, ">f4", w * h, at).reshape(h, w).astype(np.float32))


def limb(a):
    """Its middle, its radius and the way its north leans, from where its light ends."""
    soft = gaussian_filter(a, 2)
    y, x = np.nonzero(soft > np.percentile(soft, 99) * 0.3)
    cy, cx = y.mean(), x.mean()
    turn = np.linspace(0, 2 * np.pi, 720, endpoint=False)
    r = np.arange(380, 620, 0.5)
    ray = map_coordinates(soft, [cy + np.sin(turn)[:, None] * r, cx + np.cos(turn)[:, None] * r], order=1)
    edge = r[np.argmin(np.diff(ray, axis=1), axis=1)]
    px, py = cx + np.cos(turn) * edge, cy + np.sin(turn) * edge

    def miss(v):
        dx, dy = px - v[0], py - v[1]
        across, along = dx * np.cos(v[3]) + dy * np.sin(v[3]), -dx * np.sin(v[3]) + dy * np.cos(v[3])
        return np.hypot(across, along / FLAT) - v[2]
    best = min((least_squares(miss, [cx, cy, 470, lean], loss="soft_l1") for lean in (-0.9, -0.3, 0.3, 0.9)), key=lambda s: s.cost)
    return best.x


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "europa-work")
    work.mkdir(parents=True, exist_ok=True)
    g = (np.arange(SIZE) + 0.5) / SIZE * 2 - 1
    x, y = np.meshgrid(g * EDGE, -g * EDGE)
    deep = 1 - x ** 2 - (y / FLAT) ** 2
    z = np.sqrt(np.clip(deep, 0, None))
    lon = np.arctan2(x, z)                                   # east of the middle
    ring = np.hypot(x, z)
    bands = []
    where = None
    for name, minutes in (RED, GREEN, VIOLET):
        a = picture(work, name)
        cx, cy, r, lean = limb(a)
        # The same frame for all three: only the middle is measured for each.
        where = where or (r, lean)
        r, lean = where
        print(name, f"middle {cx:.1f} {cy:.1f} radius {r:.1f} lean {np.degrees(lean):.1f}")
        at = lon + np.radians(TURN * minutes)
        px, py = ring * np.sin(at), y
        # North is down in the frame.
        px, py = -px, -py
        u, v = cx + (px * np.cos(lean) - py * np.sin(lean)) * r, cy + (px * np.sin(lean) + py * np.cos(lean)) * r
        full = map_coordinates(a, [v, u], order=3, mode="nearest")
        # Clouds under a haze: darker toward the edge. Taken out here, and put back for the new light.
        mu = np.sqrt(np.clip(1 - (ring * np.sin(at)) ** 2 - (y / FLAT) ** 2, 0.04, 1))
        bands.append(np.where(ring * np.cos(at) > 0, full / mu ** {RED[0]: 0.95, GREEN[0]: 0.92, VIOLET[0]: 0.80}[name], 0))
    colour = np.stack(bands, -1)
    middle = (deep > 0.35)
    colour = colour / np.median(colour[middle], 0) * np.array([0.60, 0.485, 0.335])
    # At the very edge each filter sees a different depth of haze: the colour there is that of the same band further in.
    inner = np.where((z > 0.45)[..., None], colour, np.nan)
    band = np.nan_to_num(np.nanmedian(np.where(np.isnan(inner).all(1, keepdims=True), 0.4, inner), axis=1, keepdims=True), nan=0.4)
    keep = np.clip((z - 0.16) / 0.30, 0, 1)[..., None]
    colour = colour * keep + band * (1 - keep)
    # As the eye would have it with a little help: Jupiter's colours are faint.
    grey = colour.mean(-1, keepdims=True)
    colour = np.clip(grey + (colour - grey) * 1.12, 0, 1.4)
    colour = np.clip(np.median(colour[middle], 0) + (colour - np.median(colour[middle], 0)) * 1.18, 0.02, 1.2)
    sun = np.array([-np.sin(np.radians(PHASE)), 0, np.cos(np.radians(PHASE))])
    n = np.stack([x, y / FLAT ** 2, z], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-9
    lit = np.clip(n @ sun, 0, 1)
    lit = lit ** 0.88 * np.clip(z, 0.02, 1) ** 0.10
    out = colour * lit[..., None]
    cover = np.clip(0.5 + deep / (2 * np.sqrt(np.clip(x ** 2 + (y / FLAT ** 2) ** 2, 0.1, None))) / (2 * EDGE / SIZE), 0, 1)
    rgba = np.dstack([np.clip(out, 0, 1) ** (1 / 2.2), cover])
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.uint8(rgba * 255 + 0.5), "RGBA").save(OUT / "jupiter.webp", quality=88, method=6)
    print("jupiter.webp", f"{(OUT / 'jupiter.webp').stat().st_size / 1024:.0f} KiB")


main()
