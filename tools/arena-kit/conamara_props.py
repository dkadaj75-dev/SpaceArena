"""What stands on the ice at Conamara. As in `station_props`, everything is in the arena's own coordinates."""
import numpy as np

import conamara as site
import props
import station_props as parts
from mesh import Mesh, place, unit, vec
from rift import disc
from station_props import TAU, lamp_post, mast_light, pipe, radiators, rail_fence, rover, turned
from valles_props import borrowed, flat

ALOFT = 17.0            # height of a repair gate's middle over the ground


def _on(s, off=0.0):
    """A point of the crack's middle `s` units down it, `off` to its left, and the way it runs there."""
    x, z = np.interp(s, site.ALONG, site.CRACK[:, 0]), np.interp(s, site.ALONG, site.CRACK[:, 1])
    k = int(np.clip(np.searchsorted(site.ALONG, s), 1, len(site.CRACK) - 2))
    t = unit(site.CRACK[k + 1] - site.CRACK[k - 1])
    return x - t[1] * off, z + t[0] * off, float(np.arctan2(t[0], t[1]))


GATES = [(x, ALOFT, z, yaw) for x, z, yaw in (_on(112), _on(300, 26), _on(470))]


def gate():
    """Conamara Gate: the head of the shaft, twenty kilometres of ice above the city. Its doors are shut."""
    m = Mesh()
    cx, cz = site.GATE
    y, r = site.LEVEL, site.SHAFT
    c = vec(cx, y, cz)
    at = lambda a, q, v: vec(cx + np.cos(a) * q, y + v, cz + np.sin(a) * q)
    # The collar: two steps up to a rim, and down inside it to the doors.
    turned(m, cx, cz, [(r + 12.0, y - 1.0, "trim"), (r + 11.4, y + 1.6, "deck"), (r + 6.2, y + 1.6, "tech"), (r + 5.4, y + 5.4, "hull"), (r + 3.6, y + 6.6, "steel"), (r + 0.6, y + 6.6, None)], n=40, tile=7)
    m.tube(c + [0, 6.6, 0], c + [0, 4.4, 0], r + 0.6, r, n=40, row="hazard", inside=True, tile=6)
    m.tube(c + [0, 4.4, 0], c + [0, 3.7, 0], r, r, n=40, row="blue", inside=True, repeat=9)
    m.tube(c + [0, 3.7, 0], c + [0, -3.0, 0], r, r, n=40, row="dark", inside=True, tile=6)
    for a in np.linspace(0, TAU, 12, endpoint=False):
        m.lamp(at(a, r - 1.2, 4.0), (-np.cos(a), -0.5, -np.sin(a)), (3, 0.8), "blue", 520)
        m.box(at(a, r + 8.6, 1.6) - [0.5, 0, 0.5], at(a, r + 8.6, 1.6) + [0.5, 1.2, 0.5], side="amber", top="steel", bevel=0.08)
        m.lamp(at(a, r + 9.6, 2.6), (np.cos(a), -0.6, np.sin(a)), 0.7, "amber", 150)
    # Eight leaves that slide in from the sides and overlap.
    for k in range(8):
        a0, a1 = k / 8 * TAU, (k + 1) / 8 * TAU
        v = -2.2 + 0.26 * (k % 2)
        leaf = np.array([at(a0 + 0.012, r - 0.05, v), at((a0 + a1) / 2, r - 0.05, v), at(a1 - 0.012, r - 0.05, v), at((a0 + a1) / 2, 1.1, v + 0.5)])
        m.poly(leaf, "deck" if k % 2 else "tech", vec(0, 1, 0))
        m.tube(at(a0, r - 0.4, v + 0.25), at(a0, 1.2, v + 0.8), 0.22, n=5, row="hazard", seg=8)
    turned(m, cx, cz, [(2.0, y - 2.4, "hazard"), (2.0, y - 1.2, "steel"), (1.2, y - 0.9, None)], n=16)
    m.poly(np.array([at(a, 1.2, -0.9) for a in np.linspace(0, TAU, 12, endpoint=False)]), "red", vec(0, 1, 0))
    # The headframe: four legs that lean in to a crown, and the wheels that carry the cages.
    top = 43.0
    for k in range(4):
        a = k / 4 * TAU + TAU / 8
        d, t = vec(np.cos(a), 0, np.sin(a)), vec(-np.sin(a), 0, np.cos(a))
        prof = [(r + 9.0, 0.6, 2.3), (r + 7.4, 9, 2.0), (r + 2.6, 22, 1.6), (8.4, 34, 1.3), (6.4, top, 1.2)]
        rings = [np.array([c + d * q - t * w + [0, h, 0], c + d * q + t * w + [0, h, 0], c + d * (q - 2.6) + t * w + [0, h, 0], c + d * (q - 2.6) - t * w + [0, h, 0]]) for q, h, w in prof]
        m.loft(rings, rows=["paint", "hull", "hull", "paint"], seg=7)
        for p, q in zip(rings, rings[1:]):
            m.solid_tube(p.mean(0), q.mean(0), 2.1, n=5)
        for (q0, h0, w0), (q1, h1, _) in zip(prof[1:], prof[2:]):       # a strip of light up the outside of each
            m.tube(c + d * (q0 + 0.12) + [0, h0 + 0.8, 0], c + d * (q1 + 0.12) + [0, h1 - 0.8, 0], 0.17, n=4, row="blue", seg=8)
        m.lamp(c + d * (r + 11.5) + [0, 8.6, 0], (-d * 0.2 - [0, 1, 0]), (2.4, 0.8), "white", 760)
        b = a + TAU / 8                                                  # braces between the legs, at two heights
        for h, q in ((22, r + 1.4), (34, 7.2)):
            p0, p1 = at(a, q, h), at(a + TAU / 4, q, h)
            m.tube(p0, p1, 0.55, n=8, row="steel", seg=10)
        m.tube(at(a, r + 1.4, 22), at(a + TAU / 4, 7.2, 34), 0.3, n=6, row="steel", seg=12)
        m.tube(at(a + TAU / 4, r + 1.4, 22), at(a, 7.2, 34), 0.3, n=6, row="steel", seg=12)
        m.box(at(b, r + 8.4, 1.4) - [2.4, 0, 2.4], at(b, r + 8.4, 1.4) + [2.4, 3.6, 2.4], side="tech", top="deck", bevel=0.4)
        m.solid_tube(at(b, r + 8.4, 1.4), at(b, r + 8.4, 5.0), 2.9, n=4)
    turned(m, cx, cz, [(8.4, y + top - 2.6, "steel"), (9.6, y + top - 1.6, "hull"), (9.6, y + top + 1.0, "accent"), (9.0, y + top + 1.6, "deck"), (0.3, y + top + 1.7, None)], n=28, tile=6)
    m.tube(c + [0, top - 2.6, 0], c + [0, top - 2.5, 0], 8.4, 0.2, n=28, row="dark", inside=True)
    for s in (-1, 1):                                                    # winding wheels
        o = c + [s * 3.0, top + 6.0, 0]
        rim = [o + vec(0, np.cos(b) * 4.4, np.sin(b) * 4.4) for b in np.linspace(0, TAU, 20, endpoint=False)]
        for p, q in zip(rim, rim[1:] + rim[:1]):
            m.tube(p, q, 0.34, n=6, row="hull", seg=10)
        for p in rim[::4]:
            m.tube(o, p, 0.14, n=4, row="steel", seg=20)
        m.tube(o - [0.9, 0, 0], o + [0.9, 0, 0], 0.7, n=10, row="accent", caps=("steel", "steel"))
        for z in (-2.6, 2.6):
            m.tube(c + [s * 3.0, top + 1.6, z], o, 0.3, n=6, row="steel", seg=12)
        m.tube(o + [0, 0, 4.4], c + [s * 3.0, -1.6, 4.4], 0.1, n=4, row="steel", seg=30)
        m.tube(o - [0, 0, 4.4], c + [s * 3.0, -1.6, -4.4], 0.1, n=4, row="steel", seg=30)
    m.tube(c + [0, top + 1.6, 0], c + [0, top + 17, 0], 0.2, 0.08, n=5, row="steel")
    m.box(c + [-0.35, top + 17, -0.35], c + [0.35, top + 17.8, 0.35], side="red", top="red", bevel=0)
    m.solid_tube(c + [0, top - 2, 0], c + [0, top + 10, 0], 9.4, 5.0, n=10)
    # Nobody flies in: under the rim it is all one solid.
    m.solid_tube(c - [0, 1, 0], c + [0, 1.6, 0], r + 11.8, n=20)
    m.solid_tube(c + [0, 1.6, 0], c + [0, 6.4, 0], r + 5.4, r + 3.0, n=20)
    # The control room, on the rim toward the pad, all window.
    a = np.arctan2(site.PAD[1] - cz, site.PAD[0] - cx)
    o, d, t = at(a, r + 7.6, 1.6), vec(np.cos(a), 0, np.sin(a)), vec(-np.sin(a), 0, np.cos(a))
    box = lambda v, w, e: np.array([o - t * w - d * (e - 1) + [0, v, 0], o + t * w - d * (e - 1) + [0, v, 0], o + t * w + d * e + [0, v, 0], o - t * w + d * e + [0, v, 0]])
    m.loft([box(0, 4.6, 3.0), box(5.4, 4.2, 2.8), box(6.2, 5.6, 4.0)], "hull", seg=5)
    m.loft([box(6.2, 5.6, 4.0), box(8.4, 6.0, 4.5)], "white", seg=5)
    m.loft([box(8.4, 6.0, 4.5), box(9.4, 5.6, 4.1)], "paint", seg=5)
    m.poly(box(9.4, 5.6, 4.1), "deck", vec(0, 1, 0))
    m.lamp(o + d * 6 + [0, 7.2, 0], d - [0, 0.5, 0], (9, 1.6), "white", 900)
    m.solid_tube(o + d * 0.8, o + d * 0.8 + [0, 9.4, 0], 6.0, n=6)
    return m


def pad():
    """Where the pilot starts from."""
    m = Mesh()
    cx, cz, r = site.PAD
    y = site.LEVEL + 0.8
    disc(m, cx, cz, [(2.6, "deck", 2.6), (3.0, "blue", None), (8.0, "deck", 5.0), (8.6, "steel", None), (13.6, "deck", 5.0), (14.2, "white", None), (18.8, "deck", 4.6), (20.4, "hazard", None), (r, "steel", None)], y, sides=40, height=0.7)
    m.solid_tube((cx, y - 1, cz), (cx, y + 0.7, cz), r + 0.8, r, n=20)
    for k in range(16):
        a = k / 16 * TAU
        x, z = cx + np.cos(a) * (r + 1.4), cz + np.sin(a) * (r + 1.4)
        m.tube((x, y - 0.6, z), (x, y + 1.3, z), 0.35, n=6, row="dark", caps=(None, "blue" if k % 4 else "white"))
        m.lamp((x, y + 1.8, z), (-np.cos(a), -0.35, -np.sin(a)), 0.6, "blue" if k % 4 else "white", 190)
    # Two floodlight arms bent over it, and the fuel line that has just been let go.
    for s in (-1, 1):
        a = 1.75 * s + np.pi
        d = vec(np.cos(a), 0, np.sin(a))
        o = vec(cx, y, cz) + d * (r + 3.5)
        m.box(o - [1.4, 0.8, 1.4], o + [1.4, 1.6, 1.4], side="hazard", top="deck", bevel=0.2)
        p = [o + [0, 1.6, 0], o + [0, 8.5, 0] - d * 0.6, o + [0, 12.0, 0] - d * 3.4]
        for q0, q1 in zip(p, p[1:]):
            m.tube(q0, q1, 0.42, n=8, row="hull", seg=12)
        m.box(p[2] - [1.1, 0.35, 1.1], p[2] + [1.1, 0.35, 1.1], side="dark", top="steel", bottom="white", bevel=0.1)
        m.lamp(p[2] - [0, 0.7, 0], -d * 0.8 - [0, 1, 0], (2.0, 1.6), "white", 2400)
        m.solid_tube(o - [0, 0.8, 0], p[2], 1.2, n=5)
    rover(m, cx - 6, cz + r + 6, 0.5, True)
    return m


def homes():
    """The few people who live above the ice: crews of the shaft and the port."""
    gx, gz = site.GATE
    level = site.LEVEL - 0.6
    m = borrowed(parts.domes, flat(0.6, DOMES=[(x - gx, z - gz, r) for x, z, r in site.HOMES]), gx, level, gz)
    for line, w in site.ROADS:
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
        t = np.gradient(line, axis=0)
        for k, d in enumerate(np.arange(7, s[-1] - 2, 17)):
            i = int(np.searchsorted(s, d))
            out = np.array([t[i][1], -t[i][0]]) / np.linalg.norm(t[i]) * (w / 2 + 2.0) * (1 if k % 2 else -1)
            lamp_post(m, *(line[i] + out), aim=line[i], colour="white" if k % 3 else "amber")
    for x, z, tall, aim, power in ((-300, 34, 22, site.GATE, 5200), (-302, -46, 22, (-318, -76), 4600), (-372, 14, 20, site.GATE, 4600), (-240, -8, 18, (-262, -34), 4200)):
        mast_light(m, x, z, tall, aim, power)
    for x, z, yaw, cargo in ((-303, -12, 1.9, True), (-352, 32, 3.0, False), (-226, -18, 1.2, False), (-332, -34, 0.1, True), (-300, -88, 0.6, False)):
        rover(m, x, z, yaw, cargo)
    for a, b in (((-306, 14), (-300, 26)), ((-288, -58), (-276, -62))):
        rail_fence(m, a, b)
    radiators(m, -404, 14, 0.25, 4)
    return m


def store():
    """What the city sends up and has sent down."""
    m = Mesh()
    sx, sz = site.STORE
    rng = np.random.default_rng(14)
    for x, z, yaw, tall in ((-14, -6, 0.0, 3), (-14, 2, 0.05, 2), (-7, -8, 1.57, 2), (4, -8, 0.02, 3), (12, -7, 0.0, 1), (10, 6, 1.5, 2), (-4, 8, 0.1, 1)):
        c = Mesh()
        for k in range(tall):
            props.container(c, rng.uniform(-0.5, 0.5), k * 3.2, 0, ("hull", "tech")[int(rng.integers(2))], rng.uniform(0, 0.8))
        m.merge(c, place(sx + x, site.LEVEL - 0.05, sz + z, yaw))
    for k in range(4):
        x, z = sx + 20.5, sz - 9 + k * 6.2
        y = site.LEVEL
        m.tube((x, y - 0.4, z), (x, y + 9.4, z), 2.4, n=14, row="hull", tile=8, repeat=1)
        m.tube((x, y + 9.4, z), (x, y + 10.8, z), 2.4, 1.0, n=14, row="paint", caps=(None, "steel"))
        m.tube((x - 2.5, y + 2, z), (x - 2.5, y + 8, z), 0.16, n=4, row="blue", seg=8)
        m.lamp((x - 3.4, y + 5, z), (-1, -0.4, 0), (0.6, 5), "blue", 240)
        m.solid_tube((x, y - 0.4, z), (x, y + 10.4, z), 2.4)
    pipe(m, [(sx + 18, site.LEVEL + 1.4, sz + 12), (sx + 6, site.LEVEL + 1.4, sz + 30), (site.GATE[0] + 13, site.LEVEL + 1.4, site.GATE[1] - 24)], 0.6, tile=8, collars=7)
    return m


def dish():
    x, z = site.DISH
    level = float(site.height(x, z))
    return borrowed(parts.dish, flat(level, DISH=(0.0, 0.0)), x, 0, z)


def lamps():
    """The survey's lights, down the whole length of the crack. The pilot follows them."""
    m = Mesh()
    for k, s in enumerate(np.arange(30, site.ALONG[-1] - 70, 34)):
        side = 1 if k % 2 else -1
        x, z, _ = _on(s, side * 15.5)
        if abs(s - 300) < 40:
            x, z, _ = _on(s, side * 30)
        y = parts.ground(x, z)
        cx, cz, _ = _on(s)
        d = unit(vec(cx - x, 0, cz - z))
        m.box((x - 0.8, y - 0.8, z - 0.8), (x + 0.8, y + 0.8, z + 0.8), side="hazard", top="steel", bevel=0.1)
        m.tube((x, y + 0.8, z), (x, y + 10.5, z), 0.2, 0.14, n=6, row="steel", seg=16)
        m.tube((x, y + 4.0, z), (x, y + 10.0, z), 0.34, n=6, row="amber", seg=6)
        m.lamp(vec(x, y + 7, z) + d * 1.3, d - [0, 0.45, 0], (1.0, 6), "amber", 2300)
        m.solid_tube((x, y - 0.8, z), (x, y + 10.5, z), 0.5, n=5)
    # The survey's hut, in the hall, and what they left there.
    x, z, _ = _on(330, -34)
    y = parts.ground(x, z)
    h = Mesh()
    h.box((-5, 0, -3.2), (5, 4.6, 3.2), side="hull", top="deck", bevel=0.5)
    h.box((-3.4, 1.7, 3.1), (-0.6, 3.2, 3.3), side="amber", front="amber", top="steel", bevel=0)
    h.box((1.2, 0.2, 3.1), (3.2, 3.4, 3.35), side="hazard", front="dark", top="steel", bevel=0.1)
    h.tube((-3.6, 4.6, -1.4), (-3.6, 11, -1.4), 0.1, n=4, row="steel")
    h.lamp((-2, 2.6, 4.4), (0, -0.4, 1), (2.6, 1.2), "amber", 700)
    h.solid_box((-5, -1, -3.2), (5, 4.6, 3.2))
    m.merge(h, place(x, y - 0.3, z, 0.3))
    return m


def rocks():
    """Blocks of ice: off the walls of the crack, and in heaps where two plates have ground together."""
    m = Mesh()
    rng = np.random.default_rng(22)
    spots = []
    while len(spots) < 620:
        x, z = rng.uniform(-430, 430), rng.uniform(-196, 200)
        big = len(spots) < 110
        X, Z = np.array([x]), np.array([z])
        off, s = site.along(X, Z)
        open_ = site.crack(X, Z)[0][0]
        inside = site.rafts(X, Z)[0][0]
        if np.hypot(x - site.PIT[0], z - site.PIT[1]) < site.PIT_R + 6:
            continue
        if open_ < 1:                      # on its floor, against the wall, and never in the way
            if not 0.0 < open_ < 0.12 or off[0] < 13 or rng.random() > 0.8:
                continue
            size = rng.uniform(1.2, 3.0) if big else 0.35 + 0.28 * rng.pareto(2.1)
        else:
            if rng.random() > 0.10 + np.exp(-(inside / 4.0) ** 2):
                continue
            size = rng.uniform(1.8, 5.6) if big else 0.35 + 0.32 * rng.pareto(2.1)
        if size > 5.8 or site.built(X, Z)[0] < size + 2.5 or any(np.hypot(x - a, z - b) < (size + q) * 1.05 for a, b, q in spots[:110]):
            continue
        if any(np.hypot(x - gx, z - gz) < 16 for gx, _, gz, _ in GATES):
            continue
        spots.append((x, z, size))
    for spot in spots:
        parts.boulder(m, rng, *spot, "ICE")
    return m


def pieces():
    """Every piece by name, standing on this ground."""
    kept, parts.st = parts.st, site
    try:
        return {slug: fn() for slug, (fn, _) in PIECES.items()}
    finally:
        parts.st = kept


PIECES = {"gate": (gate, "Conamara Gate"), "homes": (homes, "Surface Quarters"), "store": (store, "Freight Yard"), "pad": (pad, "Launch Pad"), "dish": (dish, "Long-range Antenna"),
          "lamps": (lamps, "Survey Lights"), "rocks": (rocks, "Ice Blocks")}
