"""
Industrial-grade Blender 5.2.4 headless refinement pipeline for Hunyuan3D Shiori GLB:
1. Normalize height to 1.58m (exact VRoid VRM scale) & ground feet at Z=0.
2. Clean decimation from ~2,000,000 polys -> ~80,000 crisp figurine polys (69MB -> ~4MB).
3. Extract BaseColor texture, apply warm anime skin/hair color grading (removes cold gray cast),
   and strip muddy roughness/metallic maps so Three.js MToon/NPR cel-shader shines cleanly.
4. Build smooth-weighted hierarchical humanoid upper-body rig (hips -> spine -> chest -> neck -> head)
   so Shiori breathes, tracks the cursor smoothly in 3D, nods on headpat, and sways when dragged.
5. Export clean GLB to E:\Gemini\Shiori-Desktop-Pet\assets\vrm\shiori-3d-refined.glb.
"""

import math
import os
from pathlib import Path

import bpy
import mathutils
import numpy as np

RAW_GLB = r"E:\Gemini\Shiori-Desktop-Pet\assets\20261224181319_9b7b51b4.glb"
OUT_GLB = r"E:\Gemini\Shiori-Desktop-Pet\assets\vrm\shiori-3d-refined.glb"
TMP_TEX = r"E:\Gemini\Shiori-Desktop-Pet\assets\vrm\_graded_albedo.png"

TARGET_HEIGHT = 1.58
DECIMATE_RATIO = 0.042  # ~84k tris from 2M polys — super crisp & lightweight


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 <= edge0:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def grade_albedo_image(bl_img: bpy.types.Image, out_path: str) -> bpy.types.Image:
    """Warm anime color grading: lift dull gray cast, enrich sakura pink & warm skin softly."""
    w, h = bl_img.size[0], bl_img.size[1]
    pixels = np.empty(w * h * 4, dtype=np.float32)
    bl_img.pixels.foreach_get(pixels)
    rgba = pixels.reshape((h, w, 4))
    rgb = rgba[:, :, :3].copy()

    # Subtle lift in shadows & warm anime highlight tone (removes clay/plaster cold gray)
    rgb = np.power(np.clip(rgb, 0.0, 1.0), 0.92)
    # Gentle warm push (tiny +R, neutral G, tiny -B on midtones)
    rgb[:, :, 0] = np.clip(rgb[:, :, 0] * 1.045 + 0.014, 0.0, 1.0)
    rgb[:, :, 1] = np.clip(rgb[:, :, 1] * 1.015 + 0.008, 0.0, 1.0)
    rgb[:, :, 2] = np.clip(rgb[:, :, 2] * 0.995 + 0.004, 0.0, 1.0)

    # Gentle saturation boost (+14%) so sakura hair, amber eyes & sage sweater pop softly
    luma = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2])[:, :, None]
    rgb = np.clip(luma + (rgb - luma) * 1.14, 0.0, 1.0)

    rgba[:, :, :3] = rgb
    rgba[:, :, 3] = 1.0

    # Save resized 2048x2048 PNG via Blender image API
    graded = bpy.data.images.new("ShioriGradedAlbedo", width=w, height=h, alpha=False)
    graded.pixels.foreach_set(rgba.ravel())
    if w > 2048 or h > 2048:
        graded.scale(2048, 2048)
    graded.filepath_raw = out_path
    graded.file_format = "PNG"
    graded.save()
    graded.pack()
    return graded


def main():
    Path(OUT_GLB).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=RAW_GLB)

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("No mesh found in GLB")

    # Join if multiple meshes
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = "ShioriMesh"

    # Apply existing transforms
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Compute world bbox and normalize to height = 1.58m, centered X/Y, feet at Z = 0
    verts_co = np.array([v.co[:] for v in obj.data.vertices], dtype=np.float64)
    min_co = verts_co.min(axis=0)
    max_co = verts_co.max(axis=0)
    cur_h = max(float(max_co[2] - min_co[2]), 1e-4)
    cx = float((min_co[0] + max_co[0]) * 0.5)
    cy = float((min_co[1] + max_co[1]) * 0.5)
    min_z = float(min_co[2])

    scale_f = TARGET_HEIGHT / cur_h
    verts_co[:, 0] = (verts_co[:, 0] - cx) * scale_f
    verts_co[:, 1] = (verts_co[:, 1] - cy) * scale_f
    verts_co[:, 2] = (verts_co[:, 2] - min_z) * scale_f
    obj.data.vertices.foreach_set("co", verts_co.ravel())
    obj.data.update()
    print(f"Normalized mesh: scale={scale_f:.4f}, height={TARGET_HEIGHT}m, orig_polys={len(obj.data.polygons)}")

    # Decimate high-poly 2M mesh cleanly down to ~84k tris
    dec = obj.modifiers.new(name="DecimateClean", type="DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = DECIMATE_RATIO
    dec.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=dec.name)
    print(f"After decimate: verts={len(obj.data.vertices)}, polys={len(obj.data.polygons)}")

    # Smooth shading
    mesh_data = obj.data
    mesh_data.polygons.foreach_set("use_smooth", [True] * len(mesh_data.polygons))
    mesh_data.update()

    # Locate BaseColor texture and build clean anime-ready Principled material (no muddy normal/roughness)
    albedo_img = None
    for mat in obj.data.materials:
        if mat and mat.use_nodes:
            for node in mat.node_tree.nodes:
                if node.type == "BSDF_PRINCIPLED":
                    base_in = node.inputs.get("Base Color")
                    if base_in and base_in.is_linked:
                        from_node = base_in.links[0].from_node
                        if from_node.type == "TEX_IMAGE" and from_node.image:
                            albedo_img = from_node.image
                            break
    if albedo_img is None and bpy.data.images:
        albedo_img = bpy.data.images[0]

    graded_img = grade_albedo_image(albedo_img, TMP_TEX) if albedo_img else None

    clean_mat = bpy.data.materials.new(name="ShioriAnimeMat")
    clean_mat.use_nodes = True
    nt = clean_mat.node_tree
    nt.nodes.clear()
    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.78
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.15
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    if graded_img is not None:
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = graded_img
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])

    obj.data.materials.clear()
    obj.data.materials.append(clean_mat)

    # Purge unused original 4K images & materials so exported GLB stays tiny (~4MB!)
    for img in list(bpy.data.images):
        if img != graded_img:
            bpy.data.images.remove(img)

    # Create smooth hierarchical upper-body armature for natural 3D breathing, gaze & headpat
    arm_data = bpy.data.armatures.new("ShioriArmature")
    arm_obj = bpy.data.objects.new("ShioriArmature", arm_data)
    bpy.context.scene.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    H = TARGET_HEIGHT
    eb = arm_data.edit_bones

    def make_bone(name, head_z, tail_z, parent_bone=None):
        b = eb.new(name)
        b.head = (0.0, 0.0, head_z)
        b.tail = (0.0, 0.0, tail_z)
        if parent_bone is not None:
            b.parent = parent_bone
            b.use_connect = True
        return b

    b_hips = make_bone("hips", 0.0, 0.48 * H, None)
    b_spine = make_bone("spine", 0.48 * H, 0.60 * H, b_hips)
    b_chest = make_bone("chest", 0.60 * H, 0.75 * H, b_spine)
    b_neck = make_bone("neck", 0.75 * H, 0.805 * H, b_chest)
    make_bone("head", 0.805 * H, 0.98 * H, b_neck)

    bpy.ops.object.mode_set(mode="OBJECT")

    # Assign mathematically smooth, crease-free vertex weights along vertical body profile
    bone_names = ["hips", "spine", "chest", "neck", "head"]
    vgroups = {name: obj.vertex_groups.new(name=name) for name in bone_names}

    for v in obj.data.vertices:
        z_norm = v.co.z / H
        x_abs = abs(v.co.x)

        # Cumulative influence curves (strictly smooth & monotonic)
        w_above_hips = smoothstep(0.44, 0.56, z_norm)
        w_above_spine = smoothstep(0.56, 0.66, z_norm)
        # Head/neck influence tapers gently off shoulders (x_abs > 0.085) so shoulders stay steady when head turns!
        shoulder_mask = 1.0 - smoothstep(0.075, 0.145, x_abs)
        w_above_chest = smoothstep(0.73, 0.785, z_norm) * shoulder_mask
        w_head = smoothstep(0.775, 0.835, z_norm) * (1.0 - smoothstep(0.115, 0.18, x_abs))

        # Partition cumulative curves into positive weights summing strictly to 1.0
        v_head = w_head
        v_neck = max(0.0, w_above_chest - v_head)
        v_chest = max(0.0, w_above_spine - (v_head + v_neck))
        v_spine = max(0.0, w_above_hips - (v_head + v_neck + v_chest))
        v_hips = max(0.0, 1.0 - (v_head + v_neck + v_chest + v_spine))

        weights = {
            "hips": v_hips,
            "spine": v_spine,
            "chest": v_chest,
            "neck": v_neck,
            "head": v_head,
        }
        total = sum(weights.values()) or 1.0
        for name, w in weights.items():
            wn = w / total
            if wn > 0.001:
                vgroups[name].add([v.index], wn, "REPLACE")

    # Parent mesh to armature with Armature modifier
    obj.parent = arm_obj
    arm_mod = obj.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj

    # Export compressed glTF/GLB with JPEG albedo for ultra-fast load & tiny footprint
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_skins=True,
        export_image_format="JPEG",
        export_image_quality=90,
        export_draco_mesh_compression_enable=False,
    )

    if os.path.exists(TMP_TEX):
        os.remove(TMP_TEX)

    out_mb = Path(OUT_GLB).stat().st_size / (1024 * 1024)
    print(f"EXPORT_OK: {OUT_GLB} ({out_mb:.2f} MB)")


if __name__ == "__main__":
    main()
