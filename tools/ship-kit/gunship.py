"""Turn the alien gunship's viewer page into the game's hull files.

    python tools/ship-kit/gunship.py <page.html> [blender.exe]

The page (the owner's "Alien gunship model viewer") carries the model as a gzipped
GLB plus its texture set. This writes content/ships/alien_gunship_{lod0,lod1,lod2,parts}.glb
in the layout every other hull uses: one mesh, one primitive per material, centred on its own
middle, nose along +z, with 2048 / 1024 / 512 textures. The landing gear stays behind.
Needs Pillow here and Blender 5.2 for the decimation.
"""
import base64
import gzip
import io
import json
import re
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

SHIPS = Path(__file__).resolve().parents[2] / "content" / "ships"
BLENDER = "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe"
NAME, PREFIX = "alien_gunship", "ALIEN_GUNSHIP"
SLOTS = {"Ship_Skin": "SKIN", "Ship_Mech": "MECH", "Ship_EngineGlow": "ENGINE_GLOW"}
# Triangles to aim for, and the longest side of the hull maps.
LEVELS = {"lod0": (96000, 2048), "lod1": (23000, 1024), "lod2": (8000, 512), "parts": (22000, 0)}
# Hidden inside the shell, so it gives up its triangles first.
BURIED = {"InnerGreeble": 0.35, "InnerFrame": 0.5, "BladeArms": 0.7, "BladeCore": 0.7}


# ---- inside Blender ----------------------------------------------------------
def blend(folder):
    import bpy

    def fresh():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(folder / "geo.glb"))
        kept = []
        for o in list(bpy.data.objects):
            gear = o.parent and o.parent.name == "LandingGear"
            if o.type == "MESH" and not gear:
                kept.append(o)
        for o in kept:
            world = o.matrix_world.copy()
            o.parent = None
            o.data = o.data.copy()
            o.data.transform(world)
            o.matrix_world.identity()
        for o in list(bpy.data.objects):
            if o not in kept:
                bpy.data.objects.remove(o)
        return kept

    for level, (target, _) in LEVELS.items():
        parts = fresh()
        if level == "parts":        # a wreck's engines are out
            for o in [o for o in parts if o.name.endswith("Glow")]:
                parts.remove(o)
                bpy.data.objects.remove(o)
        count = lambda o: sum(len(p.vertices) - 2 for p in o.data.polygons)
        glow = sum(count(o) for o in parts if o.name.endswith("Glow"))
        weigh = {o.name: count(o) * BURIED.get(o.name, 1.0) for o in parts if not o.name.endswith("Glow")}
        share = (target - glow) / sum(weigh.values())
        corners = [v.co for o in parts for v in o.data.vertices]
        lo = [min(c[k] for c in corners) for k in range(3)]
        hi = [max(c[k] for c in corners) for k in range(3)]
        mid = [(a + b) / 2 for a, b in zip(lo, hi)]
        for o in parts:
            for v in o.data.vertices:
                v.co = [v.co[k] - mid[k] for k in range(3)]
            ratio = min(1.0, weigh.get(o.name, 0) * share / count(o)) if o.name in weigh else 1.0
            if ratio < 0.99:
                m = o.modifiers.new("d", "DECIMATE")
                m.ratio = ratio
            for slot in o.data.materials:
                base = slot.name.split(".")[0]
                slot.name = f"{PREFIX}_{SLOTS[base]}" if base in SLOTS else slot.name
        bpy.ops.object.select_all(action="SELECT")
        bpy.context.view_layer.objects.active = parts[0]
        bpy.ops.object.convert(target="MESH")
        if level != "parts":
            bpy.ops.object.join()
            bpy.context.object.name = bpy.context.object.data.name = PREFIX
        else:
            for o in parts:
                o.data.name = o.name
        bpy.ops.export_scene.gltf(filepath=str(folder / f"{level}.glb"), export_format="GLB", export_image_format="NONE",
                                  export_vertex_color="ACTIVE", export_yup=True, export_apply=True, export_animations=False)
        print("LEVEL", level, "middle", [round(m, 3) for m in mid], "size", [round(b - a, 2) for a, b in zip(lo, hi)])


# ---- plain Python -------------------------------------------------------------
def read_glb(data):
    size = struct.unpack("<I", data[12:16])[0]
    return json.loads(data[20:20 + size]), data[28 + size:]


def unpack(page, folder):
    text = Path(page).read_text("utf8")
    text = text[text.index("const DATA={"):]
    grab = lambda key: base64.b64decode(re.search(key + r':"(?:data:[^;]+;base64,)?([A-Za-z0-9+/=]+)"', text).group(1))
    (folder / "geo.glb").write_bytes(gzip.decompress(grab("geo")))
    return {key: grab(key) for key in ("albedo", "orm", "normal", "emissive", "glow")}


def finish(folder, level, maps):
    """Give an exported level its textures and the material settings the other alien hull has."""
    from PIL import Image

    gltf, body = read_glb((folder / f"{level}.glb").read_bytes())
    body = bytearray(body)
    side = LEVELS[level][1]
    gltf["asset"] = {"version": "2.0", "generator": "tools/ship-kit/gunship.py"}
    for key in ("extensionsUsed", "extensionsRequired", "textures", "images", "samplers"):
        gltf.pop(key, None)
    glowing = lambda strength: {"KHR_materials_emissive_strength": {"emissiveStrength": strength}}
    if side:
        gltf["samplers"] = [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}]
        gltf["images"], gltf["textures"] = [], []
        for name, raw in maps.items():
            image = Image.open(io.BytesIO(raw)).convert("RGB")
            wide = side if name != "glow" else side // 2
            if image.width > wide:
                image = image.resize((wide, image.height * wide // image.width), Image.LANCZOS)
            out = io.BytesIO()
            image.save(out, "JPEG", quality=88 if name == "normal" else 84, subsampling=0 if name == "normal" else 2)
            body += b"\0" * (-len(body) % 4)
            gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(body), "byteLength": out.tell()})
            gltf["images"].append({"name": f"{PREFIX}_{name}", "mimeType": "image/jpeg", "bufferView": len(gltf["bufferViews"]) - 1})
            gltf["textures"].append({"sampler": 0, "source": len(gltf["images"]) - 1})
            body += out.getvalue()
        gltf["extensionsUsed"] = ["KHR_materials_emissive_strength"]
    for i, m in enumerate(gltf["materials"]):
        made = {"name": m["name"], "doubleSided": True}
        if not side:
            made["pbrMetallicRoughness"] = {}
        elif m["name"].endswith("GLOW"):
            made |= {"pbrMetallicRoughness": {"baseColorTexture": {"index": 4}, "roughnessFactor": 1, "metallicFactor": 0},
                     "emissiveTexture": {"index": 4}, "emissiveFactor": [1, 1, 1], "extensions": glowing(2.6)}
        else:
            made |= {"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicRoughnessTexture": {"index": 1}},
                     "normalTexture": {"index": 2}, "occlusionTexture": {"index": 1}, "emissiveTexture": {"index": 3},
                     "emissiveFactor": [1, 1, 1], "extensions": glowing(3.2)}
        gltf["materials"][i] = made
    body += b"\0" * (-len(body) % 4)
    gltf["buffers"] = [{"byteLength": len(body)}]
    head = json.dumps(gltf, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    target = SHIPS / f"{NAME}_{level}.glb"
    target.write_bytes(struct.pack("<4sII", b"glTF", 2, 28 + len(head) + len(body)) + struct.pack("<I4s", len(head), b"JSON") + head
                       + struct.pack("<I4s", len(body), b"BIN\0") + bytes(body))
    tris = sum(gltf["accessors"][p["indices"]]["count"] // 3 for m in gltf["meshes"] for p in m["primitives"])
    print(f"{target.name}: {tris} triangles, {target.stat().st_size / 1e6:.1f} MB")


def main(page, blender=BLENDER):
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        maps = unpack(page, folder)
        out = subprocess.run([blender, "-b", "-noaudio", "--python", __file__, "--", str(folder)], capture_output=True, text=True)
        print("\n".join(line for line in out.stdout.splitlines() if line.startswith("LEVEL")) or out.stdout[-3000:] + out.stderr[-3000:])
        for level in LEVELS:
            finish(folder, level, maps)


if __name__ == "__main__":
    if "--" in sys.argv:
        blend(Path(sys.argv[sys.argv.index("--") + 1]))
    else:
        main(*sys.argv[1:])
