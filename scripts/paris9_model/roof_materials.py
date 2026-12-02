"""Build the metre-scaled roof albedo and tangent-normal/roughness atlases."""

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

import numpy as np
from common import OUTPUT
from PIL import Image, ImageOps

SIZE = 1024
MATERIALS = {
    "slate": "roof_slates_02",
    "clay": "clay_roof_tiles",
    "metal": "metal_plate",
}


def fetch(url):
    with urlopen(
        Request(url, headers={"User-Agent": "Canopee-Paris9/1.0"}), timeout=60
    ) as response:
        return response.read()


def build(cache):
    cache.mkdir(parents=True, exist_ok=True)
    colors = Image.new("RGB", (2 * SIZE, 2 * SIZE), (140, 145, 150))
    normals = Image.new("RGB", colors.size, (128, 128, 165))

    def material(item):
        kind, asset = item
        desc = json.loads(fetch("https://api.polyhaven.com/files/" + asset))

        def component(key, mode):
            key = next(k for k in desc if k.lower() in key)
            path = cache / (asset + "-" + key + ".jpg")
            if not path.exists():
                path.write_bytes(fetch(desc[key]["1k"]["jpg"]["url"]))
            return (
                Image.open(path)
                .convert(mode)
                .resize((SIZE, SIZE), Image.Resampling.LANCZOS)
            )

        color = component(("diffuse", "diff", "color"), "RGB")
        normal = component(("nor_gl",), "RGB")
        rough = component(("rough", "roughness"), "L")
        if kind == "metal":
            # Neutral patina with rolled standing seams. Four 57 cm sheets per tile.
            y, x = np.mgrid[0:SIZE, 0:SIZE] / SIZE
            grain = np.asarray(ImageOps.grayscale(color), dtype=float) / 255
            seam = (4 * x + 0.5) % 1 - 0.5
            lap = (y + 0.5 * (np.floor(4 * x + 0.5) % 2) + 0.5) % 1 - 0.5
            height = 0.027 * np.exp(-((seam / 0.027) ** 2)) + 0.007 * np.exp(
                -((lap / 0.009) ** 2)
            )
            dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * SIZE / (2 * 2.28)
            dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * SIZE / (2 * 2.28)
            inv = 1 / np.sqrt(1 + dx * dx + dy * dy)
            normal = Image.fromarray(
                np.uint8(127.5 * (1 + np.stack((-dx * inv, dy * inv, inv), axis=2)))
            )
            patina = np.clip(grain - np.mean(grain), -0.45, 0.45) * 37
            stripe = 2.2 * np.cos(2 * np.pi * x) + 1.5 * np.sin(4 * np.pi * x)
            color = Image.fromarray(
                np.uint8(np.array([153, 163, 168]) + (patina + stripe)[:, :, None])
            )
            rough = Image.fromarray(np.uint8(np.clip(134 + patina * 1.1, 85, 195)))
        return kind, color, Image.merge("RGB", (*normal.split()[:2], rough))

    with ThreadPoolExecutor(max_workers=3) as pool:
        for kind, c, n in pool.map(material, MATERIALS.items()):
            # WebGL uploads with flipY. Zinc bottom left, slate bottom right, tile top left.
            box = {"metal": (0, SIZE), "slate": (SIZE, SIZE), "clay": (0, 0)}[kind]
            colors.paste(c, box)
            normals.paste(n, box)
    colors.save(OUTPUT / "roof-colors.webp", quality=94, method=5)
    normals.save(OUTPUT / "roof-normals.webp", quality=95, method=5)


if __name__ == "__main__":
    build(Path(sys.argv[1]))
