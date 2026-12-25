"""Star Piercer yard: needles, ribbed drums and swept fins in white, black and red.

This hull carries its modules at the very tips of its nose and wings, so the fixed half is a slim nacelle
that closes the tip it sits on and looks finished from below too.
"""
import math

from human import lens, ring, ring_z, spoke
from shapes import box, extrude, octagon, pod, shell


def fin(m, path, thick, patch="white", turn=0, at=(0, 0, 0), mirror=False, tip=None):
    """A thin swept blade from (z, height) points, standing up from the body; `turn` rolls it about z."""
    m.add(extrude(path, -thick / 2, thick / 2, "x", taper=0.97), patch, thick * 0.35, at=at, rot=(0, 0, turn), mirror=mirror)


def foot(m, mark, low=False):
    m.group = "base"
    m.lathe([(0, -1.62), (0.10, -1.58), (0.30, -1.20), (0.46, -0.78)], "black", 20, "z", along=True)
    m.lathe([(0.50, -0.80), (0.57, -0.74), (0.57, -0.56), (0.52, -0.52), (0.52, -0.44), (0.60, -0.40), (0.60, -0.20), (0.54, -0.16), (0.54, -0.06), (0.61, -0.02), (0.61, 0.20), (0.55, 0.24), (0.55, 0.32), (0.58, 0.36), (0.58, 0.52), (0.50, 0.58)], "ribs", 24, "z")
    m.lathe([(0.50, 0.55), (0.42, 0.86), (0.27, 1.20), (0.13, 1.44)], "white", 20, "z", along=True)
    m.lathe([(0.13, 1.44), (0.08, 1.54), (0, 1.62)], "black", 16, "z", along=True)
    m.lathe([(0.435, 0.82), (0.45, 0.85), (0.40, 0.93), (0.385, 0.92)], "accent", 20, "z", fine=True)
    m.lathe([(0.545, -0.12), (0.556, -0.11), (0.545, -0.10)], "lights", 24, "z", fine=True)
    top = 0.62 if low else 0.70
    saddle = [(0.30, 0.86), (0.52, 0.42), (0.52, -0.44), (0.24, -1.06), (-0.24, -1.06), (-0.52, -0.44), (-0.52, 0.42), (-0.30, 0.86)]
    m.add(extrude(saddle, 0.20, top - 0.04, taper=(0.80, 0.86)), "white", 0.028)
    m.lathe([(0.47, top - 0.10), (0.47, top + 0.03), (0.42, top + 0.06), (0.36, top + 0.02), (0.36, top - 0.04), (0, top - 0.04)], "heat", 28)
    if mark >= 2:                                   # swept tail fins, one pair more with every mark
        for a in ((118,) if mark == 2 else (118, 62)):
            fin(m, [(-0.50, 0.50), (-0.86, 0.38), (-1.62, 0.84), (-1.46, 0.90)], 0.05, "black" if a > 90 else "white", a, mirror=True)
    if mark >= 3:
        m.add(box(0.05, 0.05, 0.62), "lights", at=(0.505, 0.36, -0.02), rot=(0, 0, -24), mirror=True, fine=True)
    return top


def neck(m, top):
    m.group = "head"
    m.pivot[:] = (0, top + 0.27, 0)
    m.lathe([(0.35, -0.30), (0.35, -0.20), (0.30, -0.15), (0, -0.15)], "ribs", 24)


def housing(m, mark, long=1.0, wide=1.0):
    """A dart: black belly, white back split by a red spine, and a swept dorsal fin."""
    w = 0.36 * wide
    m.add(pod([(-1.02 * long, 0.05, 0.05, 0.05), (-0.74 * long, w * 0.66, 0.17, 0.03), (-0.20, w, 0.25, 0.02), (0.30 * long, w * 0.92, 0.23, 0.02), (0.72 * long, w * 0.56, 0.17, 0.02)], 12, flat=0.35), "black", soft=50)
    m.add(shell([(-0.96 * long, w * 0.30, 0.10, 0.07), (-0.66 * long, w * 0.80, 0.23, 0.04), (-0.18, w * 1.13, 0.31, 0.03), (0.30 * long, w * 1.02, 0.28, 0.03), (0.66 * long, w * 0.62, 0.20, 0.04)], 0.05, 6, 0.10, 168), "white", 0.012, soft=50)
    spine = [(0.62 * long, 0.18), (0.10, 0.315), (-0.40 * long, 0.33), (-0.92 * long, 0.13), (-0.80 * long, 0.10), (0.50 * long, 0.12)]
    m.add(extrude(spine, -0.045, 0.045, "x", taper=0.98), "accent", 0.012, fine=True)
    fin(m, [(-0.10, 0.28), (-0.52, 0.26), (-1.16, 0.70), (-0.98, 0.72)], 0.045)
    if mark >= 2:
        fin(m, [(0.05, 0.26), (-0.50, 0.24), (-1.12, 0.74), (-0.96, 0.78)], 0.045, "black", 78, mirror=True)
    if mark >= 3:
        fin(m, [(0.20, 0.27), (-0.25, 0.25), (-0.78, 0.60), (-0.62, 0.64)], 0.04, "white", 112, mirror=True)
        m.add(box(0.03, 0.035, 0.40), "lights", at=(w * 1.08, 0.09, 0.06), mirror=True, fine=True)
    return w


def needle(m, x, y, start, end, r):
    m.lathe([(r * 2.1, start - 0.08), (r * 2.1, start + 0.05), (r * 1.7, start + 0.08), (r * 1.7, start + 0.14), (r * 2.0, start + 0.17), (r * 2.0, start + 0.27), (r * 1.5, start + 0.31), (r * 1.2, start + 0.50)], "ribs", 14, "z", at=(x, y, 0))
    m.lathe([(r * 1.2, start + 0.48), (r, end - 0.20), (r, end - 0.14), (r * 1.55, end - 0.12), (r * 1.55, end - 0.03), (r * 1.3, end), (r * 0.7, end), (r * 0.7, end - 0.10), (0, end - 0.10)], "heat", 12, "z", at=(x, y, 0), along=True)
    m.muzzle(x, y, end)


def kinetic(m, mark):
    neck(m, foot(m, min(mark, 3)))
    if mark == 4:                                   # a rail gun: two long tines and the charge between them
        housing(m, 2, 1.12, 0.92)
        tine = [(0.45, -0.09), (0.45, 0.10), (1.10, 0.085), (2.62, 0.03), (2.74, -0.01), (2.62, -0.035), (1.10, -0.07)]
        m.add(extrude(tine, 0.055, 0.125, "x", taper=0.98), "white", 0.014, at=(0, 0.03, 0), mirror=True)
        m.add(extrude([(z * 0.98 + 0.02, y * 0.6) for z, y in tine], 0.03, 0.06, "x"), "carbon", at=(0, 0.03, 0), mirror=True)
        for z in (0.80, 1.25, 1.70, 2.15):
            m.lathe([(0.10, z), (0.155 - z * 0.012, z + 0.015), (0.155 - z * 0.012, z + 0.065), (0.10, z + 0.08)], "ribs", 16, "z", at=(0, 0.035, 0), fine=True)
        m.add(box(0.03, 0.045, 1.75, taper=0.6), "GLOW_ORANGE", at=(0, 0.035, 1.45), fine=True, colours=[1.6] * 4 + [0.5] * 4)
        m.muzzle(0, 0.03, 2.74)
        return
    w = housing(m, mark, 1.0 + 0.05 * mark, 0.92 + 0.12 * mark)
    m.lathe([(0, 0.40), (w * 0.62, 0.40), (w * 0.62, 0.62), (w * 0.52, 0.72), (0, 0.72)], "carbon", 18, "z", at=(0, 0.03, 0))
    for x, y, z in {1: [(0, 0.03, 2.00)], 2: [(-0.115, 0.03, 2.06), (0.115, 0.03, 2.06)], 3: [(-0.15, -0.02, 2.02), (0.15, -0.02, 2.02), (0, 0.13, 2.26)]}[mark]:
        needle(m, x, y, 0.72, z, 0.052 if mark > 1 else 0.066)


def snout(m, z, r, tint, x=0.0, y=0.03, petals=3, reach=0.20):
    """Stacked rings closing on a lens, held by swept petals."""
    m.lathe([(0, z - 0.52), (r * 1.55, z - 0.52), (r * 1.62, z - 0.44), (r * 1.40, z - 0.38), (r * 1.40, z - 0.33), (r * 1.55, z - 0.30), (r * 1.50, z - 0.20), (r * 1.26, z - 0.15), (r * 1.26, z - 0.10), (r * 1.36, z - 0.07), (r * 1.28, z + 0.02), (r * 1.05, z + 0.03), (r, z - 0.02)], "ribs", 22, "z", at=(x, y, 0))
    lens(m, x, y, z, r, tint, 20)
    for i in range(petals):
        a = 360 * i / petals + (0 if petals == 3 else 45)
        path = [(z - 0.55, r * 1.42), (z - 0.42, r * 1.95), (z - 0.05, r * 1.85), (z + reach, r * 1.25), (z + reach - 0.05, r * 1.12), (z - 0.10, r * 1.42)]
        m.add(extrude(path, -r * 0.30, r * 0.30, "x", taper=(0.92, 0.92)), "white" if i % 2 == 0 else "black", 0.012, at=(x, y, 0), rot=(0, 0, a))
    m.muzzle(x, y, z + r * 0.25)


def laser(m, mark):
    neck(m, foot(m, min(mark, 3)))
    if mark == 4:
        housing(m, 2, 0.95, 1.12)
        for x, y in ((-0.17, -0.02), (0.17, -0.02), (0, 0.20)):
            m.lathe([(0, 0.30), (0.15, 0.30), (0.15, 0.62), (0.12, 0.68), (0.12, 0.74), (0.145, 0.77), (0.145, 0.86), (0.115, 0.90)], "ribs", 14, "z", at=(x, y, 0))
            lens(m, x, y, 0.90, 0.115, "GLOW_ORANGE", 14)
            m.muzzle(x, y, 0.93)
        return
    housing(m, mark, 0.92 + 0.05 * mark, 0.96 + 0.10 * mark)
    snout(m, 1.02 + 0.05 * mark, (0.15, 0.195, 0.24)[mark - 1], "GLOW_ORANGE", petals=(3, 3, 5)[mark - 1])


def beam(m, mark):
    neck(m, foot(m, mark))
    housing(m, mark, 1.0, 0.90 + 0.08 * mark)
    tip = 1.62 + 0.16 * mark
    m.lathe([(0, 0.42), (0.20, 0.42), (0.20, 0.60), (0.13, 0.70), (0.085, tip - 0.22), (0.05, tip - 0.10)], "carbon", 16, "z", at=(0, 0.03, 0), along=True)
    coils = 2 + mark
    for i in range(coils):
        t = i / (coils - 1)
        z, r = 0.80 + t * (tip - 1.16), 0.215 - 0.09 * t
        m.lathe([(r * 0.55, z), (r, z + 0.01), (r, z + 0.07), (r * 0.55, z + 0.08)], "white" if i % 2 == 0 else "ribs", 18, "z", at=(0, 0.03, 0))
        m.lathe([(r * 0.60, z + 0.085), (r * 0.80, z + 0.10), (r * 0.60, z + 0.125)], "GLOW_BLUE", 18, "z", at=(0, 0.03, 0), colours=[0.4, 1.3, 0.4], fine=True)
    m.lathe([(0.062, tip - 0.14), (0.082, tip - 0.06), (0.05, tip + 0.10), (0, tip + 0.24)], "GLOW_BLUE", 14, "z", at=(0, 0.03, 0), colours=[0.3, 1.1, 1.6, 2], soft=70)
    if mark >= 2:
        for a in (90, -90) if mark == 2 else (90, -90, 0):
            m.add(extrude([(0.55, 0.20), (0.74, 0.34), (1.30, 0.30), (tip - 0.05, 0.13), (1.28, 0.24), (0.76, 0.25)], -0.03, 0.03, "x"), "white", 0.010, at=(0, 0.03, 0), rot=(0, 0, a))
    m.muzzle(0, 0.03, tip + 0.24)


def missile(m, mark):
    """A revolver: the missiles sit in a ribbed drum instead of a box."""
    neck(m, foot(m, min(mark, 3)))
    count, r, ringed = ((3, 0.125, 0.17), (4, 0.125, 0.205), (6, 0.115, 0.26), (1, 0.235, 0.0))[mark - 1]
    big = ringed + r * 1.42
    front, y = 0.66, 0.06 + (big - 0.30) * 0.5
    m.lathe([(0, -1.12), (0.10, -1.08), (big * 0.62, -0.78), (big * 0.92, -0.52)], "black", 20, "z", at=(0, y, 0), along=True)
    m.lathe([(big * 0.94, -0.54), (big * 1.06, -0.50), (big * 1.06, -0.36), (big * 0.96, -0.32), (big * 0.96, -0.24), (big * 1.06, -0.20), (big * 1.06, -0.04), (big * 0.98, 0.0)], "ribs", 24, "z", at=(0, y, 0))
    m.lathe([(big * 0.98, -0.02), (big * 1.03, 0.04), (big * 1.03, front - 0.16)], "white", 24, "z", at=(0, y, 0), along=True)
    m.lathe([(big * 1.045, front - 0.36), (big * 1.05, front - 0.34), (big * 1.05, front - 0.27), (big * 1.045, front - 0.25)], "accent", 24, "z", at=(0, y, 0), fine=True)
    m.lathe([(big * 1.03, front - 0.16), (big * 1.10, front - 0.12), (big * 1.10, front), (big, front + 0.03), (big * 0.93, front), (0, front)], "carbon", 24, "z", at=(0, y, 0))
    for i in range(count):
        a = 2 * math.pi * i / count + (math.pi / 2 if count == 3 else math.pi / 4)
        x, t = ringed * math.cos(a), y + ringed * math.sin(a)
        z = front + (0.02 if count == 1 else 0.06 * (i % 2))
        m.lathe([(r * 1.14, z - 0.05), (r * 1.14, z + 0.02), (r * 1.02, z + 0.02)], "heat", 14, "z", at=(x, t, 0), fine=True)
        m.lathe([(r, z - 0.06), (r, z + r * 0.8), (r * 0.80, z + r * 1.7)], "white", 14, "z", at=(x, t, 0), along=True, soft=60)
        m.lathe([(r * 0.80, z + r * 1.7), (r * 0.45, z + r * 2.4), (0, z + r * 2.9)], "accent", 14, "z", at=(x, t, 0), soft=60)
        m.muzzle(x, t, z + r * 2.9)
    fin(m, [(0.10, big * 0.98), (-0.45, big * 0.95), (-1.06, big + 0.36), (-0.90, big + 0.38)], 0.045, at=(0, y, 0))
    if mark in (2, 3):
        fin(m, [(0.10, big * 0.98), (-0.45, big * 0.95), (-1.00, big + 0.30), (-0.84, big + 0.32)], 0.045, "black", 72, at=(0, y, 0), mirror=True)
    if mark == 3:
        fin(m, [(0.10, big * 0.98), (-0.45, big * 0.95), (-0.90, big + 0.24), (-0.74, big + 0.26)], 0.045, "white", 118, at=(0, y, 0), mirror=True)
    m.add(box(0.30, 0.30, 0.50, taper=0.9), "greeble", 0.02, at=(0, -0.10, -0.05))


def dish(m, tint, rings):
    """The turning half of a field module: a ribbed drum under stacked rings of light."""
    m.group = "head"
    m.lathe([(0.52, -0.04), (0.56, 0.0), (0.56, 0.09), (0.50, 0.13), (0.46, 0.08), (0.30, 0.08), (0.27, 0.13), (0.20, 0.13), (0.18, 0.20), (0.11, 0.23)], "ribs", 30)
    ring(m, 0.38, 0.085, tint, 0.05, 0.035, 30)
    if rings > 1:
        ring(m, 0.60, 0.035, tint, 0.03, 0.03, 30)
    m.lathe([(0.115, 0.22), (0.09, 0.21), (0.08, 0.23), (0.045, 0.40), (0, 0.52)], tint, 14, colours=[0.1, 0.3, 0.9, 1.5, 2], soft=70)


def shield(m, mark):
    top = foot(m, min(mark, 3), low=True)
    m.pivot[:] = (0, top + 0.04, 0)
    dish(m, "GLOW_BLUE", 1 if mark == 1 else 2)
    blades = (3, 4, 6, 3)[mark - 1]
    high = (0.52, 0.60, 0.68, 0.86)[mark - 1]
    for i in range(blades):                         # swept blades close around the light like a flower
        a = 360 * i / blades
        blade = [(0.48, 0.02), (0.66, 0.06), (0.76, 0.24), (0.54, high), (0.47, high - 0.02), (0.60, 0.24)]
        m.add(extrude(blade, -0.085, 0.085, "x", taper=(0.95, 0.95)), "white" if i % 2 == 0 or blades == 3 else "black", 0.016, rot=(0, a, 0))
        m.add(extrude([(0.665, 0.09), (0.735, 0.22), (0.745, 0.215), (0.68, 0.085)], -0.03, 0.03, "x"), "accent", rot=(0, a, 0), at=(0, 0, 0), fine=True)


def repair(m, mark):
    top = foot(m, 2, low=True)
    m.pivot[:] = (0, top + 0.04, 0)
    dish(m, "GLOW_GREEN", 2)
    for i in range(4):                              # four arms bow over the light and make the cross
        arm = [(0.62, 0.02), (0.72, 0.14), (0.62, 0.34), (0.36, 0.45), (0.20, 0.45), (0.20, 0.40), (0.34, 0.39), (0.54, 0.30), (0.60, 0.14)]
        m.add(extrude(arm, -0.075, 0.075, "x", taper=(0.95, 0.94)), "white", 0.014, rot=(0, 90 * i, 0))
        m.add(extrude([(0.24, 0.452), (0.36, 0.452), (0.56, 0.365), (0.56, 0.355)], -0.03, 0.03, "x"), "GLOW_GREEN", rot=(0, 90 * i, 0), fine=True, colours=[1.3])


def slow(m, mark):
    neck(m, foot(m, 2))
    housing(m, 2, 0.95, 1.0)
    m.lathe([(0, 0.40), (0.19, 0.40), (0.19, 0.66), (0.12, 0.74), (0.08, 0.96)], "ribs", 18, "z", at=(0, 0.03, 0))
    for r, z, sides in ((0.44, 0.98, 32), (0.28, 1.20, 26)):    # two hoops around a bare light
        m.lathe([(r - 0.05, z - 0.05), (r, z - 0.08), (r + 0.055, z - 0.04), (r + 0.055, z + 0.04), (r, z + 0.08), (r - 0.05, z + 0.05), (r - 0.05, z - 0.05)], "white" if r > 0.3 else "black", sides, "z", at=(0, 0.03, 0))
        m.lathe([(r - 0.052, z - 0.03), (r - 0.066, z), (r - 0.052, z + 0.03)], "GLOW_CYAN", sides, "z", at=(0, 0.03, 0), colours=[0.5, 1.4, 0.5], fine=True)
        for i in range(3):
            m.add(extrude([(0.52, 0.12), (0.60, 0.19), (z + 0.03, r + 0.03), (z - 0.05, r + 0.03)], -0.035, 0.035, "x"), "black" if r > 0.3 else "white", 0.010, at=(0, 0.03, 0), rot=(0, 0, 120 * i + (60 if r > 0.3 else 0)))
    m.lathe([(0.082, 0.94), (0.12, 1.00), (0.10, 1.12), (0, 1.22)], "GLOW_CYAN", 16, "z", at=(0, 0.03, 0), colours=[0.3, 1.0, 1.6, 2], soft=70)
    m.muzzle(0, 0.03, 1.24)


def empty(m, mark):
    top = foot(m, 1, low=True)
    m.add(extrude(octagon(0.40, 0.40, 0.14), top - 0.06, top + 0.05, taper=0.86), "black", 0.02)
    m.add(box(0.44, 0.02, 0.05), "accent", at=(0, top + 0.055, 0), fine=True)


def engine(m, mark):
    """Round the drum of the hull's own nozzle, whose rim is 1 unit in radius and whose drum is 1.6: a red-lined
    band, then a comb of vanes, then a crown of lances, then a ring floating behind them."""
    m.group, m.round = "base", True
    m.lathe([(1.60, -0.16), (1.70, -0.13), (1.70, -0.03), (1.66, 0.0), (1.66, 0.06), (1.70, 0.09), (1.70, 0.24), (1.60, 0.28)], "ribs", 36, "z")
    m.lathe([(1.703, 0.12), (1.712, 0.135), (1.712, 0.195), (1.703, 0.21)], "accent", 36, "z", fine=True)
    for i in range(3):
        a = 120 * i
        m.add(extrude([(0.34, 1.62), (0.30, 1.76), (-0.10, 1.80), (-0.34, 1.66), (-0.20, 1.60)], -0.13, 0.13, "x", taper=0.8), "white", 0.02, rot=(0, 0, -a))
        m.add(box(0.05, 0.02, 0.18), "lights", at=spoke(1.80, a, 0.02), rot=(0, 0, -a), fine=True)
    if mark == 1:
        m.lathe([(1.16, -0.20), (1.20, -0.30), (1.32, -0.34), (1.52, -0.31), (1.60, -0.22), (1.60, -0.14)], "heat", 36, "z")
        return
    ring_z(m, 1.56, -0.235, 0.035, 1.2)
    if mark == 2:
        m.lathe([(1.10, -0.20), (1.12, -0.56), (1.18, -0.62), (1.30, -0.60), (1.38, -0.50), (1.52, -0.32), (1.52, -0.20)], "heat", 36, "z")
        for i in range(18):                         # a comb of vanes over the hot part
            m.add(extrude([(-0.12, 1.50), (-0.14, 1.66), (-0.30, 1.66), (-0.74, 1.36), (-0.80, 1.22), (-0.56, 1.24)], -0.03, 0.03, "x"), "black", 0.010, rot=(0, 0, -20 * i))
        return
    m.lathe([(1.08, -0.20), (1.06, -0.66), (1.12, -0.74), (1.22, -0.70), (1.34, -0.52), (1.50, -0.32), (1.50, -0.20)], "heat", 36, "z")
    lances = 9
    for i in range(lances):
        a = 360 * i / lances
        lance = [(0.02, 1.58), (-0.10, 1.74), (-0.36, 1.74), (-1.20, 1.34), (-1.72, 1.12), (-1.16, 1.20), (-0.50, 1.42)]
        m.add(extrude(lance, -0.085, 0.085, "x", taper=0.94), "white" if i % 3 else "accent", 0.022, rot=(0, 0, -a))
        m.add(extrude([(-0.10, 1.42), (-0.20, 1.62), (-0.86, 1.30), (-1.06, 1.14), (-0.60, 1.18)], -0.05, 0.05, "x"), "black", 0.012, rot=(0, 0, -a - 180 / lances))
        m.add(box(0.03, 0.03, 0.30), "lights", at=spoke(1.755, a, -0.22), rot=(0, 0, -a), fine=True)
    if mark == 3:
        return
    # A ring with nothing behind it but the lances' tips, lit on the inside.
    m.lathe([(1.22, -1.42), (1.25, -1.50), (1.36, -1.52), (1.42, -1.42), (1.42, -1.22), (1.36, -1.10), (1.25, -1.12), (1.22, -1.20), (1.22, -1.42)], "ribs", 36, "z")
    m.lathe([(1.423, -1.38), (1.434, -1.36), (1.434, -1.28), (1.423, -1.26)], "accent", 36, "z", fine=True)
    ring_z(m, 1.205, -1.31, 0.06, 1.5)
    for i in range(3):                              # swept fins, clear of the wings
        fin(m, [(0.10, 1.66), (-0.30, 1.72), (-1.36, 2.20), (-1.20, 1.92), (-0.62, 1.60)], 0.06, "white", 60 + 120 * i)
