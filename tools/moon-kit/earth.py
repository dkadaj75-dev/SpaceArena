"""The Earth in the mission's opening: one real photograph, taken by the GOES-16 weather satellite.

    python tools/moon-kit/earth.py [work-dir]

NOAA keeps every picture of the full disk in a public bucket. The one below was taken at the equinox with the sun in
the west, which is the phase the Earth shows over the Moon in that shot. The satellite sees blue, red and near
infra-red; green is mixed from the three, the usual recipe for this camera.
"""
import sys
from pathlib import Path

import h5py
import numpy as np
import requests
from PIL import Image

BUCKET = "https://noaa-goes16.s3.amazonaws.com/"
HOUR = "ABI-L2-MCMIPF/2023/080/22/"
MINUTE = 20
SIZE = 512
OUT = Path(__file__).resolve().parents[2] / "content/textures/moon"


def main():
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "moon-work")
    work.mkdir(parents=True, exist_ok=True)
    listing = requests.get(f"{BUCKET}?list-type=2&prefix={HOUR}", timeout=60).text
    keys = [part.split("</Key>")[0] for part in listing.split("<Key>")[1:]]
    key = min(keys, key=lambda k: abs(int(k.split("_s")[1][9:11]) - MINUTE))
    raw = work / "earth.nc"
    if not raw.exists():
        raw.write_bytes(requests.get(BUCKET + key, timeout=300).content)
    with h5py.File(raw) as f:
        def band(n):
            d = f[f"CMI_C{n:02d}"]
            v = d[:].astype(np.float32) * d.attrs["scale_factor"][0] + d.attrs["add_offset"][0]
            return np.where(d[:] == d.attrs["_FillValue"][0], 0, v).clip(0, 1.2)
        blue, red, veggie = band(1), band(2), band(3)
    rgb = np.stack([red, 0.45 * red + 0.10 * veggie + 0.45 * blue, blue], -1)
    # The air between: takes some of the haze out of the blue, which the disk is full of.
    rgb = np.clip((rgb - np.array([0.018, 0.028, 0.055])) / (1 - 0.05), 0, None)
    rgb = np.clip(rgb * 1.25, 0, 1) ** (1 / 2.0)
    disk = rgb[:, :, 2] > 0
    rows, cols = np.where(disk.any(1))[0], np.where(disk.any(0))[0]
    print(key, "disk", rows[0], rows[-1], cols[0], cols[-1])
    h, w, _ = rgb.shape
    # The full disk is 10819 of the frame's 11136 half-resolution steps across.
    r = w * 0.5 * 0.9723
    crop = Image.fromarray((rgb * 255).astype(np.uint8)).crop((int(w / 2 - r * 1.04), int(h / 2 - r * 1.04), int(w / 2 + r * 1.04), int(h / 2 + r * 1.04)))
    OUT.mkdir(parents=True, exist_ok=True)
    crop.resize((SIZE, SIZE), Image.LANCZOS).save(OUT / "earth.webp", quality=88, method=6)


main()
