"""Talon brood: bone plates grown over a dark skeleton, crescent claws, and lights deep inside."""
import math

import shapes
from human import lens, ring, ring_z, spoke
from shapes import blade, petals, pod, shell


def polar(r, deg, y):
    """A point on a circle around the module's axis; 0 degrees is forward."""
    a = math.radians(deg)
    return (r * math.sin(a), y, r * math.cos(a))


def foot(m, mark, low=False):
    """A shell that has closed around the ring in the wing, held by claws."""
    m.group = "base"
    top = 0.20 if low else 0.27
    claws = 3 + mark
    m.lathe([(0, -0.42), (0.70, -0.42), (0.89, -0.14), (0.93, 0.0), (0.86, 0.10), (0.72, top - 0.07), (0.70, top - 0.08)], "carbon", 28, soft=60)
    plates(m, claws, [(0.72, top - 0.02, 0.05, 0.92), (0.87, 0.155, 0.06, 1), (0.985, 0.02, 0.05, 1), (0.95, -0.15, 0.05, 0.86), (0.80, -0.34, 0.05, 0.6)], 0.86, "white", 0.014, 3)
    m.lathe([(0.715, top - 0.03), (0.69, top - 0.12), (0.63, top - 0.12), (0.60, top + 0.01), (0.55, top + 0.05), (0.48, top + 0.05), (0.45, top), (0.45, 0.06), (0, 0.06)], "ribs", 28)
    if mark >= 2:
        ring(m, 0.655, top - 0.115, "GLOW_CYAN", 0.028, 0.035, 28, 1.1)
    for i in range(claws):
        a = 360 * (i + 0.5) / claws
        path = [polar(1.03, a, -0.26), polar(1.12, a, -0.05), polar(1.04, a, 0.14), polar(0.86, a, 0.27), polar(0.62, a, top + 0.10)]
        m.add(blade(path, [0.10, 0.17, 0.17, 0.12, 0.015], [0.03, 0.055, 0.055, 0.045, 0.012], (math.sin(math.radians(a)), 0.6, math.cos(math.radians(a)))), "black", soft=50)
    if mark >= 3:                                   # bone spurs between them
        for i in range(claws):
            a = 360 * i / claws
            path = [polar(0.90, a, -0.05), polar(1.06, a, 0.10), polar(1.16, a, 0.30)]
            m.add(blade(path, [0.10, 0.075, 0.01], [0.04, 0.035, 0.008], (math.sin(math.radians(a)), 0.4, math.cos(math.radians(a)))), "white", fine=True, soft=50)
    return top


def plates(m, count, rows, fill, patch, bevel=0.012, across=2):
    """A ring of curved scales. Each row is (radius, height, thickness, how much of its share it spans)."""
    if shapes.COARSE:
        rows, across = rows[:3], 1
    half = 180 / count * fill
    n = across + 1
    for i in range(count):
        pts = []
        for r, y, t, k in rows:
            top = [polar(r, half * k * (2 * j / across - 1), y) for j in range(n)]
            pts += top + [(x * 0.985, h - t, z * 0.985) for x, h, z in top[::-1]]
        w = 2 * n
        faces = [[k * w + j, k * w + (j + 1) % w, (k + 1) * w + (j + 1) % w, (k + 1) * w + j] for k in range(len(rows) - 1) for j in range(w)]
        m.add((pts, faces + [list(range(w)), list(range((len(rows) - 1) * w, len(rows) * w))]), patch, bevel, rot=(0, 360 * i / count, 0), soft=50)


def neck(m, top):
    m.group = "head"
    m.pivot[:] = (0, top + 0.34, 0)
    m.lathe([(0.44, -0.31), (0.44, -0.24), (0.36, -0.20), (0.26, -0.14), (0.26, 0)], "ribs", 22)


def crescent(m, points, widths, thick, normal, patch="white", mirror=True, fine=False, vein=None):
    m.add(blade(points, widths, thick, normal), patch, soft=52, mirror=mirror, fine=fine)
    if vein:                                        # light running under the bone
        up = [(x + normal[0] * t * 0.72, y + normal[1] * t * 0.72, z + normal[2] * t * 0.72) for (x, y, z), t in zip(points[:-1], thick[:-1])]
        m.add(blade(up, [0.012, 0.022, 0.022, 0.014][:len(up)], [0.03] * len(up), normal), vein, mirror=mirror, fine=True, colours=[1.2])


def carapace(m, mark, long=1.0, wide=1.0, vein="GLOW_ORANGE"):
    """The beast itself: skeleton, overlapping back plates and a pair of great claws."""
    w = wide
    m.add(pod([(-0.92 * long, 0.05, 0.04, 0.04), (-0.66 * long, 0.24 * w, 0.18, 0.02), (-0.10, 0.36 * w, 0.27, 0.0), (0.42 * long, 0.30 * w, 0.24, 0.0), (0.74 * long, 0.19 * w, 0.17, 0.0)], 12, flat=0.15), "greeble", soft=50)
    rear = [(-1.12 * long, 0.03, 0.05, 0.16), (-0.80 * long, 0.22 * w, 0.22, 0.10), (-0.42 * long, 0.36 * w, 0.31, 0.06), (-0.10 * long, 0.38 * w, 0.31, 0.03)]
    front = [(-0.24 * long, 0.36 * w, 0.37, 0.04), (0.08 * long, 0.42 * w, 0.37, 0.02), (0.44 * long, 0.34 * w, 0.30, 0.01), (0.74 * long, 0.21 * w, 0.21, 0.0)]
    m.add(shell(rear, 0.05, 6, 0.10, 150), "white", soft=52)
    m.add(shell(front, 0.055, 6, 0.16, 172), "white", soft=52)
    m.add(blade([(0, 0.24, 0.62 * long), (0, 0.40, 0.12), (0, 0.45, -0.40), (0, 0.36, -1.02 * long)], [0.03, 0.055, 0.05, 0.01], [0.03, 0.035, 0.035, 0.01]), "black", fine=True, soft=52)
    n = (0.42, 0.91, 0)
    crescent(m, [(0.28 * w, 0.24, -0.66), (0.66 * w, 0.20, -0.62), (0.90 * w, 0.06, -0.20), (0.86 * w, -0.10, 0.28), (0.64 * w, -0.19, 0.70)],
             [0.09, 0.17, 0.20, 0.145, 0.012], [0.04, 0.06, 0.065, 0.05, 0.01], n, vein=vein if mark >= 3 else None)
    crescent(m, [(0.20 * w, 0.05, -0.05), (0.52 * w, 0.02, -0.10), (0.80 * w, 0.0, -0.12)], [0.07, 0.05, 0.05], [0.045, 0.04, 0.03], (0, 1, 0), "greeble", fine=True)
    crescent(m, [(0.20 * w, 0.02, 0.34), (0.50 * w, -0.05, 0.36), (0.76 * w, -0.13, 0.38)], [0.05, 0.035, 0.035], [0.04, 0.03, 0.025], (0, 1, 0), "greeble", fine=True)
    if mark >= 2:                                   # horns swept back over the shoulders
        crescent(m, [(0.20 * w, 0.28, 0.02), (0.40 * w, 0.46, -0.40), (0.46 * w, 0.56, -0.86), (0.36 * w, 0.52, -1.32)],
                 [0.05, 0.11, 0.09, 0.01], [0.03, 0.045, 0.04, 0.01], (0.55, 0.83, 0))
    if mark >= 3:
        crescent(m, [(0.24 * w, -0.10, -0.20), (0.56 * w, -0.17, -0.62), (0.68 * w, -0.18, -1.02), (0.56 * w, -0.12, -1.36)],
                 [0.05, 0.10, 0.075, 0.01], [0.03, 0.04, 0.035, 0.01], (0.2, 0.98, 0), "black")
        for z in (-0.52, -0.33, 0.24, 0.40):        # light between the plates
            m.add(shell([(z - 0.02, 0.36 * w, 0.325, 0.045), (z + 0.02, 0.36 * w, 0.325, 0.045)], 0.03, 5, 0.14, 120), vein, fine=True, colours=[1.1])


def prongs(m, z, r, count, reach, thick=0.03, y=0.02, x=0.0, patch="black", phase=0):
    """Small claws reaching past a muzzle."""
    for i in range(count):
        a = math.radians(360 * i / count + 90 + phase)
        c, s = math.cos(a), math.sin(a)
        path = [(x + c * r * q, y + s * r * q, z + d) for q, d in ((1.05, -0.34), (1.42, -0.16), (1.40, 0.05), (1.02, reach))]
        m.add(blade(path, [r * 0.30, r * 0.42, r * 0.34, 0.01], [thick, thick * 1.3, thick, 0.008], (c, s, 0)), patch, soft=52)


def barrel(m, x, y, start, end, r):
    m.lathe([(r * 1.25, start - 0.10), (r * 1.45, start), (r * 1.45, start + 0.10), (r * 1.12, start + 0.16), (r * 1.12, start + 0.24), (r * 1.34, start + 0.28), (r * 1.34, start + 0.37), (r, start + 0.43)], "ribs", 16, "z", at=(x, y, 0))
    m.lathe([(r, start + 0.42), (r * 0.94, end - 0.30), (r * 1.20, end - 0.22), (r * 1.30, end - 0.06), (r * 1.18, end), (r * 0.80, end), (r * 0.74, end - 0.16), (0, end - 0.16)], "heat", 16, "z", at=(x, y, 0), along=True)
    m.muzzle(x, y, end)


def kinetic(m, mark):
    neck(m, foot(m, min(mark, 3)))
    if mark == 4:                                   # one long barrel in the grip of three fingers
        carapace(m, 2, 1.08, 0.94)
        barrel(m, 0, 0.0, 0.70, 2.78, 0.115)
        for i in range(3):
            a = math.radians(90 + 120 * i)
            c, s = math.cos(a), math.sin(a)
            path = [(c * 0.20, s * 0.20, 0.62), (c * 0.30, s * 0.30, 1.05), (c * 0.25, s * 0.25, 1.55), (c * 0.14, s * 0.14, 1.98)]
            m.add(blade(path, [0.07, 0.085, 0.06, 0.012], [0.03, 0.035, 0.03, 0.01], (c, s, 0)), "white", soft=52)
        return
    carapace(m, mark, 1.0 + 0.03 * mark, 0.96 + 0.07 * mark)
    if mark < 3:
        barrel(m, 0, 0.0, 0.76, (1.62, 1.78)[mark - 1], (0.125, 0.16)[mark - 1])
        prongs(m, 0.98, (0.17, 0.21)[mark - 1], 2 + mark, 0.10)
    else:
        for x in (-0.175, 0.175):
            barrel(m, x, -0.01, 0.74, 1.92, 0.122)
        m.add(blade([(0, 0.20, 0.55), (0, 0.23, 0.95), (0, 0.13, 1.42)], [0.13, 0.12, 0.012], [0.04, 0.04, 0.01]), "white", soft=52)


def laser(m, mark):
    neck(m, foot(m, min(mark, 3)))
    if mark == 4:
        carapace(m, 2, 0.94, 1.06)
        for x, y in ((-0.18, -0.07), (0.18, -0.07), (0, 0.17)):
            m.lathe([(0.10, 0.50), (0.17, 0.62), (0.17, 0.76), (0.14, 0.82), (0.115, 0.84)], "ribs", 14, "z", at=(x, y, 0))
            lens(m, x, y, 0.84, 0.115, "GLOW_ORANGE", 14)
            m.muzzle(x, y, 0.88)
        prongs(m, 0.80, 0.26, 3, 0.36, 0.035, 0.02, patch="white", phase=180)
        return
    carapace(m, mark, 0.94 + 0.03 * mark, 0.96 + 0.06 * mark)
    r = (0.15, 0.20, 0.25)[mark - 1]
    z = 1.02
    m.lathe([(r * 0.9, 0.52), (r * 1.35, 0.66), (r * 1.38, 0.78), (r * 1.18, 0.84), (r * 1.18, 0.88), (r * 1.32, 0.92), (r * 1.26, z), (r * 1.05, z + 0.01), (r, z - 0.03)], "ribs", 24, "z", at=(0, 0.02, 0))
    lens(m, 0, 0.02, z, r, "GLOW_ORANGE", 22)
    prongs(m, z - 0.02, r, 3 + mark, 0.18 + r * 0.6)
    m.muzzle(0, 0.02, z + 0.05)


def beam(m, mark):
    neck(m, foot(m, mark))
    carapace(m, mark, 1.02, 0.92 + 0.07 * mark, "GLOW_BLUE")
    tip = 1.42 + 0.10 * mark
    r = 0.085 + 0.018 * mark
    m.lathe([(0.19, 0.52), (0.23, 0.70), (0.20, 0.82), (r * 1.7, 0.90), (r * 1.7, 0.98), (r * 2.0, 1.02), (r * 1.9, 1.12), (r * 1.3, 1.20), (r * 1.2, tip - 0.16), (r * 1.45, tip - 0.12), (r * 1.3, tip)], "ribs", 20, "z", at=(0, 0.02, 0))
    m.lathe([(r * 1.32, tip - 0.02), (r * 1.10, tip + 0.02), (r * 0.95, tip + 0.12), (r * 0.45, tip + 0.32), (0, tip + 0.46)], "GLOW_BLUE", 16, "z", at=(0, 0.02, 0), colours=[0.15, 0.8, 1.1, 1.6, 2], soft=70)
    for i in range(3 + (mark == 3)):
        a = math.radians(360 * i / (3 + (mark == 3)) + 90)
        c, s = math.cos(a), math.sin(a)
        path = [(c * 0.20, 0.02 + s * 0.20, 0.72), (c * 0.31, 0.02 + s * 0.31, 1.02), (c * 0.25, 0.02 + s * 0.25, tip - 0.02), (c * 0.10, 0.02 + s * 0.10, tip + 0.28)]
        m.add(blade(path, [0.06, 0.075, 0.055, 0.01], [0.028, 0.034, 0.028, 0.008], (c, s, 0)), "white" if mark > 1 else "black", soft=52)
    m.muzzle(0, 0.02, tip + 0.46)


def missile(m, mark):
    """Ribs of bone around the brood it launches."""
    neck(m, foot(m, min(mark, 3)))
    cols, rows, r = ((1, 1, 0.19), (2, 1, 0.165), (3, 1, 0.15), (1, 1, 0.27))[mark - 1]
    pitch = r * 2.35
    w, h, y = cols * pitch / 2 + 0.12, 0.30 + (r - 0.15) * 0.8, 0.04
    front = 0.62
    m.add(pod([(-1.00, w * 0.40, h * 0.45, y + 0.02), (-0.78, w * 0.84, h * 0.82, y), (0.30, w, h, y), (front, w * 0.94, h * 0.90, y)], 16, power=0.62), "greeble", soft=42)
    ribs = 4 + (mark > 1)
    for i in range(ribs):                           # arches, each lapping over the next
        t = i / (ribs - 1)
        z = -0.86 + t * 1.20
        k = 0.82 + 0.26 * math.sin(math.pi * (0.18 + 0.62 * t))
        m.add(shell([(z - 0.17, w * k * 0.92, h * k * 0.95, y), (z, w * k * 1.12, h * k * 1.14, y), (z + 0.12, w * k * 1.10, h * k * 1.12, y)], 0.05, 6, 0.12, 214), "white", soft=52)
    crescent(m, [(w * 0.92, 0.02, -0.82), (w + 0.24, -0.02, -0.52), (w + 0.31, -0.10, 0.02), (w + 0.16, -0.17, 0.62), (w * 0.82, -0.17, 0.98)],
             [0.05, 0.12, 0.14, 0.10, 0.012], [0.035, 0.05, 0.055, 0.04, 0.01], (0.55, 0.83, 0), "black")
    if mark in (2, 3):
        crescent(m, [(w * 0.40, h * 1.02 + y, -0.05), (w * 0.55, h + 0.24, -0.50), (w * 0.56, h + 0.30, -0.92), (w * 0.44, h + 0.22, -1.30)],
                 [0.04, 0.09, 0.07, 0.01], [0.03, 0.04, 0.035, 0.01], (0.4, 0.92, 0))
    for i in range(cols):
        x = (i - (cols - 1) / 2) * pitch
        z = front + (0.10 if (i % 2 == 0) else 0.22)
        m.lathe([(r * 1.10, front - 0.08), (r * 1.24, front - 0.02), (r * 1.22, front + 0.05), (r * 1.04, front + 0.06), (r * 1.02, front - 0.06)], "ribs", 16, "z", at=(x, y, 0))
        m.lathe([(r * 0.96, front - 0.06), (r * 0.96, z + r * 0.5), (r * 0.90, z + r * 1.2), (r * 0.70, z + r * 1.9)], "white", 16, "z", at=(x, y, 0), along=True, soft=60)
        m.lathe([(r * 0.98, z + r * 0.10), (r * 0.99, z + r * 0.35)], "black", 16, "z", at=(x, y, 0), fine=True)
        m.lathe([(r * 0.70, z + r * 1.9), (r * 0.38, z + r * 2.5), (0, z + r * 2.9)], "GLOW_RED", 16, "z", at=(x, y, 0), colours=[0.16, 0.30, 0.55], soft=60)
        m.muzzle(x, y, z + r * 2.9)
    prongs(m, front, w * 0.86 if cols == 1 else w * 0.62, 3 if cols == 1 else 2, 0.36, 0.035, y, patch="white", phase=0 if cols == 1 else 0)


def saucer(m, tint, count, rings):
    """The turning half of a field module: a bone disc split into plates over a lit well."""
    m.lathe([(0.60, -0.06), (0.60, 0.02), (0.46, 0.09), (0.40, 0.085), (0.38, 0.02), (0.22, 0.0), (0.20, 0.06), (0.13, 0.09)], "ribs", 32)
    ring(m, 0.31, 0.015, tint, 0.055, 0.035, 32, 1.5)
    if rings > 1:
        ring(m, 0.60, 0.02, tint, 0.025, 0.03, 32, 1.2)
    m.lathe([(0.135, 0.085), (0.11, 0.07), (0.07, 0.10), (0, 0.13)], tint, 16, colours=[0.1, 0.5, 1.5, 2], soft=70)
    plates(m, count, [(0.42, 0.085, 0.03, 0.86), (0.52, 0.135, 0.045, 1), (0.66, 0.105, 0.045, 1), (0.80, 0.0, 0.02, 0.62)], 0.80, "white")


def shield(m, mark):
    top = foot(m, min(mark, 3), low=True)
    m.group = "head"
    m.pivot[:] = (0, top + 0.05, 0)
    saucer(m, "GLOW_BLUE", (5, 6, 8, 5)[mark - 1], 1 if mark == 1 else 2)
    if mark >= 2:                                   # claws curl up over the well
        n = {2: 3, 3: 4, 4: 3}[mark]
        high = 0.62 if mark == 4 else 0.40
        for i in range(n):
            a = 360 * (i + 0.5) / n
            path = [polar(0.66, a, 0.06), polar(0.80, a, high * 0.45), polar(0.66, a, high * 0.85), polar(0.38, a, high)]
            m.add(blade(path, [0.08, 0.095, 0.07, 0.01], [0.035, 0.04, 0.03, 0.008], (math.sin(math.radians(a)), 0.4, math.cos(math.radians(a)))), "black", soft=52)
            m.add(blade([(x * 0.96, y, z * 0.96) for x, y, z in path[1:3]], [0.02, 0.016], [0.02, 0.016], (math.sin(math.radians(a)), 0.4, math.cos(math.radians(a)))), "GLOW_BLUE", fine=True, colours=[1.2])


def repair(m, mark):
    top = foot(m, 2, low=True)
    m.group = "head"
    m.pivot[:] = (0, top + 0.05, 0)
    saucer(m, "GLOW_GREEN", 4, 2)
    for i in range(4):
        a = 90 * i + 45
        path = [polar(0.52, a, 0.05), polar(0.74, a, 0.16), polar(0.94, a, 0.20), polar(1.10, a, 0.10)]
        m.add(blade(path, [0.09, 0.11, 0.08, 0.01], [0.035, 0.04, 0.03, 0.008]), "black", soft=52)
        m.add(blade([(x, y + 0.03, z) for x, y, z in path[:3]], [0.02, 0.025, 0.012], [0.02, 0.02, 0.012]), "GLOW_GREEN", fine=True, colours=[1.3])


def slow(m, mark):
    neck(m, foot(m, 2))
    carapace(m, 2, 0.94, 1.0, "GLOW_CYAN")
    m.lathe([(0.17, 0.50), (0.30, 0.66), (0.40, 0.80), (0.43, 0.93), (0.39, 0.99), (0.35, 0.97), (0.33, 0.90)], "ribs", 28, "z", at=(0, 0.04, 0))
    m.lathe([(0.335, 0.91), (0.30, 0.86), (0.27, 0.89), (0.235, 0.86), (0.17, 0.86), (0.10, 0.93), (0, 0.97)], "GLOW_CYAN", 26, "z", at=(0, 0.04, 0), colours=[0.03, 0.15, 1.2, 0.15, 0.4, 1.5, 2], soft=80)
    for i in range(3):                              # three horns bend the ray
        a = math.radians(90 + 120 * i)
        c, s = math.cos(a), math.sin(a)
        path = [(c * 0.28, 0.04 + s * 0.28, 0.56), (c * 0.52, 0.04 + s * 0.52, 0.86), (c * 0.52, 0.04 + s * 0.52, 1.18), (c * 0.30, 0.04 + s * 0.30, 1.50)]
        m.add(blade(path, [0.08, 0.10, 0.075, 0.01], [0.035, 0.04, 0.032, 0.008], (c, s, 0)), "white", soft=52)
    m.muzzle(0, 0.04, 1.0)


def empty(m, mark):
    top = foot(m, 1, low=True)
    m.lathe([(0.47, top - 0.02), (0.40, top + 0.05), (0.20, top + 0.09), (0, top + 0.10)], "black", 24, soft=60)
    for i in range(3):
        a = 120 * i
        m.add(blade([polar(0.42, a, top + 0.05), polar(0.22, a, top + 0.105), polar(0.03, a, top + 0.12)], [0.05, 0.035, 0.012], [0.02, 0.02, 0.01]), "white", fine=True, soft=52)


def engine(m, mark):
    """Round the hull's own nozzle, whose rim is 1 unit in radius: a gill of bone, then claws that close over the
    flame, more and longer ones with every mark, and in the last a second jaw inside the first."""
    m.group, m.round = "base", True
    m.lathe([(1.16, -0.02), (1.24, -0.06), (1.30, 0.02), (1.31, 0.16), (1.27, 0.30), (1.16, 0.36)], "carbon", 32, "z", soft=60)
    scales = 5 + mark
    for shape in petals(scales, [(0.46, 1.27, 0.05, 0.5), (0.28, 1.38, 0.06, 1), (0.02, 1.39, 0.06, 1), (-0.16, 1.27, 0.05, 0.7)], 0.88, 4):
        m.add(shape, "white", 0.014, soft=52)
    if mark == 1:
        m.lathe([(1.01, 0.02), (1.03, -0.10), (1.10, -0.15), (1.19, -0.12), (1.24, -0.02)], "ribs", 32, "z")
        return
    ring_z(m, 1.215, -0.115, 0.045, 1.2)
    m.lathe([(1.02, 0.02), (1.00, -0.26), (1.05, -0.33), (1.12, -0.30), (1.19, -0.14), (1.19, -0.06)], "ribs", 32, "z")
    claws = {2: 5, 3: 7, 4: 8}[mark]
    reach = {2: 0.80, 3: 1.25, 4: 1.45}[mark]
    for i in range(claws):
        a = 360 * (i + 0.5) / claws
        out = spoke(1, a, 0)
        path = [spoke(1.30, a, 0.34), spoke(1.44, a, 0.04), spoke(1.44, a, -0.30 * reach), spoke(1.29, a, -0.68 * reach), spoke(1.05, a, -reach)]
        m.add(blade(path, [0.10, 0.19, 0.20, 0.13, 0.015], [0.03, 0.055, 0.055, 0.045, 0.012], out), "black" if mark < 4 or i % 2 else "white", soft=52)
        if mark >= 3:                               # light along the inside of the claw
            vein = [spoke(1.385, a, -0.10), spoke(1.375, a, -0.32 * reach), spoke(1.24, a, -0.64 * reach)]
            m.add(blade(vein, [0.035, 0.05, 0.02], [0.02, 0.02, 0.015], out), "GLOW_BLUE", fine=True, colours=[1.3])
    if mark < 3:
        return
    inner = claws if mark == 4 else 0
    for i in range(inner):
        a = 360 * i / inner
        path = [spoke(1.20, a, -0.10), spoke(1.24, a, -0.42), spoke(1.16, a, -0.86), spoke(1.00, a, -1.22)]
        m.add(blade(path, [0.14, 0.17, 0.12, 0.012], [0.035, 0.04, 0.035, 0.010], spoke(1, a, 0)), "grey", soft=52)
    for i in range(3 if mark == 3 else 4):          # spines standing off it, swept back
        a = 45 + 90 * i if mark == 4 else 120 * i
        path = [spoke(1.34, a, 0.30), spoke(1.52, a, -0.02), spoke(1.74, a, -0.46)]
        m.add(blade(path, [0.10, 0.08, 0.01], [0.05, 0.04, 0.008], (math.cos(math.radians(a)), -math.sin(math.radians(a)), 0)), "white", fine=True, soft=50)
