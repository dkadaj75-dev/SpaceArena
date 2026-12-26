"""The sky over the Conamara map: black, with the Milky Way, and the glare round a small hard sun.

    python tools/moon-kit/europa_sky.py [pixels across]

Writes `content/skyboxes/conamara.webp`, a full panorama. The Milky Way is the menu's (`content/textures/sky`).
What needs more pixels than a panorama has is hung in the sky by the arena itself: Jupiter (`render.skyDisc`), and the
stars, with the sun and the Earth among them (`render.skyStars`, `tools/arena-kit/layout.py`). The sun stands where `SUN` in `tools/arena-kit/conamara.py` puts it. It is five times smaller than from the Earth, and still
far too bright to look at.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, grey_opening, map_coordinates

SUN = np.array([0.9020, 0.3584, -0.2406])
CONTENT = Path(__file__).resolve().parents[2] / "content"
OUT = CONTENT / "skyboxes/conamara.webp"


def linear(image):
    return (np.asarray(image, np.float32) / 255) ** 2.2


def main():
    w = int(sys.argv[1]) if len(sys.argv) > 1 else 2048
    h = w // 2
    lon = (np.arange(w) + 0.5) / w * 2 * np.pi
    lat = (0.5 - (np.arange(h) + 0.5) / h) * np.pi
    c = np.cos(lat)[:, None]
    # The client looks at a panorama from the inside, so it runs the other way round the sky.
    d = np.stack([c * np.cos(lon), np.repeat(np.sin(lat)[:, None], w, 1), -c * np.sin(lon)], -1).astype(np.float32)
    # The band of the Milky Way, from the six pictures of the menu's sky, tipped so that it crosses over Jupiter.
    t = np.radians(38)
    spin = np.array([[np.cos(t), -np.sin(t), 0], [np.sin(t), np.cos(t), 0], [0, 0, 1]])
    q = d @ spin.T
    out = np.zeros((h, w, 3), np.float32)
    big = np.abs(q).argmax(-1)
    faces = {(0, 1): ("px", 2, 1, -1, -1), (0, -1): ("nx", 2, 1, 1, -1), (1, 1): ("py", 0, 2, 1, 1), (1, -1): ("ny", 0, 2, 1, -1), (2, 1): ("pz", 0, 1, 1, -1), (2, -1): ("nz", 0, 1, -1, -1)}
    for (axis, sign), (name, a, b, sa, sb) in faces.items():
        at = (big == axis) & (np.sign(q[..., axis]) == sign)
        # Without the stars in it: they would swim behind the sharp ones.
        face = grey_opening(linear(Image.open(CONTENT / f"textures/sky/milkyway_{name}.webp").convert("RGB")), size=(9, 9, 1))
        m = np.abs(q[at][:, axis])
        u, v = sa * q[at][:, a] / m, sb * q[at][:, b] / m
        n = face.shape[0]
        for k in range(3):
            out[..., k][at] = map_coordinates(face[..., k], [(v + 1) / 2 * n - 0.5, (u + 1) / 2 * n - 0.5], order=1, mode="nearest")
    out = gaussian_filter(out, (1.5, 1.5, 0), mode=("nearest", "wrap", "nearest"))
    out = (out * 0.45 + out.mean(-1, keepdims=True) * 0.55 * np.array([0.98, 1.0, 1.06], np.float32)) * 0.9
    # The sun: a point the camera cannot hold, and what that does in the lens.
    away = np.degrees(np.arccos(np.clip(d @ SUN.astype(np.float32), -1, 1)))
    glare = 30 * np.exp(-(away / 0.30) ** 2) + 1.1 * np.exp(-(away / 0.9)) + 0.07 * np.exp(-away / 3.2) + 0.006 * np.exp(-away / 10)
    out += glare[..., None] * np.array([1.0, 0.955, 0.89], np.float32)
    # Below the horizon, ice, in case any of it shows.
    ice = np.clip(-(d[..., 1] + 0.03) / 0.05, 0, 1)[..., None]
    lit = np.array([0.23, 0.26, 0.29]) * (0.75 + 0.25 * np.clip(-d[..., 1:2] * 2, 0, 1))
    out = out * (1 - ice) + lit * ice
    small = np.clip(out, 0, 1) ** (1 / 2.2)
    small += np.random.default_rng(1610).normal(0, 0.005, small.shape[:2])[..., None]
    im = Image.fromarray(np.uint8(np.clip(small, 0, 1) * 255 + 0.5))
    im.save(OUT, quality=97, method=6)
    print(OUT, im.size, f"{OUT.stat().st_size / 1024:.0f} KiB")


main()
