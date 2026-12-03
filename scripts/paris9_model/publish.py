"""Publish measured wall cues and rectified street imagery in map coordinates."""

import argparse
from urllib.request import urlopen
import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import median
import numpy as np
from PIL import Image
from photo_review import OCCLUDED_BANDS
from common import ORIGIN, OUTPUT, local_xy, unpack, write_json

# Curated full elevations used by the four district viewpoints. Image derivatives live in OUTPUT.
EXAMPLES = [
    (
        "godot",
        6452,
        "34 rue Godot-de-Mauroy",
        "708318f6-6bf9-455b-abcc-13608f93bc64",
        [
            "e73552c0-9f97-425d-84d6-05ff0e6c410b",
            "cda5000f-0a97-4d77-8bd7-98a65d8dfe63",
        ],
    ),
    (
        "rochechouart",
        3134,
        "7 rue Marguerite-de-Rochechouart",
        "c323f886-a2da-45c9-b4de-3cc910af110a",
        [
            "e9aafb64-31ed-49b0-97a6-8810509383d1",
            "d8eedadd-b18a-43c0-bdf6-a5d8edc3a63f",
        ],
    ),
    (
        "londres",
        6865,
        "38 rue de Londres",
        "fb7e1274-02e1-437a-ae1d-b02c6af088b9",
        [
            "83e7e543-6ebe-4eb3-aa12-a4592662161b",
            "d833fb33-882f-4acb-82f2-d3581225cd46",
        ],
    ),
]


def as_lonlat(point):
    scale = 6371008.8 * math.cos(math.radians(ORIGIN[1]))
    x, y = point
    return [
        round(ORIGIN[0] + math.degrees(x / scale), 8),
        round(
            math.degrees(
                math.atan(
                    math.sinh(math.asinh(math.tan(math.radians(ORIGIN[1]))) + y / scale)
                )
            ),
            8,
        ),
    ]


def source(c):
    return dict(
        author=c[8] or "Panoramax",
        seq=c[9],
        date=c[10],
        license=c[11],
        viewer=c[12] or "https://panoramax.xyz",
    )


def publish(cache):
    db = json.loads((cache / "walls.json").read_text())
    old = unpack("facades.json.gz")
    district = set(db["district"])
    cams = db["cams"]
    faces = db["faces"]
    cues = defaultdict(list)
    for path in (cache / "observations").glob("*.json"):
        for fid, colour, spacing, coverage, k in json.loads(path.read_text()):
            if coverage >= 0.09:
                cues[fid].append((colour, spacing, k))
    sources = {}
    records = []
    used = set()
    for fid, (*wall, candidates) in enumerate(faces):
        obs = sorted(cues[fid], key=lambda o: candidates.index(o[2]))
        spacing = [m for _, m, _ in obs if m]
        colour = [round(median(v)) for v in zip(*(rgb for rgb, _, _ in obs))]
        rgb = sum(c << (16 - i * 8) for i, c in enumerate(colour))
        ks = [k for _, _, k in obs]
        used.update(ks)
        records.append([*wall, round(median(spacing) * 10) if spacing else 0, rgb, ks])
    shots = [cams[k][0] for k in sorted(used)]
    indexes = {k: i for i, k in enumerate(sorted(used))}
    for r in records:
        r[-1] = [indexes[k] for k in r[-1]]
    for k in used:
        sources[cams[k][0]] = source(cams[k])
    allcams = {c[0]: c for c in json.loads((cache / "cameras.json").read_text())}
    panels = []
    textures = []
    skip = set()

    def nearest_idx(face):
        ab = local_xy(np.array([face["a"], face["b"]])).ravel() * 10
        return min(
            (i for i, f in enumerate(faces) if f[0] == face["building"]),
            key=lambda i: np.linalg.norm(ab - faces[i][1:5]),
        )

    for f in old["faces"]:
        if f.get("kind") == "reconstruction":
            skip.add(nearest_idx(f))
    for slug, owner, address, original, extra in EXAMPLES:
        view = next(
            v
            for v in old["examples"]
            if v["name"]
            == {
                "godot": "Chaussée-d'Antin",
                "londres": "Saint-Georges",
                "rochechouart": "Rochechouart",
            }[slug]
        )
        f = min(
            (
                f
                for f in old["faces"]
                if f["building"] == owner and original in f["photos"]
            ),
            key=lambda f: np.linalg.norm(
                (np.array(f["a"]) + f["b"]) / 2 - view["center"]
            ),
        )
        ids = [original, *extra]
        for id in ids:
            if id in allcams:
                sources[id] = source(allcams[id])
            else:
                record = old["sources"][id].copy()
                if not record.get("license"):
                    url = f"https://api.panoramax.xyz/api/collections/{record['seq']}/items/{id}"
                    with urlopen(url, timeout=20) as response:
                        record["license"] = json.load(response)["properties"]["license"]
                sources[id] = record
        panels.append(
            dict(
                f,
                kind="reconstruction",
                address=address,
                photos=ids,
                uv=[0, 0, 1, 1],
                openings=[],
                page=len(textures),
            )
        )
        textures.append(slug + ".webp")
        skip.add(nearest_idx(f))
    size = 1024
    page = None
    x = y = row_h = 0

    def save_page():
        if page is None:
            return
        file = OUTPUT / textures[-1]
        page.save(file, quality=89)
        page.resize((256, 256), Image.Resampling.LANCZOS).save(
            file.with_name(file.stem + "-preview.webp"), quality=78
        )

    rectified = set()
    for file in sorted((cache / "reconstructed").glob("*.json")):
        fid = int(file.stem)
        if fid in skip:
            continue
        w, h, parts, ids = json.loads(file.read_text())
        f = faces[fid]
        a = np.array(f[1:3]) / 10
        b = np.array(f[3:5]) / 10
        delta = b - a
        normal = np.array([delta[1], -delta[0]]) / np.linalg.norm(delta)
        low, high = f[5] / 10, f[6] / 10
        for j, (x0, y0, x1, y1) in enumerate(parts):
            im = Image.open(file.with_name(f"{fid}-{j}.webp")).convert("RGB")
            iw, ih = im.size
            if x + iw + 4 > size:
                x = 0
                y += row_h
                row_h = 0
            if page is None or y + ih + 4 > size:
                save_page()
                textures.append(f"bays-{len(textures) - len(EXAMPLES)}.webp")
                page = Image.new("RGB", (size, size))
                x = y = row_h = 0
            px, py = x + 2, y + 2
            # Extrude two edge texels to protect boundaries under mip filtering.
            padded = np.pad(np.asarray(im), ((2, 2), (2, 2), (0, 0)), mode="edge")
            page.paste(Image.fromarray(padded), (x, y))
            x += iw + 4
            row_h = max(row_h, ih + 4)
            u0, u1 = [0.025 + 0.95 * q / w for q in (x0, x1)]
            z = lambda q: high - 0.2 - (high - 0.2 - low - 0.35) * q / h
            panels.append(
                dict(
                    kind="photo-band",
                    building=f[0],
                    a=as_lonlat(a + delta * u0 + normal * 0.19),
                    b=as_lonlat(a + delta * u1 + normal * 0.19),
                    z=[round(z(y1), 2), round(z(y0), 2)],
                    normal=np.round(normal, 5).tolist(),
                    page=len(textures) - 1,
                    uv=[
                        (px + 0.5) / size,
                        1 - (py + ih - 0.5) / size,
                        (px + iw - 0.5) / size,
                        1 - (py + 0.5) / size,
                    ],
                    photos=[cams[k][0] for k in ids],
                    openings=[],
                )
            )
            for k in ids:
                sources[cams[k][0]] = source(cams[k])
            rectified.add(fid)
    save_page()
    roofs = json.loads((OUTPUT / "roofs.json").read_text())
    roofs["materials"] = {
        i: p[1] for i, p in enumerate(db["periods"]) if p[1] in ("T", "M", "V")
    }
    (OUTPUT / "roofs.json").write_text(json.dumps(roofs, separators=(",", ":")))
    records.extend(json.loads((cache / "additional-walls.json").read_text()))
    measured = set(roofs["measured"])
    recovered = set(map(int, roofs["recovered"]))
    buildings = unpack("buildings.json.gz")["features"]
    in_district = [r for r in records if r[0] in district]
    counts = dict(
        volumes=len(district),
        raised=sum(
            i in recovered or buildings[i]["properties"]["h"] > 0 for i in district
        ),
        recovered=len(recovered & district),
        details=sum(
            n for i, n in roofs.get("details", {}).items() if int(i) in district
        ),
        roofs=len(measured & district),
        walls=len(in_district),
        modelled=len({r[0] for r in in_district}),
        observed=sum(bool(r[-1]) for r in in_district),
        multiview=sum(len(r[-1]) >= 2 for r in in_district),
        restored=len(rectified),
        authored=len(skip),
    )
    write_json(
        OUTPUT / "walls.json.gz",
        dict(
            walls=records,
            periods=[p[0] for p in db["periods"]],
            shots=shots,
            sources=sources,
            counts=counts,
            authored=sorted(skip),
        ),
    )
    # Keep one small survey for normal navigation. Per-face source links travel
    # with it, including standalone references used by the original corner model.
    page_ids = {}
    for f in old["faces"]:
        if f.get("kind") != "reconstruction":
            continue
        page = f["page"]
        if page not in page_ids:
            page_ids[page] = len(textures)
            textures.append("../" + old["textures"][page])
        panels.append(dict(f, page=page_ids[page]))
        for id in f["photos"]:
            sources.setdefault(id, old["sources"][id])
    views = []
    poses = {
        "Faubourg-Montmartre": (0.48, 31, 28),
        "Saint-Georges": (0.72, 31, 25),
        "Chaussée-d'Antin": (0.10, 24, 32),
        "Rochechouart": (0.72, 23, 26),
    }
    for view in old["examples"]:
        center = np.array(view["center"])
        face = min(
            (f for f in panels if f["kind"] == "reconstruction"),
            key=lambda f: np.linalg.norm((np.array(f["a"]) + f["b"]) / 2 - center),
        )
        blend, distance, lift = poses[view["name"]]
        scale = np.array([73200, 111200])
        delta = (np.array(view["camera"]) - center) * scale
        outward = (1 - blend) * delta / np.linalg.norm(delta) + blend * np.array(
            face["normal"]
        )
        outward /= np.linalg.norm(outward)
        target_z = face["z"][1] * 0.55
        views.append(
            dict(
                view,
                camera=np.round(center + outward * distance / scale, 8).tolist(),
                groundTarget=np.round(
                    center - outward * distance * target_z / lift / scale, 8
                ).tolist(),
                eyeHeight=round(lift + target_z, 2),
                setback=0,
            )
        )
    panels = [
        f
        for f in panels
        if f["kind"] != "photo-band"
        or (f["building"], *f["a"], f["photos"][0]) not in OCCLUDED_BANDS
    ]
    credits = {id: sources[id] for f in panels for id in f["photos"]}
    write_json(
        OUTPUT / "panels.json.gz",
        dict(
            faces=panels,
            textures=textures,
            examples=views,
            sources=credits,
            assetRoot="maquette/",
        ),
    )
    print(counts, len(panels), len(textures), "texture pages")


if __name__ == "__main__":
    args = argparse.ArgumentParser()
    args.add_argument("cache", type=Path)
    publish(args.parse_args().cache)
