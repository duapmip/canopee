"""Estimate paired architectural openings on the actual rectified street photographs."""

import cv2
import numpy as np
from common import OUTPUT, local_xy, unpack, write_json
from PIL import Image
from publish import as_lonlat


def observed_frames(image, span, height):
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    h, w = gray.shape
    px, py = w / span, h / height
    if min(px, py) < 9:
        return []
    # Bridge the narrow mullions visible inside one opening.
    kernel = cv2.getStructuringElement(
        cv2.MORPH_RECT, (max(2, round(0.13 * px)), max(2, round(0.1 * py)))
    )
    contours = []
    for threshold in np.unique(
        np.clip(np.quantile(gray, [0.22, 0.32, 0.42, 0.52, 0.62]), 35, 178)
    ):
        dark = (gray < threshold).astype(np.uint8)
        mask = cv2.morphologyEx(dark, cv2.MORPH_CLOSE, kernel)
        found, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        contours.extend(found)
    candidates = []
    for contour in contours:
        x, y, b, d = cv2.boundingRect(contour)
        bw, dh = b / px, d / py
        if not (0.6 <= bw <= 1.95 and 0.95 <= dh <= 3 and 1.1 <= dh / bw <= 3.3):
            continue
        if cv2.contourArea(contour) < 0.66 * b * d:
            continue
        pad = max(2, round(0.12 * px))
        vpad = max(2, round(0.13 * py))
        if x < pad or y < vpad or x + b + pad > w or y + d + vpad > h:
            continue
        core = gray[y : y + d, x : x + b]
        edge = min(
            np.median(gray[y : y + d, x - pad : x]),
            np.median(gray[y : y + d, x + b : x + b + pad]),
            np.median(gray[y - vpad : y, x : x + b]),
        )
        if edge < np.median(core) + 17:
            continue
        candidates.append((x, y, b, d))

    def aligned(a, b):
        x, y, w, h = a
        xx, yy, ww, hh = b
        return (
            abs(y - yy) < 0.22 * py
            and abs(h - hh) < 0.29 * py
            and abs(w - ww) < 0.30 * px
            and 1.5 * px < abs(x - xx) < 5.3 * px
        )

    retained = []
    for rect in sorted(candidates, key=lambda b: -b[2] * b[3]):
        if not any(aligned(rect, other) for other in candidates):
            continue
        x, y, b, d = rect
        if any(
            min(x + b, xx + bb) > max(x, xx) and min(y + d, yy + dd) > max(y, yy)
            for xx, yy, bb, dd in retained
        ):
            continue
        retained.append(rect)
    return [
        [
            round(x / w, 5),
            round(1 - (y + d) / h, 5),
            round((x + b) / w, 5),
            round(1 - y / h, 5),
        ]
        for x, y, b, d in retained
    ]


def build():
    data = unpack("maquette/streetviews.json.gz")
    count = faces = 0
    for i, texture in enumerate(data["textures"]):
        with Image.open(OUTPUT / texture) as page:
            for f in data["faces"]:
                if f["page"] != i:
                    continue
                l, b, r, t = f["uv"]
                box = (
                    int(l * page.width),
                    int((1 - t) * page.height),
                    int(r * page.width) + 1,
                    int((1 - b) * page.height) + 1,
                )
                a, end = local_xy([f["a"], f["b"]])
                f["openings"] = observed_frames(
                    np.asarray(page.crop(box)),
                    np.linalg.norm(end - a),
                    f["z"][1] - f["z"][0],
                )
                count += len(f["openings"])
                faces += bool(f["openings"])
    data["examples"] = [v for v in data["examples"] if "facadeWall" not in v]
    for wall, name in [
        (44045, "Place Chavarche et Arpik Missakian"),
        (19423, "Rue du Faubourg Montmartre"),
    ]:
        face = next(
            (f for f in data["faces"] if f["wall"] == wall and f["openings"]), None
        )
        if face is None or any(v["name"] == name for v in data["examples"]):
            continue
        middle = local_xy([face["a"], face["b"]]).mean(axis=0)
        normal = np.array(face["normal"])
        distance = 15
        lift = distance * 0.48
        height = sum(face["z"]) / 2
        data["examples"].append(
            {
                "name": name,
                "facadeWall": wall,
                "center": as_lonlat(middle),
                "camera": as_lonlat(middle + normal * distance),
                "eyeHeight": height + lift,
                "groundTarget": as_lonlat(middle - normal * distance * height / lift),
                "setback": 0,
            }
        )
    write_json(OUTPUT / "streetviews.json.gz", data)
    print(count, "probable openings on", faces, "photographed walls")


if __name__ == "__main__":
    build()
