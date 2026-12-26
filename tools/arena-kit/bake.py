"""Light baking in Cycles for the arena kit (runs inside Blender).

Matches have no real-time shadows, so light is baked per vertex and stored as a
ratio: what Cycles says a point receives over what the engine will compute for
it. The engine multiplies that back in, so a surface ends up lit as in Cycles
while still answering to the arena's own sun and fill.
"""
import os

import bpy
import numpy as np

from mesh import GAIN, MATERIALS, PROPS, unit

# content/arenas/lunar-rift.json: sun, hemisphere fill and ground bounce.
SUN_DIR = unit(np.array([-0.707, 0.5, -0.5]))
SUN = 1.45
FILL = 0.26


def srgb(h):
    v = np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return v


SKY, GROUND = srgb("#b8b4ac"), srgb("#4a453d")
TINT = np.ones(3)               # colour of the sunlight
OWN = object()                  # "the sun of the rig in use", which None is not: that means no sun at all


def rig(render, lighting):
    """Bake for another arena than the crater: its own `render` and `lighting` blocks."""
    global SUN_DIR, SUN, FILL, SKY, GROUND, TINT
    sun = render["skybox"]["sun"]
    SUN_DIR, SUN, TINT = unit(np.array(sun["dir"])), sun["intensity"], srgb(sun["color"])
    FILL, SKY, GROUND = lighting["ambientIntensity"], srgb(lighting["ambientColor"]), srgb(lighting["groundBounceColor"])


def to_blender(p):
    return np.asarray(p)[..., [0, 2, 1]]


def engine_light(n, sun_dir):
    """Radiance per unit albedo the PBR shader gives this normal: SceneBuilder.buildLighting."""
    d = n @ sun_dir
    hemi = GROUND + (SKY - GROUND) * (0.5 + 0.5 * d)[:, None]
    return hemi * FILL + (SUN / np.pi) * TINT * np.clip(d, 0, None)[:, None]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    threads = int(os.environ.get("ARENA_KIT_CPU", 0))      # when the graphics card is busy with something else
    if threads:
        s.render.threads_mode, s.render.threads = "FIXED", threads
    for kind in () if threads else ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            for d in prefs.devices:
                d.use = d.type == kind
            s.cycles.device = "GPU"
            break
        except TypeError:
            continue
    s.cycles.max_bounces = 5
    s.cycles.diffuse_bounces = 4
    s.cycles.sample_clamp_indirect = 4
    s.view_settings.view_transform = "Standard"
    return s


def material(name):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    spec = MATERIALS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    if spec.get("own"):                            # still to be painted: plain dust will do for the bounce
        bsdf.inputs["Base Color"].default_value = (*spec.get("bounce", (0.26, 0.25, 0.24)), 1)
        bsdf.inputs["Roughness"].default_value = 1
        return m

    def tex(kind, data):
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(os.path.join(PROPS, "textures", "kit", f"{spec['set']}_{kind}.jpg"), check_existing=True)
        if data:
            node.image.colorspace_settings.name = "Non-Color"
        return node

    colour = tex("albedo", False).outputs["Color"]
    if spec.get("tint"):
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        mix.inputs[0].default_value = 1
        a, b = [i for i in mix.inputs if i.type == "RGBA"][:2]
        nt.links.new(colour, a)
        b.default_value = (*spec["tint"], 1)
        colour = [o for o in mix.outputs if o.type == "RGBA"][0]
    nt.links.new(colour, bsdf.inputs["Base Color"])
    orm = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tex("orm", True).outputs["Color"], orm.inputs["Color"])
    nt.links.new(orm.outputs["Green"], bsdf.inputs["Roughness"])
    if spec["metallic"]:
        nt.links.new(orm.outputs["Blue"], bsdf.inputs["Metallic"])
    bump = nt.nodes.new("ShaderNodeNormalMap")
    bump.inputs["Strength"].default_value = spec["normal"]
    nt.links.new(tex("normal", True).outputs["Color"], bump.inputs["Color"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    if spec["glow"]:
        nt.links.new(tex("glow", False).outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0
    return m


def add_mesh(mesh, name="kit", light=None):
    """Put a builder mesh in the scene, one object per material."""
    out = []
    for mat in mesh.parts:
        p, n, uv, t = mesh.arrays(mat)
        me = bpy.data.meshes.new(f"{name}.{mat}")
        me.vertices.add(len(p))
        me.vertices.foreach_set("co", to_blender(p).astype(np.float32).ravel())
        flip = t[:, ::-1]
        me.loops.add(flip.size)
        me.loops.foreach_set("vertex_index", flip.ravel().astype(np.int32))
        me.polygons.add(len(flip))
        me.polygons.foreach_set("loop_start", np.arange(0, flip.size, 3, dtype=np.int32))
        layer = me.uv_layers.new(name="UV")
        co = uv[flip.ravel(), :2].copy()
        co[:, 1] = 1 - co[:, 1]
        layer.data.foreach_set("uv", co.astype(np.float32).ravel())
        me.update()
        me.normals_split_custom_set_from_vertices(to_blender(n).astype(np.float32))
        me.materials.append(material(mat))
        ob = bpy.data.objects.new(me.name, me)
        bpy.context.scene.collection.objects.link(ob)
        out.append(ob)
    return out


def lights(mesh, sun_dir=OWN, sun=None):
    from mathutils import Vector
    sun_dir, sun = SUN_DIR if sun_dir is OWN else sun_dir, SUN if sun is None else sun
    s = bpy.context.scene
    world = bpy.data.worlds.new("fill")
    world.use_nodes = True
    nt = world.node_tree
    bg = next(n for n in nt.nodes if n.type == "BACKGROUND")
    if sun_dir is None:
        bg.inputs["Color"].default_value = (0, 0, 0, 1)
    else:
        # The hemisphere light, as a sky: SKY toward the sun, GROUND opposite.
        co = nt.nodes.new("ShaderNodeNewGeometry")
        dot = nt.nodes.new("ShaderNodeVectorMath")
        dot.operation = "DOT_PRODUCT"
        dot.inputs[1].default_value = (-to_blender(sun_dir)).tolist()
        nt.links.new(co.outputs["Incoming"], dot.inputs[0])
        ramp = nt.nodes.new("ShaderNodeMapRange")
        ramp.inputs["From Min"].default_value = -1
        nt.links.new(dot.outputs["Value"], ramp.inputs["Value"])
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        a, b = [i for i in mix.inputs if i.type == "RGBA"][:2]
        a.default_value, b.default_value = (*GROUND, 1), (*SKY, 1)
        nt.links.new(ramp.outputs["Result"], mix.inputs[0])
        nt.links.new([o for o in mix.outputs if o.type == "RGBA"][0], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = FILL
        lamp = bpy.data.lights.new("sun", "SUN")
        lamp.energy, lamp.angle, lamp.color = sun, 0.012, TINT
        ob = bpy.data.objects.new("sun", lamp)
        ob.rotation_euler = Vector(to_blender(sun_dir)).to_track_quat("Z", "Y").to_euler()
        s.collection.objects.link(ob)
    s.world = world
    for i, (pos, d, size, colour, power) in enumerate(mesh.lamps):
        lamp = bpy.data.lights.new(f"lamp{i}", "AREA")
        lamp.shape = "RECTANGLE"
        lamp.size, lamp.size_y = size if isinstance(size, tuple) else (size, size)
        lamp.color, lamp.energy = colour, power
        ob = bpy.data.objects.new(lamp.name, lamp)
        ob.location = to_blender(pos)
        ob.rotation_euler = Vector(to_blender(-d)).to_track_quat("Z", "Y").to_euler()
        s.collection.objects.link(ob)


def gather(p, n, centre, samples):
    """Light arriving at each point, per unit albedo. Probes are one tiny, unseen triangle each."""
    s = bpy.context.scene
    ref = np.where(np.abs(n[:, 1:2]) < 0.9, [[0.0, 1.0, 0.0]], [[1.0, 0.0, 0.0]])
    e1 = unit(np.cross(n, ref))
    e2 = np.cross(n, e1)
    pull = centre - p
    far = np.linalg.norm(pull, axis=1, keepdims=True)
    at = p + pull / (far + 1e-9) * np.minimum(far * 0.3, 0.35) + n * 0.03
    r = 0.02
    tri = np.stack([at + e1 * r, at - e1 * r * 0.5 + e2 * r * 0.87, at - e1 * r * 0.5 - e2 * r * 0.87], 1)
    b = to_blender(tri)
    c = np.cross(b[:, 1] - b[:, 0], b[:, 2] - b[:, 0])
    bad = (c * to_blender(n)).sum(1) < 0
    b[bad] = b[bad][:, [0, 2, 1]]
    count = len(p)
    me = bpy.data.meshes.new("probes")
    me.vertices.add(count * 3)
    me.vertices.foreach_set("co", b.astype(np.float32).ravel())
    me.loops.add(count * 3)
    me.loops.foreach_set("vertex_index", np.arange(count * 3, dtype=np.int32))
    me.polygons.add(count)
    me.polygons.foreach_set("loop_start", np.arange(0, count * 3, 3, dtype=np.int32))
    me.update()
    white = bpy.data.materials.new("probe")
    white.use_nodes = True
    nt = white.node_tree
    nt.nodes.clear()
    shader, out = nt.nodes.new("ShaderNodeBsdfDiffuse"), nt.nodes.new("ShaderNodeOutputMaterial")
    shader.inputs["Color"].default_value = (1, 1, 1, 1)
    nt.links.new(shader.outputs[0], out.inputs["Surface"])
    me.materials.append(white)
    me.color_attributes.new("light", "FLOAT_COLOR", "POINT")
    me.color_attributes.active_color_index = 0
    ob = bpy.data.objects.new("probes", me)
    s.collection.objects.link(ob)
    for k in ("diffuse", "glossy", "transmission", "shadow", "volume_scatter"):
        setattr(ob, f"visible_{k}", False)
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = False
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    s.render.bake.target = "VERTEX_COLORS"
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, target="VERTEX_COLORS")
    buf = np.empty(count * 12, np.float32)
    me.color_attributes["light"].data.foreach_get("color", buf)
    bpy.data.objects.remove(ob)
    return buf.reshape(count, 3, 4)[:, :, :3].mean(1)


def neighbours(p, n, t):
    """Mean over the points that share a triangle, with coincident corners treated as one."""
    key = np.round(np.concatenate([p, n * 0.5], 1), 1)
    _, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.ravel()
    count = inv.max() + 1
    e = inv[t]
    a = np.concatenate([e[:, 0], e[:, 1], e[:, 2], e[:, 1], e[:, 2], e[:, 0]])
    b = np.concatenate([e[:, 1], e[:, 2], e[:, 0], e[:, 0], e[:, 1], e[:, 2]])

    def mean(v, w):
        """Average of v over the neighbours, weighted by w; and the weight found."""
        top, bottom = np.zeros((count, v.shape[1])), np.zeros(count)
        np.add.at(top, a, v[b] * w[b, None])
        np.add.at(bottom, a, w[b])
        return top / np.maximum(bottom, 1e-9)[:, None], bottom
    return inv, count, mean


def unbury(p, n, t, light, dark=0.07, soften=0):
    """Points inside other geometry bake black and would smear it over their whole
    face: give them their lit neighbours' light instead. `soften` then blurs."""
    inv, count, mean = neighbours(p, n, t)
    v, hits = np.zeros((count, 3)), np.zeros(count)
    np.add.at(v, inv, light)
    np.add.at(hits, inv, 1)
    v /= hits[:, None]
    lit = (v.max(1) > dark).astype(float)
    for _ in range(4):
        got, weight = mean(v, lit)
        fill = (lit == 0) & (weight > 0)
        v[fill] = got[fill] * 0.8
        lit[fill] = 1
    for _ in range(soften):
        got, weight = mean(v, np.ones(count))
        v = v * 0.45 + got * 0.55
    return v[inv]


def bake(mesh, around=(), sun_dir=OWN, samples=160, scene=True, engine=engine_light):
    """Light ratios for every vertex of `mesh`; `around` only casts and bounces."""
    sun_dir = SUN_DIR if sun_dir is OWN else sun_dir
    if scene:
        reset()
        add_mesh(mesh)
        for m in around:
            add_mesh(m, "around")
        lights(mesh, sun_dir)
    out, todo, spans = {}, [], []
    for mat in sorted(mesh.parts):
        p, n, uv, t = mesh.arrays(mat)
        centre = np.zeros_like(p)
        weight = np.zeros(len(p))
        mid = p[t].mean(1)
        for k in range(3):
            np.add.at(centre, t[:, k], mid)
            np.add.at(weight, t[:, k], 1)
        centre /= np.maximum(weight, 1)[:, None]
        todo.append((p, unit(n), centre))
        spans.append((mat, len(p)))
    p, n, c = (np.concatenate(a) for a in zip(*todo))
    key = np.round(np.concatenate([p, n, c], 1), 2)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    got = gather(p[first], n[first], c[first], samples)
    ratio = (got / np.maximum(engine(n[first], sun_dir), 1e-3))[inv.ravel()]
    at = 0
    for mat, count in spans:
        q, m, _, t = mesh.arrays(mat)
        out[mat] = unbury(q, unit(m), t, np.clip(ratio[at:at + count], 0, GAIN), soften={"ROCK": 3, "RED_ROCK": 3, "GROUND": 1, "RED_GROUND": 1}.get(mat, 0))
        at += count
    return out


def shot(path, eye, target, fov=60, size=(960, 540), samples=48):
    """A quick Cycles still, for looking at work in progress."""
    from mathutils import Vector
    s = bpy.context.scene
    cam = bpy.data.objects.get("shot") or bpy.data.objects.new("shot", bpy.data.cameras.new("shot"))
    if cam.name not in s.collection.objects:
        s.collection.objects.link(cam)
    cam.data.angle = np.radians(fov)
    cam.data.clip_end = 3000
    e, t = Vector(to_blender(np.array(eye, float))), Vector(to_blender(np.array(target, float)))
    cam.location = e
    cam.rotation_euler = (t - e).to_track_quat("-Z", "Y").to_euler()
    s.camera = cam
    s.render.resolution_x, s.render.resolution_y = size
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.view_settings.exposure = 1.3
    s.render.filepath = path
    s.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
