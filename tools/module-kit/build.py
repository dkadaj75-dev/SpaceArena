"""Build the module models. Runs inside Blender:

    blender -b --factory-startup --python tools/module-kit/build.py -- aurora-f7 talon            # models and pictures
    blender -b --factory-startup --python tools/module-kit/build.py -- aurora-f7 only=kinetic models=only  # no pictures
    blender -b --factory-startup --python tools/module-kit/build.py -- aurora-f7 only=kinetic-mk1 sheet=C:/tmp/look.png

Writes content/modules/models/<style>/<module>.glb and content/modules/pictures/<style>/<module>.webp.
"""
import json
import math
import os
import struct
import sys
import time

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True
import importlib

from shapes import GLOW, UNIT, Model, lit
from styles import STYLES

CYCLES = False      # `cycles=1`: pictures on a machine without a graphics card
ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))
CATALOGUE = {
    "kinetic-mk1": ("kinetic", 1), "kinetic-mk2": ("kinetic", 2), "kinetic-mk3": ("kinetic", 3), "kinetic-longbarrel": ("kinetic", 4),
    "laser-mk1": ("laser", 1), "laser-mk2": ("laser", 2), "laser-mk3": ("laser", 3), "laser-burst": ("laser", 4),
    "beamlaser-mk1": ("beam", 1), "beamlaser-mk2": ("beam", 2), "beamlaser-mk3": ("beam", 3),
    "missile-mk1": ("missile", 1), "missile-mk2": ("missile", 2), "missile-mk3": ("missile", 3), "missile-heavy": ("missile", 4),
    "shield-mk1": ("shield", 1), "shield-mk2": ("shield", 2), "shield-mk3": ("shield", 3), "shield-skirmish": ("shield", 4),
    "ray-slow-mk1": ("slow", 1), "field-repair-mk1": ("repair", 1), "empty": ("empty", 1),
    "engine-earth-eng1": ("engine", 1), "engine-earth-eng2": ("engine", 2), "engine-earth-eng3": ("engine", 3), "engine-earth-eng4": ("engine", 4),
}


def model(style_id, name, far=False):
    style = STYLES[style_id]
    language = importlib.import_module(style["language"])
    family, mark = CATALOGUE[name]
    m = Model(style, far, seed=sum(map(ord, name)))
    getattr(language, family)(m, mark)
    return m


# ---- GLB ---------------------------------------------------------------------
def export(style_id, name, path):
    """Base, head (its origin is the pivot it turns about), one plain piece for far away, and the muzzles."""
    prefix = STYLES[style_id]["prefix"]
    near, far = model(style_id, name), model(style_id, name, far=True)
    blob, views, access, meshes, nodes, mats = bytearray(), [], [], [], [], []

    def put(data, kind, shape, count, target, low=None, high=None, norm=False):
        while len(blob) % 4:
            blob.append(0)
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": data.nbytes, "target": target, **({"byteStride": data.nbytes // count} if target == 34962 else {})})
        blob.extend(data.tobytes())
        access.append({"bufferView": len(views) - 1, "componentType": kind, "count": count, "type": shape, **({"normalized": True} if norm else {}), **({"min": low, "max": high} if low else {})})
        return len(access) - 1

    def material(kind):
        full = kind if kind.startswith("GLOW") else f"{prefix}_{kind}"
        if full not in mats:
            mats.append(full)
        return mats.index(full)

    roots, count = [], {}
    pivot = near.pivot * UNIT
    near.shades = near.shade(20)
    for m, groups in ((near, ("base", "head")), (far, ("far",))):
        shades = near.shades if m is near else m.shade(8)
        for group in groups:
            chosen = [(p, s) for p, s in zip(m.parts, shades) if p[0] == group]
            if not chosen:
                continue
            size = max(np.abs(p[2]).max() for p, _ in chosen) * UNIT * 1.001
            prims = []
            for kind in sorted({p[1] for p, _ in chosen}, key=lambda k: (k.startswith("GLOW"), k != "SKIN", k)):
                mine = [(p, s) for p, s in chosen if p[1] == kind]
                pos = np.vstack([p[2] for p, _ in mine]) * UNIT / size
                nrm, uv, tone = np.vstack([p[3] for p, _ in mine]), np.vstack([p[4] for p, _ in mine]), np.concatenate([s for _, s in mine])
                row = np.zeros(len(pos), dtype=[("p", "<i2", 4), ("n", "i1", 4), ("t", "<u2", 2), ("c", "u1", 4)])
                row["p"][:, :3] = np.round(pos * 32767)
                row["n"][:, :3] = np.round(nrm / (np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-9) * 127)
                row["t"] = np.round(np.clip(uv, 0, 1) * 65535)
                row["c"][:, :3] = np.round(np.clip(lit(kind, tone) if kind in GLOW else tone[:, None], 0, 1) * 255)
                row["c"][:, 3] = 255
                key, back = np.unique(row, return_inverse=True)
                n = len(key)
                index = back.reshape(-1).astype(np.uint16 if n < 65536 else np.uint32)
                count[group] = count.get(group, 0) + len(index) // 3
                prims.append({"material": material(kind), "indices": put(index, 5123 if n < 65536 else 5125, "SCALAR", len(index), 34963), "attributes": {
                    "POSITION": put(key["p"], 5122, "VEC3", n, 34962, (key["p"][:, :3].min(0) / 32767).tolist(), (key["p"][:, :3].max(0) / 32767).tolist(), True),
                    "NORMAL": put(key["n"], 5120, "VEC3", n, 34962, norm=True),
                    "TEXCOORD_0": put(key["t"], 5123, "VEC2", n, 34962, norm=True),
                    "COLOR_0": put(key["c"], 5121, "VEC4", n, 34962, norm=True)}})
            meshes.append({"primitives": prims})
            node = {"name": group, "mesh": len(meshes) - 1, "scale": [size] * 3}
            if group == "head":
                node["translation"] = pivot.tolist()
            nodes.append(node)
            roots.append(len(nodes) - 1)
    for i, z in enumerate(near.muzzles):
        nodes.append({"name": f"muzzle.{i}", "translation": (pivot + z * UNIT).tolist()})
        roots.append(len(nodes) - 1)
    while len(blob) % 4:
        blob.append(0)
    doc = {"asset": {"version": "2.0", "generator": "space-arena module-kit"}, "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
           "scene": 0, "scenes": [{"nodes": roots}], "nodes": nodes, "meshes": meshes, "materials": [{"name": k} for k in mats],
           "accessors": access, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(blob), b"BIN\0") + bytes(blob))
    return near, count, os.path.getsize(path)


# ---- pictures ----------------------------------------------------------------
class Studio:
    """Photographs a model wearing its ship's textures."""

    def __init__(self, style_id, size=(256, 192)):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.style = STYLES[style_id]
        sc = self.scene = bpy.context.scene
        for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
            try:
                sc.render.engine = engine
                break
            except TypeError:
                pass
        if CYCLES:
            sc.render.engine, sc.cycles.samples, sc.cycles.use_denoising = "CYCLES", 48, True
        else:
            sc.eevee.taa_render_samples = 16
        sc.render.resolution_x, sc.render.resolution_y = size
        sc.render.film_transparent = True
        sc.view_settings.view_transform = "Standard"
        world = bpy.data.worlds.new("sky")
        sc.world = world
        world.use_nodes = True
        sky = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
        sky.inputs[0].default_value, sky.inputs[1].default_value = (0.62, 0.70, 0.82, 1), 0.75
        for turn, power, colour in (((38, -14, 50), 2.7, (1, 0.96, 0.9)), ((72, 0, -140), 1.8, (0.6, 0.78, 1)), ((-60, 0, -20), 0.5, (0.8, 0.9, 1))):
            lamp = bpy.data.lights.new("sun", "SUN")
            lamp.energy, lamp.color = power, colour
            o = bpy.data.objects.new("sun", lamp)
            o.rotation_euler = [math.radians(a) for a in turn]
            sc.collection.objects.link(o)
        cam = bpy.data.cameras.new("cam")
        cam.type, cam.lens = "PERSP", 70
        self.cam = bpy.data.objects.new("cam", cam)
        sc.collection.objects.link(self.cam)
        sc.camera = self.cam
        self.mats = self.dress()

    def dress(self):
        """The hull's own four maps, straight out of its GLB."""
        path = os.path.join(ROOT, "content", "ships", f"{self.style['hull']}_lod0.glb")
        with open(path, "rb") as f:
            raw = f.read()
        size = struct.unpack("<I", raw[12:16])[0]
        doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]
        skin = next(m for m in doc["materials"] if m["name"].endswith("_SKIN"))
        pbr = skin["pbrMetallicRoughness"]
        slots = {"albedo": pbr["baseColorTexture"], "orm": pbr["metallicRoughnessTexture"], "normal": skin["normalTexture"], "glow": skin["emissiveTexture"]}
        images = {}
        for slot, ref in slots.items():
            image = doc["images"][doc["textures"][ref["index"]]["source"]]
            view = doc["bufferViews"][image["bufferView"]]
            at = view.get("byteOffset", 0)
            img = bpy.data.images.new(f"{slot}", 8, 8)
            data = blob[at:at + view["byteLength"]]
            img.pack(data=data, data_len=len(data))
            img.source = "FILE"
            img.colorspace_settings.name = "sRGB" if slot in ("albedo", "glow") else "Non-Color"
            images[slot] = img
        mats = {}
        for kind in ("SKIN", "MECH"):
            mat = bpy.data.materials.new(kind)
            mat.use_nodes = True
            t = mat.node_tree
            shader = next(n for n in t.nodes if n.type == "BSDF_PRINCIPLED")

            def tex(slot):
                n = t.nodes.new("ShaderNodeTexImage")
                n.image = images[slot]
                return n
            tone = t.nodes.new("ShaderNodeVertexColor")
            tone.layer_name = "Tone"
            mix = t.nodes.new("ShaderNodeMix")
            mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
            mix.inputs[0].default_value = 1
            t.links.new(tex("albedo").outputs[0], mix.inputs[6])
            t.links.new(tone.outputs[0], mix.inputs[7])
            t.links.new(mix.outputs[2], shader.inputs["Base Color"])
            split = t.nodes.new("ShaderNodeSeparateColor")
            t.links.new(tex("orm").outputs[0], split.inputs[0])
            t.links.new(split.outputs[1], shader.inputs["Roughness"])
            t.links.new(split.outputs[2], shader.inputs["Metallic"])
            bump = t.nodes.new("ShaderNodeNormalMap")
            t.links.new(tex("normal").outputs[0], bump.inputs["Color"])
            t.links.new(bump.outputs[0], shader.inputs["Normal"])
            t.links.new(tex("glow").outputs[0], shader.inputs["Emission Color"])
            shader.inputs["Emission Strength"].default_value = 3.2
            mats[kind] = mat
        for kind in GLOW:
            mat = bpy.data.materials.new(kind)
            mat.use_nodes = True
            t = mat.node_tree
            t.nodes.clear()
            out, light = t.nodes.new("ShaderNodeOutputMaterial"), t.nodes.new("ShaderNodeEmission")
            tone = t.nodes.new("ShaderNodeVertexColor")
            tone.layer_name = "Tone"
            t.links.new(tone.outputs[0], light.inputs[0])
            t.links.new(light.outputs[0], out.inputs[0])
            mats[kind] = mat
        return mats

    def build(self, m):
        made = []
        shades = m.shades or m.shade(12)
        for kind in sorted({p[1] for p in m.parts}):
            mine = [(p, s) for p, s in zip(m.parts, shades) if p[1] == kind]
            pos = np.vstack([p[2] + (m.pivot if p[0] == "head" else 0) for p, _ in mine])
            nrm, uv, tone = np.vstack([p[3] for p, _ in mine]), np.vstack([p[4] for p, _ in mine]), np.concatenate([s for _, s in mine])
            if not self.style.get("tip") and not m.round:
                pos[:, 1] = np.maximum(pos[:, 1], -0.14)                    # the hull hides the rest
            swap = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)      # glTF to Blender
            mesh = bpy.data.meshes.new(kind)
            mesh.from_pydata(pos @ swap.T, [], np.arange(len(pos)).reshape(-1, 3).tolist())
            layer = mesh.uv_layers.new(name="UV")
            layer.data.foreach_set("uv", np.stack([uv[:, 0], 1 - uv[:, 1]], 1).reshape(-1).astype(np.float32))
            colour = mesh.color_attributes.new("Tone", "FLOAT_COLOR", "CORNER")
            rgb = lit(kind, tone) if kind in GLOW else np.repeat(tone[:, None], 3, 1)
            colour.data.foreach_set("color", np.hstack([rgb, np.ones((len(rgb), 1))]).reshape(-1).astype(np.float32))
            mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
            mesh.normals_split_custom_set((nrm @ swap.T).tolist())
            mesh.materials.append(self.mats[kind])
            o = bpy.data.objects.new(kind, mesh)
            self.scene.collection.objects.link(o)
            made.append((o, pos))
        return made

    def shoot(self, m, path, view=(0.78, 0.56, 1.0), pad=1.06):
        from mathutils import Vector
        if m.round:                                          # an engine is known by its exhaust end
            view = (view[0], view[1], -view[2])
        made = self.build(m)
        pts = np.vstack([p for _, p in made])
        mid = (pts.min(0) + pts.max(0)) / 2
        d = np.array(view) / np.linalg.norm(view)
        look = Vector((d[0], -d[2], d[1]))
        q = (-look).to_track_quat("-Z", "Y")
        self.cam.rotation_euler = q.to_euler()
        axes = np.array(q.to_matrix())                       # columns: right, up, back
        flat = (np.stack([pts[:, 0], -pts[:, 2], pts[:, 1]], 1) - np.array([mid[0], -mid[2], mid[1]]))
        w, h = np.abs(flat @ axes[:, 0]).max(), np.abs(flat @ axes[:, 1]).max()
        aspect = self.scene.render.resolution_x / self.scene.render.resolution_y
        fov = 2 * math.atan(36 / 2 / self.cam.data.lens)
        near = (flat @ axes[:, 2]).max()
        far = max(w / math.tan(fov / 2), h * aspect / math.tan(fov / 2)) * pad + near * 0.6
        self.cam.location = Vector((mid[0], -mid[2], mid[1])) + look * far
        self.scene.render.image_settings.file_format = "WEBP" if path.endswith("webp") else "PNG"
        self.scene.render.image_settings.color_mode = "RGBA"
        self.scene.render.image_settings.quality = 88
        self.scene.render.filepath = path
        os.makedirs(os.path.dirname(path), exist_ok=True)
        bpy.ops.render.render(write_still=True)
        for o, _ in made:
            data = o.data
            bpy.data.objects.remove(o)
            bpy.data.meshes.remove(data)


def sheet(paths, out, cell, cols):
    """Every picture on one page, for a quick look."""
    rows = math.ceil(len(paths) / cols)
    page = np.ones((rows * cell[1], cols * cell[0], 4), np.float32) * np.array([0.30, 0.33, 0.38, 1], np.float32)
    for i, p in enumerate(paths):
        img = bpy.data.images.load(p)
        w, h = img.size
        px = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(px)
        px = px.reshape(h, w, 4)
        r, c = rows - 1 - i // cols, i % cols
        spot = page[r * cell[1]:r * cell[1] + h, c * cell[0]:c * cell[0] + w]
        spot[..., :3] = px[..., :3] * px[..., 3:] + spot[..., :3] * (1 - px[..., 3:])
    img = bpy.data.images.new("sheet", cols * cell[0], rows * cell[1])
    img.pixels.foreach_set(page.reshape(-1))
    img.filepath_raw, img.file_format = out, "PNG"
    img.save()


def main():
    global CYCLES
    args = sys.argv[sys.argv.index("--") + 1:]
    options = dict(a.split("=", 1) for a in args if "=" in a)
    CYCLES = "cycles" in options
    only = options.get("only", "").split(",") if "only" in options else list(CATALOGUE)
    names = [n for n in CATALOGUE if any(n.startswith(o) for o in only)]
    for style in [a for a in args if "=" not in a] or list(STYLES):
        start = time.time()
        if "sheet" in options:                               # look only: nothing in content/ changes
            size = tuple(int(v) for v in options.get("size", "420x320").split("x"))
            studio, shots = Studio(style, size), []
            for name in names:
                m = model(style, name, far="far" in options)
                p = options["sheet"].replace(".png", f"_{style}_{name}.png")
                studio.shoot(m, p, tuple(float(v) for v in options.get("view", "0.78,0.56,1.0").split(",")))
                shots.append(p)
                print("LOOK", style, name, sum(len(q[2]) // 3 for q in m.parts), "triangles")
            sheet(shots, options["sheet"].replace(".png", f"_{style}.png"), size, int(options.get("cols", 4)))
            print("SHEET", style, round(time.time() - start, 1), "s")
            continue
        studio = Studio(style)
        for name in names:
            near, count, size = export(style, name, os.path.join(ROOT, "content", "modules", "models", style, f"{name}.glb"))
            if name != "empty" and "models" not in options:
                studio.shoot(near, os.path.join(ROOT, "content", "modules", "pictures", style, f"{name}.webp"))
            print("BUILT", style, name, count, f"{size // 1024} kB")
        print("DONE", style, round(time.time() - start, 1), "s")


main()
