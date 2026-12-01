"""Fit the authored elevations at Faubourg-Montmartre / Provence to the IGN footprint."""

import numpy as np


def add_corner(survey, buildings, project, lonlat):
    # Outer wall vertices in walking order: Provence, the chamfer, then Faubourg.
    corners = [
        [2.341694, 48.874095],
        [2.342124, 48.874084],
        [2.342131, 48.874109],
        [2.34188, 48.874288],
    ]

    def matches(feature):
        geom = feature["geometry"]
        if geom["type"] != "Polygon":
            return False
        ring = geom["coordinates"][0][:-1]
        return any((ring + ring)[i : i + 4] == corners for i in range(len(ring)))

    owner = next(i for i, f in enumerate(buildings["features"]) if matches(f))
    survey["roof"] = dict(
        building=owner,
        file="toits-faubourg-2024.jpg",
        bounds=[2.34137, 48.87384, 2.34255, 48.87457],
    )
    z = buildings["features"][owner]["properties"]
    vertices = np.array([project(*ll) for ll in corners])
    delta = np.diff(vertices, axis=0)
    normals = delta[:, [1, 0]] * [1, -1] / np.linalg.norm(delta, axis=1)[:, None]
    # Share the same mitred edge between both wall panels at each street corner.
    offset = [normals[0]]
    for n, m in zip(normals[:-1], normals[1:]):
        offset.append((n + m) / (1 + n @ m))
    offset.append(normals[-1])
    points = [
        [round(v, 8) for v in lonlat(*p)] for p in vertices + 0.06 * np.array(offset)
    ]
    # Frame the full frontage from the intersection, including the narrow chamfer.
    for view in survey["examples"]:
        if view["name"] == "Faubourg-Montmartre":
            view.update(
                center=lonlat(*(vertices[2:].mean(axis=0))),
                camera=[2.34256712, 48.87406387],
                eyeHeight=27,
                groundTarget=[2.34172580, 48.87426622],
                setback=0,
            )

    front_ids = [
        "3a4b93f2-531d-4c32-ae9a-6895ee27022a",
        "7e2a02c7-c625-47ae-a5fa-b1d16cf95786",
        "50e3fe13-b006-4b4f-a3ab-895f4e699364",
    ]
    corner_id = "265c3f86-13d5-409b-b4e3-6261eeca36c7"
    side_ids = [
        "dc4d1a3f-087a-4391-b543-905e11474393",
        "383d3fad-0fcb-4539-a351-47d666499a3c",
        "477e080e-3b4d-44c7-806c-9cfc6bf5eb2e",
    ]
    for id in front_ids + [corner_id]:
        survey["sources"][id] = dict(
            author="benoitdd",
            date="2025-03-15",
            seq="6d01b0e4-86b4-4a48-adeb-45b19e670a09",
            license="CC BY-SA 4.0",
        )
    for id in side_ids:
        survey["sources"][id] = dict(
            author="immergis",
            date="2025-07-23",
            seq="79909dfc-ab1f-4943-ab59-5509a7c5c76e",
            license="Licence Ouverte 2.0",
            viewer="https://panoramax.ign.fr",
        )

    front = "faubourg-37-39-ce115632b3.webp"
    side = "provence-2-2e0c6f1d62.webp"
    for filename in (front, side):
        if filename not in survey["textures"]:
            survey["textures"].append(filename)
    survey["pages"] = len(survey["textures"])

    # Remove the old masked photo only where an authored elevation replaces it.
    def replaced(face):
        if face["building"] != owner:
            return False
        ab = np.array([project(*face[key]) for key in ("a", "b")])
        return any(
            np.max(np.linalg.norm(ab - pair, axis=1)) < 0.3
            for pair in zip(vertices[:-1], vertices[1:])
        )

    survey["faces"] = [f for f in survey["faces"] if not replaced(f)]

    # Geometry is registered in texture pixels, projection depths are illustrative metres.
    # (left, top, right, bottom, projection). The recessed shop panels stay on the wall.
    def ledges(columns, rows, width):
        return [
            (x - width / 2, y - 4, x + width / 2, y + 1, 0.14)
            for x in columns
            for y in rows
        ]

    front_trim = (
        ledges([97, 227, 365, 502, 640, 785], [123, 248, 417, 586, 782, 892], 89)
        + ledges([954, 1152, 1355], [133, 292, 445, 628, 835], 104)
        + [
            (0, 13, 1455, 30, 0.23),
            (0, 785, 865, 798, 0.2),
            (0, 905, 865, 917, 0.22),
            (35, 919, 840, 949, 0.58),
            (868, 842, 1455, 855, 0.16),
        ]
    )
    side_trim = ledges(
        [88, 266, 420, 570, 755, 922, 1076, 1230, 1370],
        [121, 240, 424, 594, 782, 896],
        83,
    )
    corner_trim = ledges([1552], [121, 240, 424, 594, 782, 896], 78)
    walls = [
        (side, 1639, 0, 1475, side_ids, "2 rue de Provence", side_trim),
        (
            side,
            1639,
            1475,
            1639,
            [corner_id],
            "Angle Provence / Faubourg-Montmartre",
            corner_trim,
        ),
        (
            front,
            1455,
            0,
            1455,
            front_ids,
            "37–39 rue du Faubourg-Montmartre",
            front_trim,
        ),
    ]
    for i, (file, width, left, right, ids, name, trim) in enumerate(walls):
        if file == side:
            trim = trim + [(left, 13, right, 30, 0.23), (left, 784, right, 798, 0.2)]
        span = right - left
        survey["faces"].append(
            dict(
                kind="reconstruction",
                address=name,
                building=owner,
                photos=ids,
                openings=[],
                a=points[i],
                b=points[i + 1],
                z=[z.get("base", 0), z["h"]],
                normal=normals[i].round(5).tolist(),
                page=survey["textures"].index(file),
                uv=[
                    (left + 0.5) / width,
                    0.5 / 1081,
                    (right - 0.5) / width,
                    1 - 0.5 / 1081,
                ],
                projections=[
                    [
                        round((l - left) / span, 5),
                        round(1 - b / 1081, 5),
                        round((r - left) / span, 5),
                        round(1 - t / 1081, 5),
                        depth,
                    ]
                    for l, t, r, b, depth in trim
                ],
            )
        )
    used = {id for face in survey["faces"] for id in face["photos"]}
    survey["sources"] = {id: src for id, src in survey["sources"].items() if id in used}
