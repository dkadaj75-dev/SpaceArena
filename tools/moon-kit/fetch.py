"""Fetch the surveys that `bake.py`, `mars.py` and `europa.py` work from, shrunk while they stream past. Nothing big is kept on disk.

    python fetch.py [work-dir] [moon|mars|europa|<name of a survey>]

The mosaics are the ones the US Geological Survey publishes, and are in the public domain. The Moon: heights by NASA's
Lunar Reconnaissance Orbiter (LOLA), brightness and colour by Clementine; 28 GB, of which this reads 9. Mars: heights by
Mars Global Surveyor (MOLA), colour by the Viking orbiters; 16 GB, of which this reads 3, most of it around Valles
Marineris. Europa: the map of the whole moon from Voyager and Galileo pictures, and three of Galileo's passes over the ice
round Conamara; 230 MB, and small enough to be kept as they are. Run it again to carry on from where it stopped.
"""
import struct
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests

MOSAICS = "https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/"
TYPES = {3: "H", 4: "I", 16: "Q"}
MOON = {
    # What each is saved as, its bands, how many pixels become one, and how many of those rows are read.
    "heights": dict(file="Lunar_LRO_LOLA_Global_LDEM_118m_Mar2014.tif", save="dem", dtype="i2", bands=(0,), shrink=4, rows=4),
    "brightness": dict(file="Lunar_Clementine_UVVIS_750nm_Global_Mosaic_118m_v2.tif", save="clem", dtype="u1", bands=(0,), shrink=6, rows=3),
    "colour": dict(file="Lunar_Clementine_UVVIS_WarpMosaic_5Bands_200m.tif", save="bands", dtype="i2", bands=(0, 1), shrink=40, rows=1),
}
VALLES = (-112, -45, -12, 30)    # the part of Mars that is kept sharp: west, south, east, north
MARS = {
    "mars-heights": dict(file="Mars_MGS_MOLA_DEM_mosaic_global_463m.tif", save="mars-dem", dtype="i2", bands=(0,), shrink=8, rows=2),
    "mars-colour": dict(file="Mars_Viking_ClrMosaic_global_925m.tif", save="mars-rgb", dtype="u1", bands=(0, 1, 2), shrink=4, rows=2),
    "valles-heights": dict(file="Mars_MGS_MOLA_DEM_mosaic_global_463m.tif", save="valles-dem", dtype="i2", bands=(0,), shrink=1, rows=1, window=VALLES),
    "valles-colour": dict(file="Mars_Viking_MDIM21_ClrMosaic_global_232m.tif", save="valles-rgb", dtype="u1", bands=(0, 1, 2), shrink=2, rows=1, window=VALLES),
}
SURVEYS = MOON | MARS
STRIPS = "https://astrogeo-ard.s3.us-west-2.amazonaws.com/jupiter/europa/galileo_voyager/usgs_controlled_mosaics/"
EUROPA = {"europa-global.tif": MOSAICS + "Europa_Voyager_GalileoSSI_global_mosaic_500m.tif"} | {
    f"{name}.{kind}": f"{STRIPS}{name}/{name}_GalileoSSI_Equi.{label}"
    for name in ("12ESDKLNCL01", "E6ESDRKLIN01", "E6ESBRTPLN01") for kind, label in (("tif", "tif"), ("lbl", "isis.lbl"))}
NOTHING = -32768


def read(session, url, start, length):
    for attempt in range(5):
        try:
            answer = session.get(url, headers={"Range": f"bytes={start}-{start + length - 1}"}, timeout=60)
            if answer.status_code == 206 and len(answer.content) == length:
                return answer.content
        except requests.RequestException:
            pass
        time.sleep(2 ** attempt)
    raise RuntimeError(f"could not read {url} at {start}")


def layout(url):
    """Width, height and where the first pixel is, from a TIFF's own header. These are not compressed, and are in one piece."""
    session = requests.Session()
    head = read(session, url, 0, 16)
    e = "<" if head[:2] == b"II" else ">"
    big = struct.unpack(e + "H", head[2:4])[0] == 43
    at = struct.unpack(e + "Q", head[8:16])[0] if big else struct.unpack(e + "I", head[4:8])[0]
    count = struct.unpack(e + ("Q" if big else "H"), read(session, url, at, 8 if big else 2))[0]
    at, each, wide = (at + 8, 20, 8) if big else (at + 2, 12, 4)
    table = read(session, url, at, count * each)
    tags = {}
    for i in range(count):
        entry = table[i * each:(i + 1) * each]
        tag, kind, n = struct.unpack(e + ("HHQ" if big else "HHI"), entry[:each - wide])
        if kind not in TYPES:
            continue
        size = struct.calcsize(TYPES[kind])
        value = entry[each - wide:]
        if n * size > wide:
            value = read(session, url, struct.unpack(e + ("Q" if big else "I"), value)[0], size)
        tags[tag] = struct.unpack(e + TYPES[kind], value[:size])[0]
    assert tags.get(259, 1) == 1, "compressed"
    return e, tags[256], tags[257], tags[273], tags.get(284, 1)


def fetch(work, file, save, dtype, bands, shrink, rows, window=None):
    url = MOSAICS + file
    e, width, height, first, planar = layout(url)
    assert len(bands) == 1 or planar == 2, "bands are not one after the other"
    kind = np.dtype(dtype).newbyteorder(e)
    row = width * kind.itemsize
    left, top, wide, high = 0, 0, width, height
    if window:
        assert rows == 1, "part of a map is read a row at a time"
        west, south, east, north = window
        left, wide = round((west + 180) / 360 * width), round((east - west) / 360 * width)
        top, high = round((90 - north) / 180 * height), round((north - south) / 180 * height)
    out = work / f"{save}.npy"
    shape = (high // shrink, wide // shrink, len(bands))
    result = np.load(out) if out.exists() else np.full(shape, np.nan, np.float32)
    todo = [(j, b) for j in range(shape[0]) for b in range(len(bands)) if np.isnan(result[j, 0, b])]
    mine = threading.local()

    def job(each):
        j, b = each
        if not hasattr(mine, "session"):
            mine.session = requests.Session()
        start = first + (bands[b] * height + top + j * shrink) * row + left * kind.itemsize
        raw = np.frombuffer(read(mine.session, url, start, rows * wide * kind.itemsize), kind).reshape(rows, wide)
        x = raw[:, :shape[1] * shrink].astype(np.float32).reshape(rows, shape[1], shrink)
        there = x != NOTHING if dtype == "i2" else np.ones(x.shape, bool)
        result[j, :, b] = np.where(there, x, 0).sum((0, 2)) / np.maximum(there.sum((0, 2)), 1)
    started = time.time()
    try:
        with ThreadPoolExecutor(16) as pool:
            list(pool.map(job, todo))
    finally:
        np.save(out, result)
    print(out, shape, f"{time.time() - started:.0f} s", flush=True)


def whole(work, save, url):
    """A file as it is. Half of one is never left under its own name."""
    if (work / save).exists():
        return
    part = work / f"{save}.part"
    with requests.get(url, stream=True, timeout=60) as answer, part.open("wb") as out:
        answer.raise_for_status()
        for chunk in answer.iter_content(1 << 20):
            out.write(chunk)
    part.rename(work / save)
    print(work / save, flush=True)


if __name__ == "__main__":
    work = Path(sys.argv[1] if len(sys.argv) > 1 else "moon-work")
    work.mkdir(parents=True, exist_ok=True)
    asked = sys.argv[2:] or ["moon"]
    for name in [n for a in asked for n in {"moon": MOON, "mars": MARS, "europa": EUROPA}.get(a, [a])]:
        if name in EUROPA:
            whole(work, name, EUROPA[name])
        else:
            fetch(work, **SURVEYS[name])
