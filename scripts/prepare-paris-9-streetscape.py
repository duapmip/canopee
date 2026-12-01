# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2", "pillow", "shapely>=2.1", "pyproj", "opencv-python-headless", "scipy"]
# ///
"""uv run scripts/prepare-paris-9-streetscape.py /path/to/cache [--stage trees|streets|materials]."""

import argparse
import concurrent.futures
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).with_name("paris9_model")))
from common import DATA
from streetscape import streets, materials, request
from tree_surveys import build as silhouettes
from leaf_cards import build as foliage

MODELS = (
    "plane-tree",
    "horse-chestnut",
    "silver-birch",
    "sugar-maple",
    "grey-alder",
    "apple-tree",
    "ginkgo-tree",
    "european-beech",
    "olive-tree",
    "scots-pine",
)


def trees(cache):
    folder = DATA / "arbres"
    folder.mkdir(exist_ok=True)

    def model(slug):
        url = f"https://tevy.dev/models/{slug}/v1/lod2.glb"
        blob = request(url)
        if blob[:4] != b"glTF":
            raise ValueError(f"Invalid model at {url}")
        (folder / (slug + ".glb")).write_bytes(blob)

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        list(pool.map(model, MODELS))
    foliage()
    silhouettes(cache)


if __name__ == "__main__":
    stages = {"trees": trees, "streets": streets, "materials": materials}
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache", type=Path)
    p.add_argument("--stage", choices=stages)
    args = p.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    for process in [stages[args.stage]] if args.stage else stages.values():
        process(args.cache)
