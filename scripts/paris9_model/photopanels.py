"""Align independent views, keep corroborated rectangular areas and reconstruct obscured bays."""

import argparse
import json
import math
import concurrent.futures
import itertools
from collections import defaultdict
from pathlib import Path
from urllib.request import urlopen
import cv2
import numpy as np
from elevations import rectify


def capture(cache, panoramic_only=False):
    db = json.loads((cache / "walls.json").read_text())
    faces = db["faces"]
    cams = db["cams"]
    district = set(db["district"])
    dest = cache / "patches"
    dest.mkdir(exist_ok=True)
    records = {
        k: [
            t
            for t in targets
            if len(faces[t[0]][-1]) >= 2 and faces[t[0]][0] in district
        ]
        for k, targets in db["observed"].items()
    }

    def fetch(item):
        k, targets = item
        if not targets:
            return
        if all((dest / f"{fid}-{k}.jpg").exists() for fid, *_ in targets):
            return
        c = cams[int(k)]
        if panoramic_only and c[4] < 300:
            return
        try:
            url = c[-1]
            if c[4] >= 300:
                item_url = (
                    f"https://api.panoramax.xyz/api/collections/{c[9]}/items/{c[0]}"
                )
                try:
                    url = json.load(urlopen(item_url, timeout=12))["assets"]["hd"][
                        "href"
                    ]
                except OSError:
                    pass
            for n in range(3):
                try:
                    blob = urlopen(url, timeout=18).read()
                    image = cv2.imdecode(
                        np.frombuffer(blob, "u1"),
                        cv2.IMREAD_REDUCED_COLOR_2 if c[4] >= 300 else cv2.IMREAD_COLOR,
                    )
                    if image is None:
                        raise ValueError("image missing")
                    break
                except (ValueError, OSError):
                    if n == 2:
                        raise
        except (ValueError, OSError):
            return
        for fid, aa, bb in targets:
            f = faces[fid]
            p = dest / f"{fid}-{k}.jpg"
            im, valid = rectify(
                c, np.array(aa), np.array(bb), f[5] / 10, f[6] / 10, image, 24
            )
            if np.mean(valid) < 0.12:
                continue
            im[~valid] = 0
            cv2.imwrite(str(p), im, [cv2.IMWRITE_JPEG_QUALITY, 88])

    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        list(pool.map(fetch, records.items()))
    print("rectified images", len(list(dest.glob("*.jpg"))), flush=True)


def evidence(a, b):
    def features(im):
        gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
        return cv2.SIFT_create(nfeatures=650).detectAndCompute(
            gray, (gray > 16).astype("u1") * 255
        )

    ka, da = features(a)
    kb, db = features(b)
    if da is None or db is None or min(len(da), len(db)) < 10:
        return None
    matches = cv2.BFMatcher().knnMatch(db, da, k=2)
    good = [
        pair[0]
        for pair in matches
        if len(pair) == 2 and pair[0].distance < 0.72 * pair[1].distance
    ]
    if len(good) < 10:
        return None
    pts = np.float32([kb[m.queryIdx].pt for m in good])
    dst = np.float32([ka[m.trainIdx].pt for m in good])
    affine, mask = cv2.estimateAffine2D(pts, dst, ransacReprojThreshold=3.5)
    if affine is None or mask.sum() < 9 or mask.mean() < 0.37:
        return None
    if not (0.62 < np.linalg.det(affine[:, :2]) < 1.6) or np.any(
        np.abs(affine[[0, 1], [1, 0]]) > 0.37
    ):
        return None
    supported = dst[mask.ravel().astype(bool)]
    h, w = a.shape[:2]
    if np.ptp(supported[:, 0]) < w * 0.27:
        return None
    moved = cv2.warpAffine(b, affine, (w, h))
    aa = cv2.GaussianBlur(a, (7, 7), 2).astype(float)
    bb = cv2.GaussianBlur(moved, (7, 7), 2).astype(float)
    reliable = (
        (a.max(2) > 30) & (moved.max(2) > 30) & (np.mean(abs(aa - bb), axis=2) < 30)
    )
    # Neither camera sees a blue sky pixel as masonry. Foliage cannot anchor an elevation.
    blue, green, red = a.transpose(2, 0, 1).astype(float)
    reliable &= ~((blue > red * 1.14) & (blue > green * 1.05) & (blue > 145))
    reliable &= ~((green > red * 1.18) & (green > blue * 1.12))
    reliable &= ~((np.min(a, axis=2) > 228) & (np.ptp(a, axis=2) < 14))
    region = np.zeros((h, w), "u1")
    hull = cv2.convexHull(supported.astype("i4"))
    cv2.fillConvexPoly(region, hull, 1)
    region = cv2.dilate(region, np.ones((25, 25), "u1"))
    reliable &= region.astype(bool)
    return reliable


def fit(cache):
    dest = cache / "reconstructed"
    dest.mkdir(exist_ok=True)
    db = json.loads((cache / "walls.json").read_text())
    rows = db["faces"]
    samples = defaultdict(list)
    for p in (cache / "patches").glob("*.jpg"):
        samples[int(p.stem.split("-")[0])].append(p)

    def process(item):
        fid, paths = item
        if len(paths) < 2:
            return
        paths.sort(key=lambda p: rows[fid][-1].index(int(p.stem.split("-")[1])))
        ims = [cv2.imread(str(p)) for p in paths]
        best = None
        for i in range(len(ims)):
            a = ims[i]
            h, w = a.shape[:2]
            score = np.zeros((h, w), bool)
            ids = {i}
            for j in range(len(ims)):
                if i == j:
                    continue
                match = evidence(a, ims[j])
                if match is not None:
                    score |= match
                    ids.add(j)
            if score.sum() < 150:
                continue
            length = (
                math.hypot(rows[fid][3] - rows[fid][1], rows[fid][4] - rows[fid][2])
                / 10
            )
            bays = max(1, round(length / 3))
            stories = max(1, round((rows[fid][6] - rows[fid][5]) / 33))
            # Preserve whole architecturally legible runs. Never cut out silhouettes around clutter.
            segments = []
            for story in range(stories):
                y0, y1 = round(h * story / stories), round(h * (story + 1) / stories)
                stable = []
                for bay in range(bays):
                    x0, x1 = round(w * bay / bays), round(w * (bay + 1) / bays)
                    if x1 - x0 < 8 or y1 - y0 < 7:
                        continue
                    quality = score[y0:y1, x0:x1].mean()
                    if quality >= 0.72 and np.min(a[y0:y1, x0:x1].max(2)) > 4:
                        stable.append(bay)
                for _, run in itertools.groupby(
                    enumerate(stable), lambda v: v[1] - v[0]
                ):
                    cells = [v[1] for v in run]
                    if len(cells) / bays < 0.38:
                        continue
                    segments.append(
                        [
                            round(w * cells[0] / bays),
                            y0,
                            round(w * (cells[-1] + 1) / bays),
                            y1,
                        ]
                    )
            area = sum((x1 - x0) * (y1 - y0) for x0, y0, x1, y1 in segments)
            if area and (best is None or area > best[0]):
                best = (
                    area,
                    a,
                    segments,
                    [int(paths[j].stem.split("-")[1]) for j in sorted(ids)],
                )
        if best is None:
            return
        _, im, segments, ids = best
        h, w = im.shape[:2]
        # Complete each restored storey using its own photographed bay spacing.
        for n, (x0, y0, x1, y1) in enumerate(segments):
            path = dest / f"{fid}-{n}.webp"
            cv2.imwrite(str(path), im[y0:y1, x0:x1], [cv2.IMWRITE_WEBP_QUALITY, 87])
        (dest / f"{fid}.json").write_text(json.dumps([w, h, segments, ids]))

    cv2.setNumThreads(1)
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        list(pool.map(process, samples.items()))
    print("photo-guided walls", len(list(dest.glob("*.json"))), flush=True)


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("stage", choices=["capture", "fit"])
    args.add_argument("cache", type=Path)
    a = args.parse_args()
    {"capture": capture, "fit": fit}[a.stage](a.cache)
