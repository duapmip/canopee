# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2", "pillow", "shapely>=2.1", "pyproj", "opencv-python-headless", "scipy"]
# ///
"""uv run scripts/prepare-paris-9-model.py /path/to/cache [--stage STAGE]."""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).with_name("paris9_model")))
from sources import collect
from terrain import build
from elevations import setup, analyse
from photopanels import capture, fit
from publish import publish

if __name__ == "__main__":
    stages = {
        "sources": collect,
        "roofs": build,
        "walls": setup,
        "observations": analyse,
        "rectify": capture,
        "align": fit,
        "publish": publish,
    }
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--stage", choices=stages)
    args = parser.parse_args()
    for process in [stages[args.stage]] if args.stage else stages.values():
        process(args.cache)
