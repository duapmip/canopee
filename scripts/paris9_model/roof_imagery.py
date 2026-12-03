"""Publish original IGN pixels on the sampled roof triangles, omitting unused surroundings."""

import gzip
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from common import OUTPUT, local_xy
from PIL import Image


def write_surface(name, image, bounds):
    source = np.asarray(image.convert("RGB"))
    height, width = source.shape[:2]
    data = gzip.decompress((OUTPUT / (name + ".bin.gz")).read_bytes())
    vertices, count = np.frombuffer(data, dtype="<u4", count=2)
    xy = (
        np.frombuffer(data, dtype="<i2", count=int(vertices) * 3, offset=8).reshape(
            -1, 3
        )[:, :2]
        / 10
    )
    triangles = np.frombuffer(
        data, dtype="<u4", count=int(count), offset=8 + int(vertices) * 6
    ).reshape(-1, 3)
    (w, s), (e, n) = local_xy(np.array(bounds).reshape(2, 2))
    pixels = np.rint((xy - [w, n]) * [width / (e - w), height / (s - n)]).astype("i4")
    mask = np.zeros((height, width), np.uint8)
    for tri in pixels[triangles]:
        cv2.fillConvexPoly(mask, tri, 255)
    # Reserve several metres for anisotropic taps and mipmaps beyond the eaves.
    # Only pixels too far away to contribute are replaced by low-frequency colour.
    border = max(12, round(4.5 * width / (e - w)))
    mask = cv2.dilate(
        mask,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * border + 1, 2 * border + 1)),
    )
    backdrop = cv2.resize(
        cv2.resize(
            source,
            (max(1, width // 80), max(1, height // 80)),
            interpolation=cv2.INTER_AREA,
        ),
        (width, height),
        interpolation=cv2.INTER_LINEAR,
    )
    packed = Image.fromarray(np.where(mask[:, :, None] > 0, source, backdrop))
    packed.thumbnail((3072, 3072), Image.Resampling.LANCZOS)
    packed.save(OUTPUT / (name + ".webp"), quality=85, method=5)
    # The overview is cheap and keeps neighbouring colours at coarsest mip levels.
    overview = image.copy()
    overview.thumbnail((256, 256), Image.Resampling.LANCZOS)
    overview.save(OUTPUT / (name + "-preview.webp"), quality=78)


def refresh(cache):
    from terrain import ortho

    cache.mkdir(parents=True, exist_ok=True)
    for group in json.loads((OUTPUT / "roofs.json").read_text())["groups"]:
        w, s, e, n = group["bounds"]
        # The manifest is on exact WMTS tile edges. Avoid fetching a neighbour
        # through floor/ceil rounding when recovering those same tile indices.
        image, bounds = ortho((w + 1e-8, s + 1e-8, e - 1e-8, n - 1e-8), cache)
        if not np.allclose(bounds, group["bounds"], rtol=0, atol=1e-8):
            raise ValueError(f"Shifted IGN grid on {group['name']}")
        write_surface(group["name"], image, bounds)
        print(group["name"], image.size, flush=True)


if __name__ == "__main__":
    refresh(Path(sys.argv[1]))
