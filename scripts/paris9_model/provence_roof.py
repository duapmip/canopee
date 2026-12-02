"""Street-facing roof folds and fittings traced on the georeferenced 2024 IGN image."""

import numpy as np
from common import project
from shapely import constrained_delaunay_triangles
from shapely.geometry import LineString
from shapely.ops import split

# Survey coordinates in the annotated 510 × 368 crop of the pilot orthophoto.
# Its extent is the cadastral bounding box plus five source pixels on each side.
west, south, east, north = 2.341694, 48.874084, 2.342131, 48.874288
dx = 5 * (2.34255 - 2.34137) / 440
dy = 5 * (48.87457 - 48.87384) / 414


def point(x, y):
    return np.array(
        project(
            west - dx + x / 510 * (east - west + 2 * dx),
            north + dy - y / 368 * (north - south + 2 * dy),
        )
    )


def build(poly, h, sample):
    # Both visible street elevations have a break in pitch. Terminate folds at the
    # diagonal hip rather than continuing the main ridge across the corner.
    folds = [
        ((195, -40), (448, 364)),  # inner limit of the diagonal wing
        ((-25, 211), (524, 240)),  # longitudinal ridge
        ((-25, 278), (524, 302)),  # change of pitch on rue de Provence
        ((148, -40), (514, 322)),  # slope change along the Faubourg
    ]
    patches = [poly]
    for a, b in folds:
        line = LineString([point(*a), point(*b)])
        patches = [
            part
            for patch in patches
            for part in split(patch, line).geoms
            if part.area > 0.015
        ]
    coords, levels, triangles, finishes = [], [], [], []

    def face(xyz, material):
        start = len(coords)
        for x, y, z in xyz:
            coords.append([x, y])
            levels.append(z)
        begin = len(triangles)
        for j in range(1, len(xyz) - 1):
            triangles.append([start, start + j, start + j + 1])
        if finishes and finishes[-1][1] == begin and finishes[-1][2] == material:
            finishes[-1][1] = len(triangles)
        else:
            finishes.append([begin, len(triangles), material])

    # The ridge graph shares elevations across wings. Sample just inside the footprint
    # to avoid street returns. Individual chimney returns must not lift a whole facet.
    offsets = np.array(
        [
            [a, b]
            for a in np.arange(-1.5, 1.51, 0.5)
            for b in np.arange(-1.5, 1.51, 0.5)
            if a * a + b * b <= 2.3
        ]
    )
    from scipy.spatial import cKDTree
    from shapely import contains_xy
    from shapely.geometry import Point
    from shapely.ops import nearest_points

    interior = poly.buffer(-0.85)
    known = {}

    def height(p):
        key = tuple(np.round(p, 3))
        if key not in known:
            near = nearest_points(interior, Point(p))[0]
            xy = np.asarray(near.coords)[0] + offsets
            xy = xy[contains_xy(poly.buffer(-0.35), xy[:, 0], xy[:, 1])]
            z = sample(xy)
            good = z[(z > h - 6) & (z < h + 12)]
            known[key] = max(h + 0.11, float(np.median(good)) if len(good) else h)
        return known[key]

    tops = []
    for patch in patches:
        for tri in constrained_delaunay_triangles(patch).geoms:
            if tri.area < 0.002:
                continue
            xy = np.array(tri.exterior.coords)[:3]
            if not tri.exterior.is_ccw:
                xy = xy[::-1]
            z = np.array([height(p) for p in xy])
            diagonal = LineString([point(205, 14), point(491, 317)])
            finish = 11 if diagonal.distance(tri.centroid) < 2.5 else 10
            face(np.c_[xy, z], finish)
            tops.append((tri, xy, z))
        edge = patch.boundary.intersection(poly.boundary)
        for line in getattr(edge, "geoms", [edge]):
            if line.geom_type != "LineString":
                continue
            for a, b in zip(line.coords, list(line.coords)[1:]):
                face([(*a, h), (*b, h), (*b, height(b)), (*a, height(a))], 6)
    points = np.array(list(known))
    near = cKDTree(points)

    def roof(p):
        for tri, xy, z in tops:
            if not tri.buffer(0.001).covers(Point(p)):
                continue
            weights = np.linalg.solve((xy[:2] - xy[2]).T, p - xy[2])
            return z[2] + weights @ (z[:2] - z[2])
        return known[tuple(points[near.query(p)[1]])]

    def dormer(x, y, axis, width):
        front = point(x, y)
        tangent = axis / np.linalg.norm(axis)
        inward = np.array([-tangent[1], tangent[0]])

        # Local x spans the frontage, local y goes up the slope.
        def pos(u, v, z):
            return (*(front + u * tangent + v * inward), z)

        w = width / 2
        base = roof(front) - 0.08
        rear = roof(front + 1.25 * inward)
        cap = max(base + 1.35, rear + 0.19)
        for side in [-w, w]:
            face(
                [
                    pos(side, 0, base),
                    pos(side, 1.25, rear - 0.16),
                    pos(side, 1.25, cap + 0.12),
                    pos(side, 0, cap),
                ],
                5,
            )
        face([pos(-w, 0, base), pos(w, 0, base), pos(w, 0, cap), pos(-w, 0, cap)], 6)
        # Recessed two-light sash, sill, folded jambs and a shallow pitched hood.
        for u in (-w + 0.055, w - 0.055):
            face(
                [
                    pos(u - 0.035, -0.065, base + 0.06),
                    pos(u + 0.035, -0.065, base + 0.06),
                    pos(u + 0.035, -0.065, cap - 0.04),
                    pos(u - 0.035, -0.065, cap - 0.04),
                ],
                6,
            )
        for left, right in [(-w + 0.12, -0.035), (0.035, w - 0.12)]:
            face(
                [
                    pos(left, -0.035, base + 0.17),
                    pos(right, -0.035, base + 0.17),
                    pos(right, -0.035, cap - 0.13),
                    pos(left, -0.035, cap - 0.13),
                ],
                4,
            )
        face(
            [
                pos(-w - 0.055, -0.13, base + 0.10),
                pos(w + 0.055, -0.13, base + 0.10),
                pos(w + 0.055, 0.02, base + 0.16),
                pos(-w - 0.055, 0.02, base + 0.16),
            ],
            6,
        )
        wing = w + 0.11
        for sign in (-1, 1):
            face(
                [
                    pos(0, -0.17, cap + 0.32),
                    pos(sign * wing, -0.17, cap + 0.06),
                    pos(sign * wing, 1.30, cap + 0.14),
                    pos(0, 1.30, cap + 0.39),
                ],
                6,
            )
            face(
                [
                    pos(0, -0.17, cap + 0.32),
                    pos(sign * wing, -0.17, cap + 0.06),
                    pos(sign * wing, -0.17, cap - 0.02),
                    pos(0, -0.17, cap + 0.23),
                ],
                5,
            )
        face(
            [
                pos(-w, -0.035, cap - 0.035),
                pos(w, -0.035, cap - 0.035),
                pos(0, -0.035, cap + 0.25),
            ],
            6,
        )

    front = point(478, 348) - point(24, 330)
    for x in (47, 107, 164, 218, 285, 330, 392, 448):
        dormer(x, 313 + (x - 47) * 0.043, front, 1.10)
    diagonal = point(233, 40) - point(464, 290)
    for x, y in [(357, 204), (379, 228), (406, 258)]:
        dormer(x, y, diagonal, 1.04)

    def chimney(x, y, axis, length):
        p = point(x, y)
        t = axis / np.linalg.norm(axis)
        n = np.array([-t[1], t[0]])
        corners = np.array(
            [
                p + u * t + v * n
                for u, v in [
                    (-length / 2, -0.28),
                    (length / 2, -0.28),
                    (length / 2, 0.28),
                    (-length / 2, 0.28),
                ]
            ]
        )
        bottom = np.array([roof(q) for q in corners])
        cap = max(bottom) + 0.78
        for i, j in [(0, 1), (1, 2), (2, 3), (3, 0)]:
            face(
                [
                    (*corners[i], bottom[i] - 0.10),
                    (*corners[j], bottom[j] - 0.10),
                    (*corners[j], cap),
                    (*corners[i], cap),
                ],
                7,
            )
        face([(*q, cap) for q in corners], 6)
        for offset in np.arange(-length / 2 + 0.24, length / 2, 0.47):
            center = p + offset * t
            ring = [
                center + 0.135 * np.array([np.cos(v), np.sin(v)])
                for v in np.arange(8) * np.pi / 4
            ]
            for i, a in enumerate(ring):
                b = ring[(i + 1) % len(ring)]
                face([(*a, cap), (*b, cap), (*b, cap + 0.40), (*a, cap + 0.40)], 8)

    for x, y, length in [(108, 265, 1.25), (169, 255, 2.4), (286, 264, 1.6)]:
        chimney(x, y, np.array([-front[1], front[0]]), length)
    return coords, levels, triangles, finishes
