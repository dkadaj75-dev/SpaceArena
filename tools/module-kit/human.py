"""Aurora shipyard: bolted white armour over dark machinery. The H-7's versions are the heavier build."""
import math

from shapes import box, extrude, octagon, petals


def quarter(poly):
    """A corner piece and its three mirror images."""
    return [[(x * a, z * b) for x, z in poly] for a, b in ((1, 1), (-1, 1), (-1, -1), (1, -1))]


def foot(m, mark, low=False):
    """The fixed half: a sunk plinth, four corner plates and the socket ring the head turns in."""
    heavy = m.style["heavy"]
    m.group = "base"
    top = 0.17 if low else 0.23 + 0.05 * heavy
    m.add(extrude(octagon(0.97, 0.97, 0.36), -0.5, 0.06, taper=0.96), "panel", 0.02)
    notch = [(0.79 * math.cos(math.radians(a)), 0.79 * math.sin(math.radians(a))) for a in (12, 32, 45, 58, 78)]
    plate = [(1.0, 0.17), (1.0, 0.60), (0.60, 1.0), (0.17, 1.0), *notch[::-1]]
    for i, c in enumerate(quarter(plate)):
        m.add(extrude(c, -0.12, top, taper=0.93), "white", 0.035)
        if mark >= 2:
            upper = [(0.93, 0.30), (0.93, 0.57), (0.57, 0.93), (0.30, 0.93), (0.52, 0.66), (0.66, 0.52)]
            m.add(extrude(quarter(upper)[i], top - 0.02, top + 0.075 + 0.03 * heavy, taper=0.88), "grey" if mark < 3 else "white", 0.022, fine=True)
    # What shows in the gaps between the plates.
    for a in range(4):
        m.add(box(0.26, 0.13, 0.20), "greeble", 0.012, at=(math.sin(a * math.pi / 2) * 0.88, 0.08, math.cos(a * math.pi / 2) * 0.88), rot=(0, a * 90, 0), fine=True)
        m.add(box(0.16, 0.035, 0.03), "lights", at=(math.sin(a * math.pi / 2) * 0.985, 0.10, math.cos(a * math.pi / 2) * 0.985), rot=(0, a * 90, 0), fine=True)
    if mark >= 3:
        for a in range(4):
            r = math.radians(45 + a * 90)
            m.add(box(0.30, 0.05, 0.03), "lights", at=(math.sin(r) * 1.135, top * 0.45, math.cos(r) * 1.135), rot=(0, 45 + a * 90, 0), fine=True)
    m.lathe([(0.80, 0.02), (0.80, top + 0.02), (0.75, top + 0.07), (0.64, top + 0.07), (0.60, top + 0.02), (0.60, 0.10), (0, 0.10)], "ribs", 32)
    return top


def neck(m, top):
    """The turntable under every aiming head. The pivot sits where the gun tilts."""
    m.group = "head"
    m.pivot[:] = (0, top + 0.36, 0)
    m.lathe([(0.56, -0.40), (0.56, -0.27), (0.50, -0.22), (0, -0.22)], "heat", 28)
    m.add(box(0.30, 0.34, 0.62, taper=0.9), "greeble", 0.02, at=(0, -0.12, -0.05))


def armour(m, mark, length=1.0, wide=1.0, nose=0.62):
    """The housing: a dark core, two cheeks and a roof plate with a stepped second layer from mark 2."""
    heavy = m.style["heavy"]
    w = wide * (1 + 0.10 * heavy)
    m.add(box(0.66 * w, 0.46, 1.10 * length, taper=0.94, cut=0.07), "panel", 0.02, at=(0, 0.03, -0.12 * length))
    cheek = [(nose * length, -0.12), (nose * length + 0.06, 0.04), (0.42 * length, 0.25), (-0.52 * length, 0.25), (-0.80 * length, 0.06), (-0.70 * length, -0.20), (0.10, -0.24)]
    m.add(extrude(cheek, 0.33 * w, 0.52 * w, "x", taper=(0.90, 0.80)), "white", 0.035, mirror=True)
    roof = [(0.20 * w, nose * length), (0.36 * w, 0.30 * length), (0.36 * w, -0.44 * length), (0.22 * w, -0.78 * length), (-0.22 * w, -0.78 * length), (-0.36 * w, -0.44 * length), (-0.36 * w, 0.30 * length), (-0.20 * w, nose * length)]
    m.add(extrude(roof, 0.24, 0.35, taper=(0.86, 0.92)), "white", 0.03)
    if mark >= 2:
        plate = [(x * 0.66, z * 0.62 - 0.12) for x, z in roof]
        m.add(extrude(plate, 0.34, 0.42, taper=(0.86, 0.92)), "grey", 0.02, fine=True)
        m.add(box(0.07, 0.26, 0.62 * length), "ribs", 0.01, at=(0.57 * w, 0.02, -0.22), mirror=True, fine=True)
    if mark >= 3 or heavy:
        guard = [(0.34 * length, -0.20), (0.44 * length, 0.02), (0.22 * length, 0.18), (-0.40 * length, 0.18), (-0.56 * length, -0.02), (-0.44 * length, -0.20)]
        m.add(extrude(guard, 0.55 * w, 0.67 * w, "x", taper=(0.86, 0.76)), "white", 0.03, mirror=True)
        m.add(box(0.02, 0.045, 0.22), "lights", at=(0.68 * w, 0.0, -0.05), mirror=True, fine=True)
    badge(m, (0.67 if mark >= 3 or heavy else 0.51) * w, 0.0, -0.30 * length)
    m.add(box(0.13, 0.11, 0.22), "carbon", 0.015, at=(0.24 * w, 0.40, 0.12), fine=True)
    m.lathe([(0.045, 0), (0.03, 0.012), (0, 0.02)], "GLOW_BLUE", 10, "z", at=(0.24 * w, 0.40, 0.23), fine=True, colours=[0.4, 1, 1.7])
    m.add(box(0.44, 0.20, 0.20), "greeble", 0.02, at=(0, 0.04, -0.72 * length))
    return w


def badge(m, x, y, z):
    """The shipyard's mark: a dark plate with a lit chevron, on both flanks."""
    m.add(extrude(octagon(0.115, 0.115, 0.05), 0, 0.03, "x", taper=0.88), "carbon", 0.008, at=(x, y, z), mirror=True, fine=True)
    mark = [(0.055, 0.0), (-0.015, 0.068), (-0.050, 0.068), (0.010, 0.0), (-0.050, -0.068), (-0.015, -0.068)]
    m.add(extrude(mark, 0.026, 0.034, "x"), "GLOW_CYAN", at=(x, y, z), mirror=True, fine=True, colours=[1.2])


def barrel(m, x, y, start, end, r):
    """Sleeve, tube and brake."""
    m.lathe([(0, start - 0.06), (r * 1.9, start - 0.06), (r * 1.9, start + 0.24), (r * 1.55, start + 0.29), (r * 1.55, start + 0.44), (r, start + 0.47)], "ribs", 16, "z", at=(x, y, 0), along=True)
    m.lathe([(r, start + 0.40), (r, end - 0.22)], "heat", 14, "z", at=(x, y, 0), along=True)
    m.lathe([(r, end - 0.24), (r * 1.6, end - 0.20), (r * 1.6, end - 0.12), (r * 1.2, end - 0.11), (r * 1.2, end - 0.09), (r * 1.6, end - 0.08), (r * 1.6, end - 0.01), (r * 1.45, end), (r * 0.8, end), (r * 0.75, end - 0.12), (0, end - 0.12)], "panel", 14, "z", at=(x, y, 0), along=True)
    m.muzzle(x, y, end)


def kinetic(m, mark):
    heavy = m.style["heavy"]
    long = mark == 4
    neck(m, foot(m, min(mark, 3)))
    w = armour(m, 2 if long else mark, 1.12 if long else 1.0 + 0.06 * (mark - 1), 0.92 if long else 1.0 + 0.10 * (mark - 1), 0.60)
    r = 0.075 + 0.012 * heavy
    front = 0.56
    if mark == 1:
        m.add(box(0.42, 0.34, 0.24, taper=0.86, cut=0.06), "panel", 0.02, at=(0, 0.02, front))
        barrel(m, 0, 0.02, front + 0.12, 2.02, r * 1.15)
    elif mark == 2:
        m.add(box(0.62, 0.32, 0.26, taper=0.88, cut=0.06), "panel", 0.02, at=(0, 0.02, front))
        for x in (-0.17, 0.17):
            barrel(m, x, 0.02, front + 0.12, 2.12, r * 1.1)
        m.add(box(0.16, 0.12, 0.42), "white", 0.02, at=(0, 0.06, front + 0.26))
    elif mark == 3:
        m.add(box(0.74, 0.44, 0.28, taper=0.88, cut=0.09), "panel", 0.02, at=(0, 0.04, front + 0.02))
        for x, y, z in ((-0.22, -0.06, 2.10), (0.22, -0.06, 2.10), (0, 0.14, 2.34)):
            barrel(m, x, y, front + 0.14, z, r * 1.12)
        m.add(extrude([(-0.13, 0.0), (0.13, 0.0), (0.07, 0.62), (-0.07, 0.62)], 0.28, 0.34, taper=0.8), "white", 0.02, at=(0, 0, front + 0.02))
    else:
        m.add(box(0.44, 0.36, 0.34, taper=0.86, cut=0.07), "panel", 0.02, at=(0, 0.02, front + 0.04))
        barrel(m, 0, 0.02, front + 0.22, 2.95, r * 1.2)
        for z in (1.15, 1.62):
            m.lathe([(r * 1.2, z), (r * 1.75, z + 0.02), (r * 1.75, z + 0.10), (r * 1.2, z + 0.12)], "panel", 14, "z", at=(0, 0.02, 0), fine=True)
        m.add(extrude([(0.62, -0.10), (1.75, -0.055), (1.75, -0.02), (0.62, 0.02)], -0.05, 0.05, "x"), "white", 0.012, at=(0, -0.07, 0.1))
    # Ammunition: a drum per barrel pair, fed from behind.
    drums = (0.34 * w,) if mark in (1, 4) else (0.34 * w, -0.34 * w)
    for x in drums:
        m.lathe([(0, -0.14), (0.17, -0.14), (0.19, -0.12), (0.19, 0.12), (0.17, 0.14), (0, 0.14)], "ribs", 18, "x", at=(x, 0.06, -0.74), fine=True)


def collar(m, x, y, z, r, tint, deep=0.30, fine=False):
    """A lens in its round housing, looking forward."""
    sides = 26 if r > 0.16 else 14
    m.lathe([(0, z - deep), (r * 0.92, z - deep), (r * 1.12, z - deep * 0.55), (r * 1.30, z - deep * 0.30), (r * 1.30, z + 0.02), (r * 1.22, z + 0.06), (r * 1.06, z + 0.06), (r * 1.0, z - 0.01)], "panel", sides, "z", at=(x, y, 0), fine=fine)
    if r > 0.16:
        m.lathe([(r * 1.30, z - deep * 0.26), (r * 1.38, z - deep * 0.20), (r * 1.38, z - 0.04), (r * 1.30, z - 0.02)], "white", sides, "z", at=(x, y, 0), fine=True)
    lens(m, x, y, z, r, tint, sides, fine)
    m.muzzle(x, y, z + r * 0.25)


def lens(m, x, y, z, r, tint, sides=24, fine=False):
    """Glass over a hot core: a dark rim, a bright ring, and light that gathers in the middle."""
    m.lathe([(r * 1.02, z - 0.02), (r * 0.90, z - 0.04), (r * 0.84, z - 0.02), (r * 0.70, z + r * 0.05), (r * 0.45, z + r * 0.15), (r * 0.20, z + r * 0.21), (0, z + r * 0.23)], tint, sides, "z", at=(x, y, 0), colours=[0.03, 0.14, 0.85, 0.42, 0.95, 1.7, 2], fine=fine, soft=60)


def laser(m, mark):
    neck(m, foot(m, min(mark, 3)))
    if mark == 4:                                   # burst: three small lenses in a triangle
        armour(m, 2, 0.92, 1.05, 0.56)
        m.add(box(0.80, 0.56, 0.30, taper=0.94, cut=0.14), "white", 0.03, at=(0, 0.05, 0.56))
        for x, y in ((-0.21, -0.07), (0.21, -0.07), (0, 0.21)):
            collar(m, x, y, 0.84, 0.135, "GLOW_ORANGE", 0.24)
        return
    r = (0.19, 0.245, 0.30)[mark - 1]
    w = armour(m, mark, 0.92 + 0.05 * mark, 0.98 + 0.08 * (mark - 1), 0.54)
    m.add(box(r * 2.5, r * 2.35, 0.26, taper=0.96, cut=r * 0.62), "panel", 0.02, at=(0, 0.04, 0.60))
    collar(m, 0, 0.04, 0.92, r, "GLOW_ORANGE", 0.32)
    if mark >= 2:                                   # cooling fins down both sides
        for z in (-0.50, -0.36, -0.22):
            m.add(box(0.12, 0.30, 0.05), "heat", 0.008, at=(0.60 * w, 0.06, z), mirror=True, fine=True)
        brow = [(-r * 1.1, 0.50), (r * 1.1, 0.50), (r * 0.8, 1.0), (-r * 0.8, 1.0)]
        m.add(extrude(brow, 0.05 + r * 1.36, 0.12 + r * 1.36, taper=0.9), "white", 0.02)
    if mark >= 3:
        for x in (-1, 1):
            m.add(box(0.20, 0.22, 0.52, cut=0.05), "white", 0.025, at=(x * 0.56, -0.05, 0.42))
            collar(m, x * 0.56, -0.05, 0.76, 0.075, "GLOW_ORANGE", 0.12, fine=True)


def beam(m, mark):
    neck(m, foot(m, mark))
    armour(m, mark, 1.0, 0.86 + 0.06 * mark, 0.50)
    r = 0.12 + 0.028 * mark
    tip = 1.42 + 0.10 * mark
    m.lathe([(0, 0.42), (r * 1.75, 0.42), (r * 1.75, 0.62), (r * 1.25, 0.70), (r * 1.10, tip - 0.10), (r * 0.9, tip - 0.06)], "carbon", 20, "z", at=(0, 0.04, 0), along=True)
    for i in range(2 + mark):                       # focusing coils
        z = 0.78 + i * (tip - 0.98) / (1 + mark)
        m.lathe([(r * 1.1, z), (r * 1.62, z + 0.015), (r * 1.62, z + 0.075), (r * 1.1, z + 0.09)], "ribs", 20, "z", at=(0, 0.04, 0), fine=i % 2 == 1)
        m.lathe([(r * 1.2, z + 0.095), (r * 1.32, z + 0.11), (r * 1.2, z + 0.125)], "GLOW_BLUE", 20, "z", at=(0, 0.04, 0), colours=[0.5, 1.2, 0.5], fine=True)
    prongs = (2, 3, 4)[mark - 1]
    for i in range(prongs):                         # the claws that hold the beam
        a = 90 + 360 * i / prongs if prongs != 2 else 180 * i
        c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
        arm = [(0.66, r * 1.35), (0.80, r * 2.05), (tip - 0.10, r * 1.95), (tip + 0.34, r * 0.95), (tip + 0.30, r * 0.72), (tip - 0.05, r * 1.28), (0.80, r * 1.40)]
        m.add(extrude(arm, -0.055, 0.055, "x", taper=0.94), "white", 0.018, at=(0, 0.04, 0), rot=(0, 0, a - 90))
        m.add(box(0.06, 0.025, 0.36), "lights", at=(c * r * 2.05, 0.04 + s * r * 2.05, 1.05), rot=(0, 0, a - 90), fine=True)
    m.lathe([(r * 1.0, tip - 0.12), (r * 0.88, tip - 0.02), (r * 0.66, tip + 0.07), (r * 0.34, tip + 0.13), (0, tip + 0.15)], "GLOW_BLUE", 18, "z", at=(0, 0.04, 0), colours=[0.25, 0.7, 1.05, 1.6, 2], soft=60)
    m.muzzle(0, 0.04, tip + 0.10)
    if mark >= 2:
        m.lathe([(0, -0.62), (0.11, -0.62), (0.13, -0.58), (0.13, 0.10), (0.11, 0.14), (0, 0.14)], "heat", 14, "z", at=(0.60, -0.02, 0), mirror=True, along=True, fine=True)


def rocket(m, x, y, z, r, tail=-0.6):
    """One missile nose showing out of its tube."""
    sides = 18 if r > 0.2 else 12
    m.lathe([(r, z - 0.30), (r, z + r * 0.55)], "white", sides, "z", at=(x, y, 0), along=True, soft=60)
    m.lathe([(r * 1.03, z + r * 0.15), (r * 1.03, z + r * 0.42)], "accent", sides, "z", at=(x, y, 0), fine=True)
    m.lathe([(r, z + r * 0.55), (r * 0.90, z + r * 1.15), (r * 0.74, z + r * 1.6)], "white", sides, "z", at=(x, y, 0), along=True, soft=60)
    m.lathe([(r * 0.74, z + r * 1.6), (r * 0.44, z + r * 2.1), (0, z + r * 2.45)], "carbon", sides, "z", at=(x, y, 0), soft=60)
    m.muzzle(x, y, z + r * 2.45)


def missile(m, mark):
    neck(m, foot(m, min(mark, 3)))
    heavy = m.style["heavy"]
    cols, rows, r = ((2, 1, 0.155), (2, 2, 0.135), (3, 2, 0.13), (1, 1, 0.27))[mark - 1]
    pitch = r * 2.45
    w, h = cols * pitch + 0.18, rows * pitch + 0.18
    long, y, front = 1.55 + 0.12 * mark, 0.06 + (h - 0.5) * 0.35, 0.78
    back = front - long
    m.add(extrude(octagon(w / 2, h / 2, 0.11), back + 0.12, front - 0.10, "z"), "white", 0.028, at=(0, y, 0))
    m.add(extrude(octagon(w / 2 + 0.035, h / 2 + 0.035, 0.13), front - 0.16, front, "z"), "grey", 0.022, at=(0, y, 0))
    m.add(extrude(octagon(w / 2 - 0.05, h / 2 - 0.05, 0.10), front - 0.05, front + 0.012, "z"), "carbon", at=(0, y, 0))
    m.add(extrude(octagon(w / 2 + 0.03, h / 2 + 0.03, 0.12), back + 0.36, back + 0.52, "z"), "panel", 0.02, at=(0, y, 0), fine=True)
    m.add(extrude(octagon(w / 2 - 0.06, h / 2 - 0.06, 0.10), back, back + 0.14, "z"), "greeble", 0.02, at=(0, y, 0))
    for i in range(cols):
        for j in range(rows):
            x, t = (i - (cols - 1) / 2) * pitch, y + (j - (rows - 1) / 2) * pitch
            m.lathe([(r * 1.16, front + 0.01), (r * 1.20, front + 0.045), (r * 1.06, front + 0.045), (r * 1.04, front - 0.02)], "heat", 16, "z", at=(x, t, 0), fine=True)
            rocket(m, x, t, front + (0.10 if (i + j) % 2 == 0 else 0.03) + (0.14 if mark == 4 else 0), r)
    roof = [(w * 0.34, 0.40), (w * 0.40, -0.10), (w * 0.26, -0.56), (-w * 0.26, -0.56), (-w * 0.40, -0.10), (-w * 0.34, 0.40)]
    m.add(extrude(roof, y + h / 2 - 0.01, y + h / 2 + 0.07, taper=0.88), "white" if mark == 1 else "grey", 0.02)
    m.add(box(w * 0.5, 0.012, 0.07), "hazard", at=(0, y + h / 2 + 0.008, 0.52), fine=True)
    for s in (-1, 1):                               # the yoke it tilts in
        m.add(extrude([(0.22, -0.30), (0.20, 0.12), (-0.02, 0.24), (-0.28, 0.12), (-0.34, -0.30)], w / 2 + 0.01, w / 2 + 0.12 + 0.03 * heavy, "x", taper=0.88), "panel", 0.022, at=(0, y - 0.08, 0), mirror=False) if s > 0 else \
            m.add(extrude([(0.22, -0.30), (0.20, 0.12), (-0.02, 0.24), (-0.28, 0.12), (-0.34, -0.30)], -w / 2 - 0.12 - 0.03 * heavy, -w / 2 - 0.01, "x", taper=0.88), "panel", 0.022, at=(0, y - 0.08, 0))
        m.lathe([(0, 0), (0.12, 0), (0.12, 0.03), (0.08, 0.05), (0, 0.05)], "heat", 14, "x", at=(w / 2 + 0.12, y - 0.03, -0.05), fine=True, mirror=s > 0) if s > 0 else None
    if mark >= 3:
        m.add(box(0.03, 0.05, 0.40), "lights", at=(w / 2 + 0.012, y + h * 0.30, 0.30), mirror=True, fine=True)


def pad(m, mark, tint):
    """A low armoured dish with a turning disc in its middle: shields and repair fields."""
    heavy = m.style["heavy"]
    top = foot(m, min(mark, 3), low=True)
    rim = top + 0.20
    slope = [(-0.30, 0.0), (0.30, 0.0), (0.225, 1.0), (-0.225, 1.0)]
    for i in range(8):                              # eight sloped plates, wide ones over the corners
        a = 45 * i
        wide = i % 2 == 1
        out, up = (1.02, top - 0.03) if wide else (0.93, 0.06)
        ends = [(x * (1.12 if wide else 0.86), (1 - t) * out + t * 0.665, (1 - t) * up + t * rim) for x, t in slope]
        thick = 0.075 if wide else 0.05
        pts = [(x, y, z) for x, z, y in ends] + [(x * 0.96, y - 0.22, z - thick) for x, z, y in ends]
        m.add((pts, [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]), "white" if wide or heavy else "grey", 0.022, rot=(0, a, 0))
        if wide and mark >= 2:
            r = math.radians(a)
            m.add(box(0.17, 0.055, 0.12), "carbon", 0.014, at=(math.sin(r) * 0.86, (top + rim) / 2 + 0.035, math.cos(r) * 0.86), rot=(29, a, 0), fine=True)
            m.add(box(0.11, 0.012, 0.03), tint, at=(math.sin(r) * 0.875, (top + rim) / 2 + 0.062, math.cos(r) * 0.875), rot=(29, a, 0), fine=True, colours=[1.2])
    m.lathe([(0.70, rim - 0.08), (0.70, rim + 0.035), (0.645, rim + 0.06), (0.60, rim + 0.02), (0.60, rim - 0.06), (0, rim - 0.06)], "panel", 36)
    m.group = "head"
    m.pivot[:] = (0, rim, 0)
    return top


def ring(m, r, y, tint, wide=0.03, tall=0.03, sides=36, hot=1.4):
    m.lathe([(r - wide, y), (r, y + tall), (r + wide, y)], tint, sides, colours=[0.35, hot, 0.35], soft=80)


def shield(m, mark):
    pad(m, mark, "GLOW_BLUE")
    m.lathe([(0.585, -0.04), (0.585, 0.02), (0.55, 0.045), (0.47, 0.045), (0.45, 0.02), (0.37, 0.02), (0.35, 0.05), (0.27, 0.05), (0.25, 0.02), (0, 0.02)], "ribs", 36)
    ring(m, 0.41, 0.022, "GLOW_BLUE", 0.035)
    if mark >= 2:
        ring(m, 0.605, 0.02, "GLOW_BLUE", 0.022, 0.03)
    spokes = (3, 4, 6, 3)[mark - 1]
    for i in range(spokes):                         # what shows that it turns
        a = 360 * i / spokes
        m.add(extrude([(-0.055, 0.24), (0.055, 0.24), (0.085, 0.55), (-0.085, 0.55)], 0.02, 0.085, taper=(0.75, 0.94)), "white", 0.014, rot=(0, a, 0))
        if mark == 3:
            r = math.radians(a + 30)
            m.lathe([(0.042, 0.02), (0.042, 0.13), (0.02, 0.16), (0, 0.165)], "GLOW_BLUE", 8, at=(math.sin(r) * 0.51, 0, math.cos(r) * 0.51), fine=True, colours=[0.2, 0.8, 1.5, 2])
        if mark == 4:                               # the skirmisher's fins
            fin = [(0.18, 0.05), (0.52, 0.05), (0.72, 0.42), (0.60, 0.44)]
            m.add(extrude([(z, y) for z, y in fin], -0.022, 0.022, "x"), "white", 0.010, rot=(0, a + 60, 0))
    m.lathe([(0.235, 0.02), (0.235, 0.085), (0.19, 0.12), (0.15, 0.12)], "panel", 24)
    m.lathe([(0.15, 0.115), (0.12, 0.105), (0.105, 0.12), (0.05, 0.145), (0, 0.15)], "GLOW_BLUE", 20, colours=[0.1, 0.4, 1.0, 1.7, 2], soft=70)


def repair(m, mark):
    pad(m, 2, "GLOW_GREEN")
    m.lathe([(0.585, -0.04), (0.585, 0.02), (0.55, 0.045), (0.49, 0.045), (0.47, 0.02), (0, 0.02)], "ribs", 36)
    ring(m, 0.605, 0.02, "GLOW_GREEN", 0.026, 0.035)
    for a in (0, 90):                               # the cross every pilot looks for
        m.add(extrude([(-0.105, 0.43), (0.105, 0.43), (0.105, -0.43), (-0.105, -0.43)], 0.02, 0.095, taper=(0.86, 0.96)), "white", 0.016, rot=(0, a, 0))
        m.add(extrude([(-0.045, 0.37), (0.045, 0.37), (0.045, -0.37), (-0.045, -0.37)], 0.09, 0.105, taper=(0.7, 0.97)), "GLOW_GREEN", rot=(0, a, 0), fine=True, colours=[1.0] * 4 + [1.5] * 4)
    ring(m, 0.30, 0.022, "GLOW_GREEN", 0.03)
    m.lathe([(0.13, 0.09), (0.13, 0.135), (0.10, 0.15), (0.085, 0.14), (0.04, 0.165), (0, 0.17)], "GLOW_GREEN", 18, colours=[0.05, 0.15, 0.3, 1.0, 1.7, 2], soft=70)


def slow(m, mark):
    neck(m, foot(m, 2))
    armour(m, 2, 0.92, 0.96, 0.40)
    m.lathe([(0, 0.30), (0.26, 0.30), (0.32, 0.46), (0.44, 0.60), (0.50, 0.72), (0.50, 0.86), (0.455, 0.90), (0.42, 0.88), (0.40, 0.80)], "panel", 32, "z", at=(0, 0.06, 0))
    m.lathe([(0.515, 0.70), (0.535, 0.72), (0.535, 0.80), (0.515, 0.82)], "white", 32, "z", at=(0, 0.06, 0), fine=True)
    m.lathe([(0.405, 0.82), (0.37, 0.77), (0.345, 0.80), (0.315, 0.77), (0.25, 0.76), (0.22, 0.79), (0.19, 0.77), (0.10, 0.80), (0, 0.82)], "GLOW_CYAN", 30, "z", at=(0, 0.06, 0), colours=[0.02, 0.10, 1.2, 0.12, 0.08, 1.2, 0.3, 1.5, 2], soft=80)
    for a in (90, 210, 330):                        # antennas that bend the ray outward
        horn = [(0.42, 0.44), (0.62, 0.60), (0.98, 0.64), (1.22, 0.56), (1.22, 0.53), (0.98, 0.56), (0.66, 0.50)]
        m.add(extrude(horn, -0.045, 0.045, "x", taper=(0.96, 0.96)), "white", 0.014, at=(0, 0.06, 0), rot=(0, 0, a - 90))
    m.muzzle(0, 0.06, 0.86)


def empty(m, mark):
    """No module: a closed hatch over the socket."""
    top = foot(m, 1, low=True)
    m.add(extrude(octagon(0.62, 0.62, 0.24), top - 0.06, top + 0.03, taper=0.94), "grey", 0.03)
    m.add(box(1.0, 0.02, 0.05), "carbon", at=(0, top + 0.035, 0), rot=(0, 45, 0), fine=True)
    m.add(box(1.0, 0.02, 0.05), "carbon", at=(0, top + 0.035, 0), rot=(0, -45, 0), fine=True)


def engine(m, mark):
    """What bolts around the hull's own nozzle, whose rim is 1 unit in radius at z 0 with the flame going aft.
    A collar, then an afterburner can, then a nozzle of moving petals, then two rows of them in a thrust ring."""
    m.group, m.round = "base", True
    m.lathe([(1.17, 0.10), (1.27, 0.12), (1.27, 0.20), (1.23, 0.23), (1.23, 0.31), (1.27, 0.34), (1.27, 0.44), (1.17, 0.47)], "ribs", 36, "z")
    clamps = 4 + 2 * min(mark, 2)
    for i in range(clamps):
        a = 360 * (i + 0.5) / clamps
        m.add(box(0.24, 0.13, 0.46, taper=(0.8, 1), cut=0.03), "grey", 0.02, at=spoke(1.27, a, 0.28), rot=(0, 0, -a))
        m.add(box(0.05, 0.03, 0.16), "lights", at=spoke(1.345, a, 0.24), rot=(0, 0, -a), fine=True)
    if mark == 1:
        m.lathe([(1.00, 0.04), (1.02, -0.10), (1.08, -0.14), (1.17, -0.12), (1.22, -0.02), (1.22, 0.10)], "heat", 36, "z")
        return
    # The lit gap every better engine shows between the hull's nozzle and its own.
    ring_z(m, 1.215, 0.04, 0.035, 1.2)
    if mark == 2:
        m.lathe([(1.02, -0.02), (1.00, -0.62), (1.02, -0.70), (1.09, -0.71), (1.12, -0.66), (1.13, -0.58), (1.17, -0.54), (1.17, -0.44), (1.14, -0.40), (1.21, -0.10), (1.26, -0.06), (1.26, 0.01), (1.20, 0.02)], "heat", 40, "z")
        for i in range(12):
            a = 30 * i
            m.add(extrude([(-0.02, 1.18), (-0.02, 1.27), (-0.12, 1.27), (-0.52, 1.17), (-0.52, 1.10)], -0.025, 0.025, "x"), "panel", 0.008, rot=(0, 0, -a), fine=True)
        return
    # Hull plates over the collar, with the works showing between them.
    for shape in petals(4, [(0.52, 1.27, 0.06, 0.70), (0.40, 1.39, 0.09, 1), (0.06, 1.39, 0.09, 1), (-0.08, 1.33, 0.06, 0.9)], 0.72, 5):
        m.add(shape, "white", 0.018, soft=50)
    if mark == 3:
        for shape in petals(12, [(0.02, 1.18, 0.03, 1), (-0.88, 1.08, 0.03, 1)], 1.0, 1):
            m.add(shape, "carbon", soft=50, fine=True)
        for shape in petals(12, [(0.04, 1.27, 0.05, 1), (-0.18, 1.28, 0.06, 1), (-0.72, 1.165, 0.05, 1), (-1.04, 1.08, 0.035, 0.84)], 0.80, 3):
            m.add(shape, "heat", 0.010, soft=50)
        for i in range(12):
            a = 30 * i
            m.add(extrude([(-0.02, 1.27), (-0.02, 1.33), (-0.40, 1.27), (-0.46, 1.19)], -0.028, 0.028, "x"), "grey", 0.008, rot=(0, 0, -a), fine=True)
        return
    for shape in petals(16, [(0.02, 1.19, 0.03, 1), (-0.80, 1.10, 0.03, 1)], 1.0, 1):
        m.add(shape, "carbon", soft=50, fine=True)
    for shape in petals(8, [(0.04, 1.29, 0.05, 1), (-0.20, 1.29, 0.06, 1), (-0.84, 1.19, 0.05, 1), (-1.10, 1.14, 0.04, 0.55), (-1.24, 1.11, 0.03, 0.06)], 0.86, 3):
        m.add(shape, "heat", 0.010, soft=50)
    for shape in petals(8, [(-0.30, 1.13, 0.04, 1), (-1.00, 1.07, 0.04, 1), (-1.40, 1.02, 0.035, 0.5), (-1.56, 0.99, 0.025, 0.06)], 0.80, 2):
        m.add(shape, "black", 0.008, rot=(0, 0, 22.5), soft=50)
    ring_z(m, 1.105, -0.62, 0.03, 1.4)
    # The thrust ring: held off the petals by struts, so there is light all the way around it.
    m.lathe([(1.30, -0.62), (1.32, -0.68), (1.38, -0.68), (1.41, -0.60), (1.41, -0.42), (1.38, -0.34), (1.32, -0.34), (1.30, -0.40), (1.30, -0.62)], "ribs", 32, "z")
    ring_z(m, 1.30, -0.51, 0.045, 1.3)
    for i in range(8):
        a = 45 * i + 22.5
        m.add(extrude([(0.10, 1.32), (0.10, 1.42), (-0.36, 1.44), (-0.62, 1.42), (-0.62, 1.36), (-0.36, 1.35)], -0.045, 0.045, "x"), "white" if i % 2 else "accent", 0.012, rot=(0, 0, -a))


def spoke(r, a, z):
    """A point `a` degrees around the engine's own axis, 0 on top."""
    a = math.radians(a)
    return (r * math.sin(a), r * math.cos(a), z)


def ring_z(m, r, z, width, hot):
    """A band of light around the engine's axis, brightest along its middle."""
    m.lathe([(r, z - width), (r + 0.012, z), (r, z + width)], "GLOW_BLUE", 32, "z", fine=True, colours=[0.7, hot, 0.7])
