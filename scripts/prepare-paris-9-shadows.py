# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy>=2", "scipy", "shapely>=2.1,<3", "pyproj", "Pillow", "opencv-python-headless"]
# ///
"""Publish the map's hourly shadows and the sidewalk solar exposure grid."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "paris9_model"))
from exposure import build

if __name__ == "__main__":
    build()
