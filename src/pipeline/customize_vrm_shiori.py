"""Non-destructive VRM 0.x texture & MToon customization pipeline for Shiori Desktop Pet.

Preserves 100% of humanoid bones, BlendShape/PerfectSync expressions, eye LookAt,
and SpringBone physics while recoloring hair, iris, eyebrows, and selected garment
textures to match Shiori's signature sakura-pink hair & warm amber-brown eyes.
"""

from __future__ import annotations

import io
import json
import struct
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image


# ==================== COLOR SCIENCE HELPERS ====================

def rgb_to_hsv_np(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized RGB [0..1] -> HSV [0..1]."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    maxc = np.maximum(np.maximum(r, g), b)
    minc = np.minimum(np.minimum(r, g), b)
    v = maxc
    deltac = maxc - minc
    s = np.where(maxc > 1e-6, deltac / np.maximum(maxc, 1e-6), 0.0)
    rc = np.where(deltac > 1e-6, (maxc - r) / np.maximum(deltac, 1e-6), 0.0)
    gc = np.where(deltac > 1e-6, (maxc - g) / np.maximum(deltac, 1e-6), 0.0)
    bc = np.where(deltac > 1e-6, (maxc - b) / np.maximum(deltac, 1e-6), 0.0)
    h = np.where(
        deltac <= 1e-6,
        0.0,
        np.where(
            r == maxc,
            bc - gc,
            np.where(g == maxc, 2.0 + rc - bc, 4.0 + gc - rc),
        ),
    )
    h = (h / 6.0) % 1.0
    return h, s, v


def gradient_map(t: np.ndarray, stops: list[tuple[float, tuple[int, int, int]]]) -> np.ndarray:
    """Piecewise-linear RGB gradient lookup for normalized luminance t in [0..1]."""
    tc = np.clip(t, 0.0, 1.0)
    out = np.zeros(tc.shape + (3,), dtype=np.float32)
    for i in range(len(stops) - 1):
        p0, c0 = stops[i]
        p1, c1 = stops[i + 1]
        c0_arr = np.array(c0, dtype=np.float32) / 255.0
        c1_arr = np.array(c1, dtype=np.float32) / 255.0
        mask = (tc >= p0) & (tc <= p1) if i == len(stops) - 2 else (tc >= p0) & (tc < p1)
        alpha = np.clip((tc - p0) / max(p1 - p0, 1e-6), 0.0, 1.0)[..., None]
        seg = c0_arr * (1.0 - alpha) + c1_arr * alpha
        out = np.where(mask[..., None], seg, out)
    return out


# Shiori signature sakura-pink hair gradient (warm rose shadow -> #EFC2BB main -> peach-white gloss)
SAKURA_HAIR_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (0.00, (148, 96, 98)),
    (0.28, (206, 146, 145)),
    (0.62, (239, 194, 187)),
    (0.88, (252, 226, 221)),
    (1.00, (255, 248, 246)),
]

# Shiori warm amber-brown iris gradient (deep cocoa pupil -> warm tea amber -> honey-peach lower glow)
AMBER_IRIS_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (0.00, (56, 33, 33)),
    (0.26, (108, 66, 62)),
    (0.55, (164, 108, 98)),
    (0.80, (216, 160, 138)),
    (0.94, (244, 214, 198)),
    (1.00, (255, 247, 242)),
]

# Classic deep slate-navy JK skirt/collar gradient (pairs crisply with sakura pink hair & white shirt)
SLATE_NAVY_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (0.00, (44, 56, 72)),
    (0.38, (72, 92, 112)),
    (0.72, (106, 128, 148)),
    (1.00, (158, 176, 192)),
]

# Warm cocoa loafer gradient
COCOA_SHOE_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (0.00, (52, 34, 30)),
    (0.45, (98, 67, 58)),
    (0.82, (148, 108, 95)),
    (1.00, (198, 168, 155)),
]


def recolor_hair_sakura(
    im: Image.Image,
    *,
    strength: float = 1.0,
    keep_white_thresh: float | None = None,
    protect_bottom_red: bool = False,
) -> Image.Image:
    """Recolor hair texture to Shiori's sakura pink while preserving strand shading & gloss."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    h, s, v = rgb_to_hsv_np(rgb)

    valid = alpha > 0.1
    if keep_white_thresh is not None:
        valid = valid & ~((lum > keep_white_thresh) & (s < 0.12))

    if np.any(valid):
        lo = float(np.percentile(lum[valid], 3))
        hi = float(np.percentile(lum[valid], 98))
        raw_span = hi - lo
        if raw_span < 0.14:
            # Flat-colored anime hair texture (e.g. Miike / Neko Maid): anchor around core sakura pink t=0.62
            med = float(np.median(lum[valid]))
            t = np.clip(0.62 + (lum - med) * 2.2, 0.25, 0.94)
        else:
            t = np.clip((lum - lo) / raw_span, 0.0, 1.0)
            # Keep light hair airy rather than muddy
            t = np.power(t, 0.86)
    else:
        t = lum

    mapped = gradient_map(t, SAKURA_HAIR_STOPS)

    mask = np.full(lum.shape, strength, dtype=np.float32)
    if keep_white_thresh is not None:
        white_w = np.clip((lum - keep_white_thresh) / 0.12, 0.0, 1.0) * np.clip((0.18 - s) / 0.12, 0.0, 1.0)
        mask = mask * (1.0 - white_w)

    if protect_bottom_red:
        # In Flow's Hair_Atlas, the bottom-left strip contains the twin-bun ribbons (high-saturation red)
        H, W = lum.shape
        yy = np.linspace(0.0, 1.0, H, dtype=np.float32)[:, None]
        xx = np.linspace(0.0, 1.0, W, dtype=np.float32)[None, :]
        is_red_ribbon = (yy > 0.50) & (xx < 0.45) & (s > 0.52) & ((h < 0.05) | (h > 0.94)) & (rgb[..., 1] < 0.46)
        # Shift those red ribbons softly to dusty slate-rose instead of washing them into hair pink
        ribbon_mapped = gradient_map(np.clip(lum * 1.15, 0.0, 1.0), SLATE_NAVY_STOPS)
        mapped = np.where(is_red_ribbon[..., None], ribbon_mapped, mapped)
        mask = np.where(is_red_ribbon, 0.90, mask)

    out_rgb = rgb * (1.0 - mask[..., None]) + mapped * mask[..., None]
    out = np.concatenate([np.clip(out_rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def recolor_iris_amber(im: Image.Image, *, warm_highlight_preserve: float = 0.85) -> Image.Image:
    """Recolor anime iris texture to Shiori's warm amber-brown while preserving specular stars."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    _, s, v = rgb_to_hsv_np(rgb)

    valid = alpha > 0.15
    # Protect crisp white specular dots & stars so eyes stay sparkling
    spec_mask = np.clip((v - warm_highlight_preserve) / 0.13, 0.0, 1.0) * np.clip((0.26 - s) / 0.18, 0.0, 1.0)

    colored_valid = valid & (spec_mask < 0.5)
    if np.any(colored_valid):
        lo = float(np.percentile(lum[colored_valid], 4))
        hi = float(np.percentile(lum[colored_valid], 96))
        span = max(hi - lo, 0.22)
        t = np.clip((lum - lo) / span, 0.0, 1.0)
        t = np.power(t, 0.92)
    else:
        t = lum

    mapped = gradient_map(t, AMBER_IRIS_STOPS)
    blend = (1.0 - spec_mask)[..., None]
    out_rgb = mapped * blend + rgb * (1.0 - blend)
    out = np.concatenate([np.clip(out_rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def recolor_highlight_warm(im: Image.Image) -> Image.Image:
    """Shift colored eye-highlight overlays (e.g. green glow in alchemy) to warm peach-amber."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    _, s, v = rgb_to_hsv_np(rgb)
    # Keep pure white sparkle untouched, shift colored haze to warm golden peach
    tint_w = np.clip((s - 0.08) / 0.25, 0.0, 1.0)
    warm = np.stack([
        np.clip(lum * 1.12 + 0.08, 0.0, 1.0),
        np.clip(lum * 0.90 + 0.04, 0.0, 1.0),
        np.clip(lum * 0.78 + 0.02, 0.0, 1.0),
    ], axis=-1)
    out_rgb = rgb * (1.0 - tint_w[..., None]) + warm * tint_w[..., None]
    out = np.concatenate([np.clip(out_rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def recolor_brow_warm(im: Image.Image) -> Image.Image:
    """Tint eyebrows to Shiori's soft warm rose-brown (#916863)."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    target = np.array([154 / 255.0, 110 / 255.0, 104 / 255.0], dtype=np.float32)
    scale = np.clip(0.55 + lum * 0.65, 0.45, 1.15)[..., None]
    out_rgb = np.clip(target * scale, 0.0, 1.0)
    out = np.concatenate([out_rgb, alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def recolor_saturated_regions(
    im: Image.Image,
    stops: list[tuple[float, tuple[int, int, int]]],
    *,
    sat_threshold: float = 0.16,
    strength: float = 1.0,
) -> Image.Image:
    """Recolor only saturated cloth regions (collars, ribbons, skirts) while keeping whites pure."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    _, s, _ = rgb_to_hsv_np(rgb)

    sat_w = np.clip((s - sat_threshold) / 0.14, 0.0, 1.0) * strength
    valid = (alpha > 0.1) & (s > sat_threshold)
    if np.any(valid):
        lo = float(np.percentile(lum[valid], 4))
        hi = float(np.percentile(lum[valid], 97))
        span = max(hi - lo, 0.18)
        t = np.clip((lum - lo) / span, 0.0, 1.0)
    else:
        t = lum

    mapped = gradient_map(t, stops)
    out_rgb = rgb * (1.0 - sat_w[..., None]) + mapped * sat_w[..., None]
    out = np.concatenate([np.clip(out_rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


def recolor_full_gradient(
    im: Image.Image,
    stops: list[tuple[float, tuple[int, int, int]]],
    *,
    strength: float = 1.0,
) -> Image.Image:
    """Map entire texture luminance through a clean gradient (e.g. pleated skirt, shoes, ribbon)."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32) / 255.0
    rgb = arr[..., :3]
    alpha = arr[..., 3]
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    valid = alpha > 0.1
    if np.any(valid):
        lo = float(np.percentile(lum[valid], 3))
        hi = float(np.percentile(lum[valid], 97))
        span = max(hi - lo, 0.18)
        t = np.clip((lum - lo) / span, 0.0, 1.0)
    else:
        t = lum
    mapped = gradient_map(t, stops)
    out_rgb = rgb * (1.0 - strength) + mapped * strength
    out = np.concatenate([np.clip(out_rgb, 0.0, 1.0), alpha[..., None]], axis=-1)
    return Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA")


# Soft sakura-blush rose dress gradient for Flow's sailor one-piece (less neon coral, more refined pastel)
SOFT_BLUSH_DRESS_STOPS: list[tuple[float, tuple[int, int, int]]] = [
    (0.00, (164, 102, 114)),
    (0.40, (214, 148, 158)),
    (0.75, (238, 186, 192)),
    (1.00, (252, 228, 230)),
]


# ==================== NON-DESTRUCTIVE GLB / VRM PATCHER ====================

def patch_vrm(
    src_path: Path,
    dst_path: Path,
    *,
    title: str,
    image_transforms: dict[int, Callable[[Image.Image], Image.Image]],
    material_vec_overrides: dict[int, dict[str, list[float]]] | None = None,
) -> None:
    """Replace targeted PNG textures inside a VRM 0.x GLB without altering geometry/bones/SpringBones."""
    raw = src_path.read_bytes()
    magic, version, _total_len = struct.unpack_from("<4sII", raw, 0)
    assert magic == b"glTF" and version == 2, f"Not a valid GLB: {src_path}"

    json_len, json_type = struct.unpack_from("<II", raw, 12)
    assert json_type == 0x4E4F534A, "Missing JSON chunk"
    gltf = json.loads(raw[20 : 20 + json_len].decode("utf-8"))

    bin_hdr_off = 20 + json_len
    bin_len, bin_type = struct.unpack_from("<II", raw, bin_hdr_off)
    assert bin_type == 0x004E4942, "Missing BIN chunk"
    bin_data = raw[bin_hdr_off + 8 : bin_hdr_off + 8 + bin_len]

    # Also auto-discover any distinct _ShadeTexture image paired with a transformed _MainTex!
    expanded_transforms = dict(image_transforms)
    vrm_ext = gltf.get("extensions", {}).get("VRM", {})
    textures = gltf.get("textures", [])
    for mp in vrm_ext.get("materialProperties", []):
        tp = mp.get("textureProperties", {})
        mt = tp.get("_MainTex")
        st = tp.get("_ShadeTexture")
        if mt is not None and st is not None:
            mt_img = textures[mt]["source"]
            st_img = textures[st]["source"]
            if mt_img in image_transforms and st_img not in expanded_transforms:
                print(f"  [auto-sync ShadeTexture] {mp.get('name')}: img{st_img} synced with img{mt_img}")
                expanded_transforms[st_img] = image_transforms[mt_img]

    # Update VRM meta title locally while keeping original author/license credits intact
    if "meta" in vrm_ext:
        orig_title = vrm_ext["meta"].get("title", "")
        vrm_ext["meta"]["title"] = f"{title} (Shiori custom / base: {orig_title})"

    if material_vec_overrides:
        mps = vrm_ext.get("materialProperties", [])
        for mat_idx, overrides in material_vec_overrides.items():
            if 0 <= mat_idx < len(mps):
                vp = mps[mat_idx].setdefault("vectorProperties", {})
                for k, v in overrides.items():
                    vp[k] = v

    # Soften overly harsh blue shade tints on white cloth where needed; keep all original MToon setups intact
    # Build new BIN buffer by copying untouched bufferViews and replacing only transformed image bufferViews
    bv_list = gltf["bufferViews"]
    img_bv_to_img_idx: dict[int, int] = {}
    for img_idx in expanded_transforms:
        bv_idx = gltf["images"][img_idx]["bufferView"]
        img_bv_to_img_idx[bv_idx] = img_idx

    new_chunks: list[bytes] = []
    cur_off = 0
    for bv_idx, bv in enumerate(bv_list):
        old_off = bv.get("byteOffset", 0)
        old_len = bv["byteLength"]
        chunk = bin_data[old_off : old_off + old_len]

        if bv_idx in img_bv_to_img_idx:
            img_idx = img_bv_to_img_idx[bv_idx]
            fn = expanded_transforms[img_idx]
            im = Image.open(io.BytesIO(chunk))
            edited = fn(im)
            buf_io = io.BytesIO()
            edited.save(buf_io, format="PNG", optimize=True)
            chunk = buf_io.getvalue()
            gltf["images"][img_idx]["mimeType"] = "image/png"

        # 4-byte align every bufferView offset per glTF 2.0 spec
        pad = (4 - (cur_off % 4)) % 4
        if pad:
            new_chunks.append(b"\x00" * pad)
            cur_off += pad

        bv["byteOffset"] = cur_off
        bv["byteLength"] = len(chunk)
        new_chunks.append(chunk)
        cur_off += len(chunk)

    # Pad final BIN chunk to 4-byte boundary
    end_pad = (4 - (cur_off % 4)) % 4
    if end_pad:
        new_chunks.append(b"\x00" * end_pad)
        cur_off += end_pad

    new_bin = b"".join(new_chunks)
    gltf["buffers"][0]["byteLength"] = len(new_bin)

    new_json_bytes = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(new_json_bytes) % 4)) % 4
    if json_pad:
        new_json_bytes += b" " * json_pad

    total_len = 12 + 8 + len(new_json_bytes) + 8 + len(new_bin)
    out_bytes = (
        struct.pack("<4sII", b"glTF", 2, total_len)
        + struct.pack("<II", len(new_json_bytes), 0x4E4F534A)
        + new_json_bytes
        + struct.pack("<II", len(new_bin), 0x004E4942)
        + new_bin
    )
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_bytes(out_bytes)
    print(f"OK: {dst_path.name} ({len(out_bytes) / 1048576:.2f} MB) <- {src_path.name}")


def main() -> None:
    vrm_root = Path(r"E:\Gemini\Shiori-Desktop-Pet\assets\vrm")
    orig_dir = vrm_root / "_originals"

    def resolve_src(rel_in_orig: str, rel_in_root: str) -> Path:
        p1 = orig_dir / rel_in_orig
        if p1.exists():
            return p1
        return vrm_root / rel_in_root

    # 1. Shiori 01: Twin-Bun Sailor (Flow Ver3 PerfectSync No-Outer — 70 expressions, 31 SpringBones!)
    patch_vrm(
        vrm_root / r"コンプリート版\コンプリート版\VRM\アウターナシ\フロウVer3_PS版(アウターなし).vrm",
        vrm_root / "shiori_01_sailor_twinbun.vrm",
        title="Shiori Twin-Bun Sailor",
        image_transforms={
            0: lambda im: recolor_hair_sakura(im, strength=0.68, protect_bottom_red=True),
            3: lambda im: recolor_iris_amber(im, warm_highlight_preserve=0.84),
            7: recolor_brow_warm,
            11: lambda im: recolor_full_gradient(im, COCOA_SHOE_STOPS, strength=0.92),
            13: lambda im: recolor_saturated_regions(im, SOFT_BLUSH_DRESS_STOPS, sat_threshold=0.14, strength=0.82),
            16: lambda im: recolor_full_gradient(im, SLATE_NAVY_STOPS, strength=0.92),
        },
    )

    # 2. Shiori 02: Magic Academy Twin-Tails (Mayura — deep navy & gold academy uniform + red ribbons!)
    patch_vrm(
        resolve_src("2302769935609780902.vrm", "2302769935609780902.vrm"),
        vrm_root / "shiori_02_magic_academy.vrm",
        title="Shiori Magic Academy",
        image_transforms={
            2: lambda im: recolor_iris_amber(im, warm_highlight_preserve=0.84),
            7: recolor_brow_warm,
            22: lambda im: recolor_hair_sakura(im, strength=0.95),
            24: lambda im: recolor_hair_sakura(im, strength=0.95),
            26: lambda im: recolor_hair_sakura(im, strength=0.95),
            32: lambda im: recolor_hair_sakura(im, strength=0.95),
        },
    )

    # 3. Shiori 03: Alchemy Dress (Mayura — ethereal pastel violet-blue alchemy dress + ahoge!)
    patch_vrm(
        resolve_src("7315531741030483484.vrm", "7315531741030483484.vrm"),
        vrm_root / "shiori_03_alchemy_dress.vrm",
        title="Shiori Alchemy Dress",
        image_transforms={
            2: lambda im: recolor_iris_amber(im, warm_highlight_preserve=0.84),
            3: recolor_highlight_warm,
            7: recolor_brow_warm,
            19: lambda im: recolor_hair_sakura(im, strength=0.96),
            21: lambda im: recolor_hair_sakura(im, strength=0.96),
            25: lambda im: recolor_hair_sakura(im, strength=0.96),
            27: lambda im: recolor_hair_sakura(im, strength=0.96),
        },
    )

    # 4. Shiori 04: Sailor Coat Maiden (Miike — straight air-bangs + slate-navy JK sailor + white coat!)
    patch_vrm(
        resolve_src("2073027579534857432.vrm", "2073027579534857432.vrm"),
        vrm_root / "shiori_04_sailor_coat.vrm",
        title="Shiori Sailor Coat",
        image_transforms={
            3: lambda im: recolor_iris_amber(im, warm_highlight_preserve=0.85),
            8: recolor_brow_warm,
            13: lambda im: recolor_hair_sakura(im, strength=0.96),
            15: lambda im: recolor_saturated_regions(im, SLATE_NAVY_STOPS, sat_threshold=0.14, strength=0.95),
            16: lambda im: recolor_full_gradient(im, SLATE_NAVY_STOPS, strength=0.95),
            17: lambda im: recolor_full_gradient(im, COCOA_SHOE_STOPS, strength=0.92),
            19: lambda im: recolor_hair_sakura(im, strength=0.96),
            20: lambda im: recolor_hair_sakura(im, strength=0.96),
        },
        material_vec_overrides={
            9: {
                "_EmissionColor": [0.30, 0.22, 0.23, 1.0],
                "_OutlineColor": [0.58, 0.39, 0.41, 1.0],
            },
            14: {
                "_EmissionColor": [0.22, 0.16, 0.17, 1.0],
                "_OutlineColor": [0.58, 0.39, 0.41, 1.0],
            },
        },
    )

    # 5. Shiori 05: Classic Neko Maid (Yakushin — black & white maid dress + sakura pink cat ears!)
    patch_vrm(
        resolve_src("7425215522139415849.vrm", "7425215522139415849.vrm"),
        vrm_root / "shiori_05_neko_maid.vrm",
        title="Shiori Neko Maid",
        image_transforms={
            3: lambda im: recolor_iris_amber(im, warm_highlight_preserve=0.86),
            8: recolor_brow_warm,
            16: lambda im: recolor_hair_sakura(im, strength=0.72, keep_white_thresh=0.86),
            17: lambda im: recolor_hair_sakura(im, strength=0.72, keep_white_thresh=0.86),
            18: lambda im: recolor_hair_sakura(im, strength=0.78, keep_white_thresh=0.90),
        },
    )


if __name__ == "__main__":
    main()
