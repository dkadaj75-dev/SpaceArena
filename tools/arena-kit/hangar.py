"""The hangar the menu shows your ship in, and the reflection cube shot from inside it.

Modelled round a landing pad of radius PAD, with the ship's centre at the origin;
HangarBay.ts scales it to the hull on show.
"""
import os

import numpy as np

import bake
import props
import rift
from mesh import PROPS, Mesh, place, unit, vec, write_prop

PAD, HALF, HIGH = 9.0, 30.0, 26.0
FLOOR = -0.4 * PAD - 0.25                   # the ship's centre is the origin, and its feet are about 0.13 PAD below it
STAND = 0.5                                 # pad top over the floor
LIFT = -1.15                                # where the lift's deck stands while the light is baked; HangarBay.ts moves it
CUBE = 128
CUBE_RANGE = 2.0                            # radiance that a white texel stands for
# HangarBay.ts: how strongly the cube lights things, and how bright the room may be beside the ship.
CUBE_GAIN, ROOM = 1.3 * 1.2, 0.5


def door(m):
    """The far wall: blast doors onto the launch rail, under a control gallery."""
    z, w, h = HALF, 14.0, 15.0
    for s in (-1, 1):
        x0, x1 = sorted((0.12 * s, w * s))
        m.box((x0, 2.0, z - 0.7), (x1, h, z + 1), side="hull", top="steel", bevel=0.25, tile=4.4, seg=5, skip="Z", u0=0.3 + 0.2 * s)
        m.box((x0, 0, z - 0.95), (x1, 2.0, z + 1), side="hazard", top="steel", bevel=0.1, seg=5, skip="Z")
        for y in (5.2, 9.8):
            m.box((x0 + 0.6, y, z - 1.0), (x1 - 0.6, y + 0.7, z - 0.6), side="dark", top="steel", bottom="dark", bevel=0.08, seg=5, skip="Z")
        m.box((w * s - 1.1 + 1.1 * s, 0, z - 2.4), (w * s + 1.1 + 1.1 * s, h + 1.4, z + 1), side="paint", top="steel", bevel=0.35, seg=8, skip="Z", v=(0.1, 0.9))
        x = w * s + 1.1 * s
        m.bar(vec(x - 0.3, 1.2, z - 2.45), vec(x + 0.3, 1.2, z - 2.45), vec(x + 0.3, h, z - 2.45), vec(x - 0.3, h, z - 2.45), "amber")
        m.lamp((x, h / 2, z - 3.2), (-s * 0.6, 0, -1), (0.6, h), "amber", 420)
    m.box((-w - 2.2, h, z - 2.4), (w + 2.2, h + 1.6, z + 1), side="trim", top="steel", bottom="dark", bevel=0.25, seg=8, skip="Z")
    m.quad(vec(-w, h - 0.001, z - 1.5), vec(w, h - 0.001, z - 1.5), vec(w, h - 0.001, z - 2.0), vec(-w, h - 0.001, z - 2.0), row="white", seg=5)
    m.lamp((0, h - 0.4, z - 1.8), (0, -1, -0.25), (2 * w, 0.5), "white", 900)
    # Gallery: canted glass over the door.
    y0, y1 = h + 1.6, HIGH - 2.6
    m.box((-19, y0, z - 3.2), (19, y0 + 1.2, z + 1), side="trim", top="steel", bottom="dark", bevel=0.2, seg=8, skip="Z")
    sill, lean = y1 - 2.6, lambda y: z - 2.8 - 1.6 * (y - y0 - 1.2) / (y1 - y0 - 1.2)
    m.quad(vec(-19, y0 + 1.2, z - 2.8), vec(19, y0 + 1.2, z - 2.8), vec(19, sill, lean(sill)), vec(-19, sill, lean(sill)), row="tech", seg=6)
    m.quad(vec(-19, sill, lean(sill)), vec(19, sill, lean(sill)), vec(19, y1, z - 4.4), vec(-19, y1, z - 4.4), row="blue", seg=6)
    for x in np.linspace(-19, 19, 9):
        a, b = z - 3.2, z - 4.8
        m.loft([np.array([(x - 0.3, y0 + 1.0, a), (x + 0.3, y0 + 1.0, a), (x + 0.3, y0 + 1.0, a + 1.4), (x - 0.3, y0 + 1.0, a + 1.4)]),
                np.array([(x - 0.3, y1 + 0.2, b), (x + 0.3, y1 + 0.2, b), (x + 0.3, y1 + 0.2, b + 1.4), (x - 0.3, y1 + 0.2, b + 1.4)])], "dark", seg=9)
    m.box((-19.4, y1, z - 5.0), (19.4, HIGH, z + 1), side="trim", top=None, bottom="dark", bevel=0.2, seg=8, skip="Z")
    m.lamp((0, (y0 + y1) / 2, z - 5.4), (0, -0.5, -1), (36, 3), "blue", 500)


def gantry(m, x, z, yaw):
    """A service tower, its catwalk swung aside so nothing stands between the camera and the ship."""
    g = Mesh()
    g.box((-1.3, 0, -1.3), (1.3, 15, 1.3), side="paint", top="steel", bevel=0.35, seg=5, v=(0.1, 0.9))
    g.box((-1.8, 0, -1.8), (1.8, 1.2, 1.8), side="hazard", top="steel", bevel=0.12, seg=5)
    for y in (5.0, 9.4, 13.4):
        g.box((-1.6, y, -1.6), (1.6, y + 0.5, 1.6), side="steel", top="steel", bottom="dark", bevel=0.1, seg=5)
    g.box((-1.1, 7.6, 1.2), (1.1, 7.9, 6.2), side="trim", top="deck", bottom="dark", bevel=0.06, seg=3)
    for s in (-1, 1):
        g.tube((s * 1.0, 9.0, 1.4), (s * 1.0, 9.0, 6.1), 0.06, n=6, row="accent")
        for zz in (1.5, 3.8, 6.1):
            g.tube((s * 1.0, 7.9, zz), (s * 1.0, 9.0, zz), 0.05, n=6, row="steel")
        g.tube((s * 0.8, 5.2, 1.2), (s * 0.8, 7.6, 5.0), 0.14, n=6, row="steel")
        g.bar(vec(s * 0.75 - 0.12, 1.6, -1.34), vec(s * 0.75 + 0.12, 1.6, -1.34), vec(s * 0.75 + 0.12, 12.5, -1.34), vec(s * 0.75 - 0.12, 12.5, -1.34), "white")
    g.quad(vec(-0.9, 7.58, 5.9), vec(0.9, 7.58, 5.9), vec(0.9, 7.58, 5.4), vec(-0.9, 7.58, 5.4), row="white", seg=3)
    g.lamp((0, 7.3, 5.6), (0, -1, 0.35), (1.8, 0.5), "white", 130)
    g.tube((1.1, 14.5, 0.6), (1.1, 14.5, 5.0), 0.22, n=8, row="cable", tile=3)
    m.merge(g, place(x, 0, z, yaw))


def clamp(m, a):
    c = Mesh()
    c.box((-0.9, STAND, 7.0), (0.9, STAND + 0.6, 9.4), side="hazard", top="steel", bevel=0.1, seg=3)
    c.box((-0.45, STAND + 0.6, 5.4), (0.45, STAND + 1.2, 8.8), side="paint", top="steel", bottom="dark", bevel=0.12, seg=3)
    c.box((-0.6, STAND + 0.4, 4.9), (0.6, STAND + 1.5, 5.6), side="dark", top="amber", bottom="dark", bevel=0.1, seg=3)
    m.merge(c, place(0, 0, 0, a))


def plinth(m):
    """The fixed foot of the ship's stand: one lit step and a collar for the lift to rise out of."""
    m.tube((0, STAND, 0), (0, STAND + 0.12, 0), 4.7, n=64, row="steel")
    m.tube((0, STAND + 0.12, 0), (0, STAND + 0.24, 0), 4.62, n=64, row="amber")
    m.tube((0, STAND + 0.24, 0), (0, STAND + 0.42, 0), 4.7, 4.6, n=64, row="steel")
    ledge(m, 3.6, 4.6, STAND + 0.42, "dark")
    m.tube((0, STAND + 0.42, 0), (0, STAND + 0.7, 0), 3.95, 3.85, n=64, row="paint")
    ledge(m, 3.6, 3.85, STAND + 0.7, "steel")
    for k in range(8):
        a = (k + 0.5) / 8 * 2 * np.pi
        m.lamp((np.cos(a) * 4.85, STAND + 0.2, np.sin(a) * 4.85), (np.cos(a), -0.3, np.sin(a)), 0.5, "amber", 14)


def ledge(m, r0, r1, y, row, sides=48):
    """A flat ring, facing up."""
    a = np.linspace(0, 2 * np.pi, sides + 1)
    for i in range(sides):
        p, q = a[i], a[i + 1]
        m.quad(vec(np.cos(p) * r1, y, np.sin(p) * r1), vec(np.cos(q) * r1, y, np.sin(q) * r1),
               vec(np.cos(q) * r0, y, np.sin(q) * r0), vec(np.cos(p) * r0, y, np.sin(p) * r0), row=row, u0=i * 0.25)


def lift():
    """The deck the ship stands on, its top at y = 0. The game raises it to meet the landing gear."""
    m = Mesh()
    rift.disc(m, 0, 0, [(0.5, "steel", None), (2.9, "deck", 1.2), (3.0, "steel", None), (3.08, "white", None), (3.18, "steel", None),
                        (3.78, "dark", None), (4.0, "steel", None)], 0.0, sides=64, height=0.0)
    m = trimmed(m, 4.05)
    m.tube((0, -0.12, 0), (0, 0, 0), 4.1, 4.0, n=64, row="steel")
    m.tube((0, -0.5, 0), (0, -0.12, 0), 4.1, n=64, row="paint")
    m.tube((0, -0.62, 0), (0, -0.5, 0), 3.95, 4.1, n=64, row="steel")
    m.tube((0, -0.78, 0), (0, -0.62, 0), 3.8, n=64, row="white")
    m.tube((0, -3.6, 0), (0, -0.78, 0), 3.62, n=64, row="tech", tile=1.4)
    for k in range(12):
        rib = Mesh()
        rib.box((-0.16, -3.6, 3.5), (0.16, -0.78, 3.74), side="steel", top=None, bevel=0.05, seg=3)
        m.merge(rib, place(0, 0, 0, k * np.pi / 6))
    for k in range(8):
        a = k / 8 * 2 * np.pi
        m.lamp((np.cos(a) * 4.0, -0.75, np.sin(a) * 4.0), (np.cos(a), -1, np.sin(a)), 0.6, "white", 24)
    return m


def trimmed(m, radius):
    """`m` without anything beyond `radius`: rift.disc always adds a ramp down to the ground."""
    out = Mesh()
    for mat, parts in m.parts.items():
        for p, n, uv, tri in parts:
            if np.hypot(p[:, 0], p[:, 2]).max() <= radius:
                out.add(mat, p, n, uv, tri)
    return out


def room():
    m = Mesh()
    third = 2 * HALF / 3
    for k in range(3):
        for wall, (x, z, yaw) in enumerate(((HALF, HALF - third * k, np.pi / 2), (HALF - third * k, -HALF, np.pi), (-HALF, -HALF + third * k, -np.pi / 2))):
            m.merge(rift.tall_wall(third, (k + wall) % 3, "amber"), place(x, 0, z, yaw))
    for s in (-1, 1):                         # the far wall's ends, either side of the door
        part = rift.tall_wall(HALF - 17.0, 1, "amber")
        m.merge(part, place(-HALF if s < 0 else 17.0, 0, HALF, 0))
    end = Mesh()
    rift.buttress(end, 0, HIGH, True)
    m.merge(end, place(-17.0, 0, HALF, 0))
    door(m)
    # Floor, pad and markings.
    m.floor(-HALF, HALF, -HALF, HALF, y=0, row="deck", tile=5, seg=5)
    rift.disc(m, 0, 0, [(1.0, "steel", None), (2.0, "trim", None), (2.2, "steel", None), (5.0, "deck", 2.8), (5.2, "steel", None), (5.5, "amber", None), (5.7, "steel", None),
                        (8.1, "deck", 2.4), (8.75, "hazard", None), (PAD, "steel", None)], 0.0, sides=48, height=STAND)
    plinth(m)
    for x in (-4.2, 4.2):
        m.floor(x - 0.35, x + 0.35, 10.8, 28.8, y=0.03, row="dark", along="z", seg=5)
        m.floor(x - 0.16, x + 0.16, 10.8, 28.8, y=0.05, row="amber", along="z", seg=5)
    m.floor(-14, 14, 27.0, 28.2, y=0.04, row="hazard", seg=5)
    for k in range(4):
        a = np.pi / 4 + k * np.pi / 2
        clamp(m, a)
        gantry(m, np.sin(a) * 25, np.cos(a) * 25, a - np.pi / 2)
    # Stores against the walls.
    for part, x, z, yaw in ((props.cargo(), 23.5, 4, np.pi / 2), (props.tanks(), 23.5, -8, np.pi / 2), (props.generator(), -24, 6, -np.pi / 2), (props.cargo(), -23.5, -7, -np.pi / 2),
                            (props.cargo(), -7, -24, np.pi), (props.generator(), 8, -24.5, np.pi), (props.tanks(), -23, 20, 2.3), (props.generator(), 23, 21, 0.8)):
        m.merge(part, place(x, 0, z, yaw))
    # Ceiling, trusses and work lights.
    q = 6
    m.quad(vec(-HALF, HIGH, HALF), vec(HALF, HIGH, HALF), vec(HALF, HIGH, -HALF), vec(-HALF, HIGH, -HALF), row="tech", tile=10, seg=q)
    for z in (-22.5, -11, 0, 11, 22.5):
        m.box((-HALF, HIGH - 2.2, z - 0.6), (HALF, HIGH, z + 0.6), side="trim", top=None, bottom="steel", bevel=0, seg=q, skip="xX")
    for x in (-15, 15):
        m.box((x - 0.5, HIGH - 1.6, -HALF), (x + 0.5, HIGH, HALF), side="steel", top=None, bottom="dark", bevel=0, seg=q, skip="zZ")
        for z in (-16.8, -5.5, 5.5, 16.8):
            m.box((x - 5, HIGH - 1.3, z - 0.9), (x + 5, HIGH - 0.6, z + 0.9), side="dark", top="dark", bottom="white", bevel=0.1, seg=q)
            m.lamp((x, HIGH - 1.7, z), (0, -1, 0), (10, 1.6), "white", 1500)
    # A ring light over the pad: the highlight that runs along the hull.
    a = np.linspace(0, 2 * np.pi, 33)[:-1]
    ring = lambda r, y: np.stack([np.cos(a) * r, np.full(32, y), np.sin(a) * r], 1)
    lamp_y = 19.5
    inner, outer, top_in, top_out = ring(6.2, lamp_y), ring(7.8, lamp_y), ring(6.0, lamp_y + 1), ring(8.0, lamp_y + 1)
    for i in range(32):
        j = (i + 1) % 32
        m.quad(outer[i], outer[j], inner[j], inner[i], row="white", u0=i * 0.1)
        m.quad(top_out[i], outer[i], outer[j], top_out[j], row="paint")
        m.quad(top_in[j], inner[j], inner[i], top_in[i], row="paint")
        m.quad(top_in[i], top_in[j], top_out[j], top_out[i], row="dark")
        if i % 4 == 0:
            m.lamp((np.cos(a[i]) * 7, lamp_y - 0.4, np.sin(a[i]) * 7), (0, -1, 0), 2.4, "white", 420)
        if i % 8 == 4:
            p = vec(np.cos(a[i]) * 7, lamp_y + 1, np.sin(a[i]) * 7)
            m.tube(p, (p[0], HIGH, p[2]), 0.14, n=6, row="steel")
    out = Mesh()
    out.merge(m, place(0, FLOOR, 0))
    out.solid = []
    return out


FACES = {"px": ((1, 0, 0), (0, 1, 0)), "py": ((0, 1, 0), (0, 0, -1)), "pz": ((0, 0, 1), (0, 1, 0)),
         "nx": ((-1, 0, 0), (0, 1, 0)), "ny": ((0, -1, 0), (0, 0, 1)), "nz": ((0, 0, -1), (0, 1, 0))}


def shoot_cube(samples=96):
    """Six views from where the ship hangs, laid out as the engine samples a cube map."""
    import bpy
    from mathutils import Matrix
    s = bpy.context.scene
    for o in s.objects:
        if o.type == "LIGHT":
            o.visible_camera = False
    cam = bpy.data.objects.new("cube", bpy.data.cameras.new("cube"))
    s.collection.objects.link(cam)
    cam.data.angle = np.pi / 2
    s.camera = cam
    s.render.resolution_x = s.render.resolution_y = CUBE
    s.cycles.samples, s.cycles.use_denoising = samples, True
    s.view_settings.exposure = -np.log2(CUBE_RANGE)
    s.render.image_settings.file_format = "JPEG"
    s.render.image_settings.color_mode = "RGB"
    s.render.image_settings.quality = 90
    for name, (f, u) in FACES.items():
        f, u = bake.to_blender(np.array(f, float)), bake.to_blender(np.array(u, float))
        r = np.cross(f, u)
        cam.matrix_world = Matrix([[*(r[i], u[i], -f[i]), 0] for i in range(3)] + [[0, 0, 0, 1]])
        s.render.filepath = os.path.join(PROPS, "textures", "kit", f"hangar_{name}.jpg")
        bpy.ops.render.render(write_still=True)
    s.view_settings.exposure = 0
    return cube_radiance()


def cube_radiance():
    """(directions, solid angles, linear radiance) of every texel, as the engine will read it."""
    import bpy
    out = []
    g = (np.arange(CUBE) + 0.5) / CUBE * 2 - 1
    X, Y = np.meshgrid(g, -g)
    for name, (f, u) in FACES.items():
        im = bpy.data.images.load(os.path.join(PROPS, "textures", "kit", f"hangar_{name}.jpg"), check_existing=False)
        im.colorspace_settings.name = "Non-Color"
        px = np.empty(CUBE * CUBE * 4, np.float32)
        im.pixels.foreach_get(px)
        rgb = px.reshape(CUBE, CUBE, 4)[::-1, :, :3] ** 2.2 * CUBE_RANGE
        f, u = np.array(f, float), np.array(u, float)
        r = np.cross(u, f)                                # left-handed: right of forward
        d = f + X[..., None] * r + Y[..., None] * u
        w = (d * d).sum(-1) ** -1.5
        out.append((unit(d.reshape(-1, 3)), w.ravel(), rgb.reshape(-1, 3)))
        bpy.data.images.remove(im)
    return [np.concatenate(v) for v in zip(*out)]


def cube_light(cube):
    """What the engine's image-based light gives a surface of each normal, per unit albedo."""
    d, w, rgb = cube
    d, w, rgb = d[::7], w[::7], rgb[::7]

    def light(n, _=None):
        key, inv = np.unique(np.round(n, 1), axis=0, return_inverse=True)
        c = np.clip(unit(key) @ d.T, 0, None) * w
        return (c @ rgb / c.sum(1, keepdims=True))[inv.ravel()] * CUBE_GAIN / ROOM
    return light


def build():
    m, deck, stood = room(), lift(), Mesh()
    stood.merge(deck, place(0, LIFT, 0))
    bake.reset()
    bake.add_mesh(m)
    bake.add_mesh(stood, "lift")
    lit = Mesh()
    lit.lamps = m.lamps + stood.lamps
    bake.lights(lit, sun_dir=None)
    cube = shoot_cube()
    print("CUBE mean radiance", np.round((cube[2] * cube[1][:, None]).sum(0) / cube[1].sum(), 3), "peak", cube[2].max().round(2))
    light = bake.bake(m, scene=False, engine=cube_light(cube))
    r = np.concatenate(list(light.values()))
    print("CUBE ratio p5/50/95", np.round(np.percentile(r, [5, 50, 95]), 2))
    write_prop("menu-hangar", "Menu Hangar", "structure", m, light)
    write_prop("menu-hangar-lift", "Menu Hangar Lift", "structure", deck, bake.bake(stood, scene=False, engine=cube_light(cube)))
    return m
