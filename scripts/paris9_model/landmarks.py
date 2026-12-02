"""Fit credited photographs to surveyed Paris 9 wall segments, keeping their own image coordinates."""

import itertools
import sys
from pathlib import Path

import cv2
import numpy as np
from common import OUTPUT, unpack, write_json
from PIL import Image
from publish import as_lonlat

# Control points are expressed on the indicated reference-size photograph, not screen coordinates.
VIEWS = {
    "courArchive": (
        "Façade sur cour, Mairie du IXe arrondissement, ancien hôtel Aguado, 6 rue Drouot, 9ème arrondissement, Paris. 29 septemb, PH29450.jpg",
        "Charles Lansiaux, Musée Carnavalet",
        "archive PH29450",
        "CC0",
        "https://creativecommons.org/publicdomain/zero/1.0/",
        (693, 523),
    ),
    "tambour": (
        "Opéra Garnier grand dôme.jpg",
        "Delmaet & Durandelle",
        "1870",
        "CC0",
        "https://creativecommons.org/publicdomain/zero/1.0/",
        (400, 303),
    ),
    "garnier": (
        "Paris Opera full frontal architecture, May 2009.jpg",
        "Peter Rivera",
        "2009-05",
        "CC BY 2.0",
        "https://creativecommons.org/licenses/by/2.0/",
        (800, 538),
    ),
    "cour": (
        "ParisMairie9ème.JPG",
        "Gérard Janot",
        "2006",
        "CC BY-SA 3.0",
        "https://creativecommons.org/licenses/by-sa/3.0/",
        (693, 520),
    ),
    "jardin": (
        "Mairie 9 - Vue côté jardin.jpg",
        "FLLL",
        "2011-12",
        "CC BY-SA 3.0",
        "https://creativecommons.org/licenses/by-sa/3.0/",
        (693, 520),
    ),
    "portail": (
        "Paris 9 - Mairie 9 - 6 rue Drouot -935.JPG",
        "MOSSOT",
        "2011-04",
        "CC BY 3.0",
        "https://creativecommons.org/licenses/by/3.0/",
        (390, 520),
    ),
}


def build(cache):
    from hashlib import md5
    from urllib.parse import quote
    from urllib.request import urlretrieve

    walls = unpack("maquette/walls.json.gz")["walls"]
    faces = []
    textures = []
    examples = []
    sources = {}
    images = {}
    for slug, (file, author, date, license, url, reference) in VIEWS.items():
        name = file.replace(" ", "_")
        encoded = quote(name)
        digest = md5(name.encode()).hexdigest()
        site = "https://commons.wikimedia.org/wiki/File:" + encoded
        path = cache / (slug + ".jpg")
        if not path.exists():
            urlretrieve(
                f"https://upload.wikimedia.org/wikipedia/commons/{digest[0]}/{digest[:2]}/{encoded}",
                path,
            )
        images[slug] = (Image.open(path).convert("RGB"), reference)
        sources[slug] = {
            "author": author,
            "date": date,
            "license": license,
            "url": site,
            "licenseUrl": url,
        }
    # Register the archive independently on each wing. Only replace occluded
    # masonry (vans, person, poster) with the same part of the historic facade.
    modern = np.array(images["cour"][0])
    archive = np.array(images["courArchive"][0].convert("L"))
    mh, mw = modern.shape[:2]
    ah, aw = archive.shape
    for then, now, masks in [
        (
            [(138, 219), (270, 218), (269, 454), (137, 451)],
            [(156, 217), (277, 217), (278, 440), (149, 439)],
            [[(164, 403), (228, 403), (228, 443), (163, 443)]],
        ),
        (
            [(435, 218), (575, 219), (575, 457), (433, 454)],
            [(439, 217), (578, 218), (577, 445), (437, 442)],
            [
                [(425, 415), (453, 413), (458, 446), (425, 446)],
                [(463, 442), (510, 403), (534, 382), (579, 378), (580, 446)],
                [(474, 303), (542, 303), (542, 341), (474, 341)],
            ],
        ),
    ]:
        src = (np.float32(then) * [aw / 693, ah / 523]).astype("f")
        dst = (np.float32(now) * [mw / 693, mh / 520]).astype("f")
        registered = cv2.warpPerspective(
            archive, cv2.getPerspectiveTransform(src, dst), (mw, mh)
        )
        stone = np.uint8(
            np.clip(
                (registered.astype("f") * 0.89 + 18)[:, :, None] * [1.12, 1.015, 0.885],
                0,
                255,
            )
        )
        mirror = cv2.warpAffine(
            modern, np.float32([[-1, 0, 720 * mw / 693], [0, 1, 0]]), (mw, mh)
        )
        for polygon in masks:
            overlay = mirror if polygon[0][1] == 303 else stone
            mask = np.zeros((mh, mw), "u1")
            cv2.fillPoly(
                mask, [np.int32(np.array(polygon) * [mw / 693, mh / 520])], 255
            )
            x, y, w, h = cv2.boundingRect(mask)
            modern = cv2.seamlessClone(
                overlay, modern, mask, (x + w // 2, y + h // 2), cv2.NORMAL_CLONE
            )
    images["cour"] = (Image.fromarray(modern), images["cour"][1])

    def photo(slug, key, corners, dimensions, mask=None):
        image, ref = images[slug]
        pts = np.asarray(corners, np.float32) * [
            image.width / ref[0],
            image.height / ref[1],
        ]
        w, h = dimensions
        matrix = cv2.getPerspectiveTransform(
            pts.astype(np.float32),
            np.float32([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]]),
        )
        im = cv2.warpPerspective(
            np.asarray(image),
            matrix,
            (w, h),
            flags=cv2.INTER_LANCZOS4,
            borderMode=cv2.BORDER_REPLICATE,
        )
        texture = Image.fromarray(im)
        if mask in ("gold", "roofline"):
            # Use the silhouette of the actual gilded group above the cornice.
            hsv = cv2.cvtColor(im, cv2.COLOR_RGB2HSV)
            alpha = np.uint8((hsv[:, :, 0] < 43) & (hsv[:, :, 2] > 45)) * 255
            if mask == "roofline":
                # Keep the clock and its stone frame against the original sky.
                alpha = np.uint8((im.min(2) < 209) | (hsv[:, :, 1] > 28)) * 255
            alpha = cv2.morphologyEx(alpha, cv2.MORPH_CLOSE, np.ones((3, 3), "u1"))
            texture.putalpha(Image.fromarray(alpha))
        file = "monument-" + key + ".webp"
        texture.save(OUTPUT / file, quality=94, method=5)
        texture.thumbnail((384, 384), Image.Resampling.LANCZOS)
        texture.save(OUTPUT / (file[:-5] + "-preview.webp"), quality=85)
        textures.append(file)
        return len(textures) - 1

    def add(slug, ids, page, z, intervals, address, projections=(), rake=0):
        tangents = np.array(
            [np.array(walls[i][3:5]) - walls[i][1:3] for i in ids], float
        )
        normals = (
            tangents[:, [1, 0]] * [1, -1] / np.linalg.norm(tangents, axis=1)[:, None]
        )
        joints = [
            normals[0],
            *((a + b) / max(0.15, 1 + a @ b) for a, b in itertools.pairwise(normals)),
            normals[-1],
        ]
        for k, (i, (l, r)) in enumerate(
            zip(ids, itertools.pairwise(intervals), strict=True)
        ):
            f = walls[i]
            a, b = np.array(f[1:3]) / 10, np.array(f[3:5]) / 10
            d = b - a
            n = np.array([d[1], -d[0]]) / np.linalg.norm(d)
            trims = []
            for x0, y0, x1, y1, depth in projections:
                if x0 < r and x1 > l:
                    trims.append(
                        [
                            (max(x0, l) - l) / (r - l),
                            y0,
                            (min(x1, r) - l) / (r - l),
                            y1,
                            depth,
                        ]
                    )
            faces.append(
                dict(
                    kind="monument",
                    building=f[0],
                    wall=i,
                    a=as_lonlat(a + 0.28 * joints[k]),
                    b=as_lonlat(b + 0.28 * joints[k + 1]),
                    normal=n.tolist(),
                    z=z,
                    photos=[slug, "courArchive"] if slug == "cour" else [slug],
                    page=page,
                    uv=[l, 0, r, 1],
                    address=address,
                    openings=[],
                    projections=trims,
                    rake=rake,
                    **(
                        {
                            "method": "Les oculi reprennent trois travées de la photographie historique du tambour, répétées sur son arc mesuré."
                        }
                        if slug == "tambour"
                        else {}
                    ),
                )
            )

    def view(label, ids, dist, eye, target):
        a, b = np.array(walls[ids[0]][1:3]) / 10, np.array(walls[ids[-1]][3:5]) / 10
        d = b - a
        n = np.array([d[1], -d[0]]) / np.linalg.norm(d)
        mid = (a + b) / 2
        examples.append(
            {
                "name": label,
                "center": as_lonlat(mid),
                "camera": as_lonlat(mid + dist * n),
                "groundTarget": as_lonlat(mid - dist * target / (eye - target) * n),
                "eyeHeight": eye,
                "setback": 0,
            }
        )

    def intervals(ids):
        a, b = np.array(walls[ids[0]][1:3]), np.array(walls[ids[-1]][3:5])
        d = b - a
        return [0] + [
            float(np.clip((np.array(walls[i][3:5]) - a) @ d / (d @ d), 0, 1))
            for i in ids
        ]

    opera = list(range(66549, 66558))
    title = "Palais Garnier, façade principale"
    page = photo(
        "garnier",
        "garnier",
        [(116, 168), (683, 168), (690, 451), (110, 451)],
        (2560, 1270),
    )
    cols = [
        (x - 0.009, 0.30, x + 0.009, 0.687, 0.40)
        for x in [0.015, 0.20, 0.32, 0.443, 0.57, 0.70, 0.81, 0.986]
    ]
    add(
        "garnier",
        opera,
        page,
        [0, 24.94],
        intervals(opera),
        title,
        [
            *cols,
            (0, 0.279, 1, 0.305, 0.46),
            (0, 0.70, 1, 0.722, 0.35),
            (0.015, 0.955, 0.985, 0.99, 0.31),
        ],
    )
    for name, i, x0, x1 in [("ouest", 66550, 145, 211), ("est", 66557, 588, 656)]:
        page = photo(
            "garnier",
            "genie-" + name,
            [(x0, 69), (x1, 69), (x1, 168), (x0, 168)],
            (256, 380),
            "gold",
        )
        add("garnier", [i], page, [24.94, 33.60], [0, 1], title)
    # Rectify the curved drum into an unwrapped strip. Three photographed bays
    # are repeated along the measured arc; the rear part meets the stage house.
    ids = list(range(66483, 66521))
    lengths = [
        np.linalg.norm(np.array(walls[i][3:5]) - walls[i][1:3]) / 10 for i in ids
    ]
    u = np.r_[0, np.cumsum(lengths)] / sum(lengths)
    source_image = np.asarray(images["tambour"][0])
    h, w = source_image.shape[:2]
    yy, xx = np.mgrid[0:470, 0:2800]
    angle = ((xx / 2800 * sum(lengths) / 5.25 + 1.5) % 3 - 1.5) * 0.321
    sx = (202.8 + 168 * np.sin(angle)) * w / 400
    sy = (137 + yy / 469 * 83 + 11 * (1 - np.cos(angle))) * h / 303
    drum = cv2.remap(source_image, sx.astype("f"), sy.astype("f"), cv2.INTER_LANCZOS4)
    grey = cv2.cvtColor(drum, cv2.COLOR_RGB2GRAY).astype("float32")
    toned = np.uint8(
        np.clip((grey[:, :, None] * 0.88 + 17) * np.array([1.055, 1.01, 0.935]), 0, 255)
    )
    strip = Image.fromarray(toned)
    name = "monument-tambour.webp"
    strip.save(OUTPUT / name, quality=93)
    strip.thumbnail((600, 200))
    strip.save(OUTPUT / "monument-tambour-preview.webp", quality=86)
    textures.append(name)
    add(
        "tambour",
        ids,
        len(textures) - 1,
        [36.9, 45.02],
        u,
        "Palais Garnier, tambour de la coupole",
        [(0, 0.87, 1, 0.905, 0.18), (0, 0.03, 1, 0.065, 0.11)],
    )
    view("Palais Garnier", opera, 118, 73, 28)
    court = list(range(67058, 67063))
    splits = [0, 0.32, 0.37, 0.605, 0.65, 1]
    title = "Mairie du 9ᵉ, cour d’honneur"
    page = photo(
        "cour", "cour", [(155, 207), (577, 207), (574, 438), (148, 438)], (1200, 655)
    )
    add(
        "cour",
        court,
        page,
        [0, 14.95],
        splits,
        title,
        [(0, 0.91, 1, 0.927, 0.14), (0.39, 0.406, 0.61, 0.43, 0.20)],
    )
    roofpage = photo(
        "cour",
        "mansarde",
        [(154, 112), (579, 112), (577, 207), (155, 207)],
        (1200, 270),
        "roofline",
    )
    add("cour", court, roofpage, [14.92, 20.56], splits, title, rake=1.35)
    view("Mairie du 9e", court, 28, 20.8, 10.1)
    garden = list(range(67079, 67086))
    page = photo(
        "jardin", "jardin", [(81, 73), (653, 127), (650, 458), (89, 502)], (1100, 780)
    )
    add(
        "jardin",
        garden,
        page,
        [0, 14.94],
        intervals(garden),
        "Mairie du 9ᵉ, côté jardin",
    )
    gate = photo(
        "portail", "portail", [(1, 0), (389, 0), (389, 519), (1, 519)], (900, 1200)
    )
    add(
        "portail",
        [17160],
        gate,
        [0, 10.95],
        [0, 1],
        "Mairie du 9ᵉ, portail du 6 rue Drouot",
    )
    view("Portail rue Drouot", [17160], 12.5, 8, 4.7)

    # Surface finishes and stair dimensions are illustrative. The extents
    # follow the measured front walls and the IGN forecourt footprint.
    def local_axes(ids):
        a, b = np.array(walls[ids[0]][1:3]) / 10, np.array(walls[ids[-1]][3:5]) / 10
        along = (b - a) / np.linalg.norm(b - a)
        out = np.array([along[1], -along[0]])
        return (a + b) / 2, along, out, np.linalg.norm(b - a) / 2

    grounds = []

    def ground_quad(name, axes, corners):
        mid, along, out, _ = axes
        points = [[*as_lonlat(mid + along * x + out * y), z] for x, y, z in corners]
        grounds.append(
            {
                "surface": name,
                "points": points,
                "uv": [[x / 4, (y + z) / 4] for x, y, z in corners],
            }
        )

    axes = local_axes(court)
    r = axes[3] + 1.5
    ground_quad(
        "cour",
        axes,
        [(-r, -0.35, 0.055), (r, -0.35, 0.055), (r, 25, 0.055), (-r, 25, 0.055)],
    )
    ground_texture = np.asarray(images["cour"][0])
    h, w = ground_texture.shape[:2]
    pts = (
        np.float32([(260, 462), (384, 462), (402, 509), (242, 509)])
        * [w / 693, h / 520]
    ).astype("f")
    uv = cv2.getPerspectiveTransform(
        pts, np.float32([[0, 0], [255, 0], [255, 255], [0, 255]])
    )
    sample = cv2.warpPerspective(ground_texture, uv, (256, 256))
    tex = np.vstack((sample, np.flipud(sample)))
    tex = np.hstack((tex, np.fliplr(tex)))
    Image.fromarray(tex).save(OUTPUT / "monument-sol-cour.webp", quality=90)
    axes = local_axes(opera)
    r = axes[3]
    for k in range(8):
        y = k * 0.43 - 0.24
        z = (8 - k) * 0.145
        extent = r + max(0, k - 1) * 0.23
        ground_quad(
            "marche",
            axes,
            [
                (-extent, y, z),
                (extent, y, z),
                (extent, y + 0.43, z),
                (-extent, y + 0.43, z),
            ],
        )
        ground_quad(
            "marche",
            axes,
            [
                (-extent, y + 0.43, z),
                (extent, y + 0.43, z),
                (extent, y + 0.43, z - 0.145),
                (-extent, y + 0.43, z - 0.145),
            ],
        )
    write_json(
        OUTPUT / "monuments.json.gz",
        {
            "faces": faces,
            "textures": textures,
            "examples": examples,
            "sources": sources,
            "grounds": grounds,
        },
    )


if __name__ == "__main__":
    build(Path(sys.argv[1]))
