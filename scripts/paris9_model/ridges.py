"""Find convex intersections between fitted LiDAR roof planes, using quantized vertices."""

import gzip
import json
import struct

import numpy as np
from common import OUTPUT, write_json


def build():
    index = json.loads((OUTPUT / "roofs.json").read_text())
    skip = set(json.loads((OUTPUT / "garnier.json").read_text())["owners"])
    planar = set(index["planar"]) - skip
    segments = []
    for group in index["groups"]:
        blob = gzip.decompress((OUTPUT / (group["name"] + ".bin.gz")).read_bytes())
        n, k = struct.unpack_from("<II", blob)
        v = np.frombuffer(blob, "<i2", 3 * n, 8).reshape(-1, 3)
        idx = np.frombuffer(blob, "<u4", k, 8 + 6 * n).reshape(-1, 3)
        start = 0
        for end, owner in group["triangleEnds"]:
            faces = idx[start:end]
            start = end
            if owner not in planar:
                continue
            vertices, f = np.unique(
                v[faces].reshape(-1, 3), axis=0, return_inverse=True
            )
            f = f.reshape(-1, 3)
            pts = vertices[f].astype(float)
            norms = np.cross(pts[:, 1] - pts[:, 0], pts[:, 2] - pts[:, 0])
            norms *= np.where(norms[:, 2:3] < 0, -1.0, 1.0)
            norms /= np.maximum(np.linalg.norm(norms, axis=1)[:, None], 1e-8)
            pending = {}
            for face, (a, b, c) in enumerate(f):
                if norms[face, 2] < 0.22:
                    continue
                for i, j, opp in [(a, b, c), (b, c, a), (c, a, b)]:
                    edge = (min(i, j), max(i, j))
                    prev = pending.pop(edge, None)
                    if prev is None:
                        pending[edge] = face
                        continue
                    cosine = np.dot(norms[prev], norms[face])
                    if not 0.25 < cosine < 0.969:
                        continue
                    delta = vertices[opp] - vertices[i]
                    if np.dot(delta, norms[prev]) >= -1.0:
                        continue
                    if np.linalg.norm(vertices[j, :2] - vertices[i, :2]) < 10:
                        continue
                    segments.append(
                        [
                            *vertices[i].tolist(),
                            *vertices[j].tolist(),
                            int(index["materials"].get(str(owner)) == "T"),
                        ]
                    )
    write_json(OUTPUT / "ridge-lines.json.gz", segments)
    print(len(segments), "ridge segments")


if __name__ == "__main__":
    build()
