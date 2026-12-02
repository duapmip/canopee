"""Fit planar roof pitches to the IGN height samples and intersect them at true ridges."""

from itertools import combinations

import numpy as np
from shapely import constrained_delaunay_triangles
from shapely.geometry import Polygon


def pitches(poly, xy, heights, wall):
    if len(heights) < 20:
        return None
    origin = np.asarray(poly.centroid.coords[0])
    points = xy - origin
    floor = wall + 0.11
    median = np.median(heights)
    flat_error = np.mean(np.minimum(abs(heights - max(median, floor)), 3))
    if flat_error < 0.36:
        return origin, np.array([[0, 0, max(median, floor)]])
    outline = np.asarray(poly.exterior.coords) - origin
    edges = np.diff(outline, axis=0)
    lengths = np.linalg.norm(edges, axis=1)
    sides = []
    for i in np.argsort(lengths)[::-1]:
        if lengths[i] < 3 or len(sides) == 4:
            break
        normal = np.array([-edges[i, 1], edges[i, 0]]) / lengths[i]
        if not poly.exterior.is_ccw:
            normal *= -1
        side = np.r_[normal, -normal @ outline[i]]
        if (points @ normal + side[2] < -0.5).mean() > 0.035:
            continue
        if any(normal @ a[:2] > 0.99 for a in sides):
            continue
        sides.append(side)

    best = None
    score = min(1.0, flat_error * 0.79)
    for count in range(1, len(sides) + 1):
        for chosen in combinations(sides, count):
            walls = np.asarray(chosen)
            distances = (points @ walls[:, :2].T + walls[:, 2]).min(axis=1)
            order = np.argsort(distances)
            bins = np.array_split(order, min(10, len(order) // 5))
            x = np.array([np.median(distances[b]) for b in bins])
            y = np.array([np.median(heights[b]) for b in bins])
            for knee in (1.8, 3.5, 6.0, 10.0):
                if x[-1] < knee / 2:
                    continue
                basis = np.column_stack(
                    (np.ones_like(x), np.minimum(x, knee), np.maximum(x - knee, 0))
                )
                intercept, lower, upper = np.linalg.lstsq(basis, y, rcond=None)[0]
                lower = np.clip(lower, 0, 2.4)
                upper = np.clip(upper, 0, lower)
                offsets = lower * np.minimum(x, knee) + upper * np.maximum(x - knee, 0)
                intercept = np.median(y - offsets)
                prediction = np.maximum(
                    floor,
                    intercept
                    + lower * np.minimum(distances, knee)
                    + upper * np.maximum(distances - knee, 0),
                )
                error = (
                    np.mean(np.minimum(abs(heights - prediction), 3)) + 0.012 * count
                )
                if error >= score:
                    continue
                score = error
                planes = walls * lower
                planes[:, 2] += intercept
                if upper < lower - 0.025:
                    top = walls * upper
                    top[:, 2] += intercept + (lower - upper) * knee
                    planes = np.vstack((planes, top))
                best = np.unique(planes.round(7), axis=0)
    return (origin, best) if best is not None else None


def halfspace(poly, eq, origin):
    # Clip a polygon (including its courts) to ax + by + c <= 0.
    slope = np.linalg.norm(eq[:2])
    if slope < 1e-8:
        return poly if eq[2] <= 0 else Polygon()
    normal = eq[:2] / slope
    tangent = np.array([-normal[1], normal[0]])
    a = origin - normal * (eq[2] / slope)
    w, s, e, n = poly.bounds
    reach = np.hypot(e - w, n - s) + np.linalg.norm(origin - a) + 2
    p, q = a - tangent * reach, a + tangent * reach
    return poly.intersection(Polygon([p, q, q - normal * reach, p - normal * reach]))


def planar_mesh(poly, h, fit, shell=None):
    origin, planes = fit
    floor = h + 0.11
    coords, levels, faces = [], [], []

    def baseline(points):
        return np.maximum(
            floor, np.min((points - origin) @ planes[:, :2].T + planes[:, 2], axis=1)
        )

    for i, plane in enumerate(planes):
        cell = poly
        for other in np.delete(planes, i, axis=0):
            cell = halfspace(cell, plane - other, origin)
            if cell.is_empty:
                break
        if cell.is_empty or cell.area < 0.002:
            continue
        # Keep each pitch's vertices separate so that a ridge has two distinct normals.
        split = plane - [0, 0, floor]
        parts = (
            [cell]
            if np.linalg.norm(plane[:2]) < 1e-8
            else [halfspace(cell, split, origin), halfspace(cell, -split, origin)]
        )
        for patch in parts:
            if patch.is_empty or patch.area < 0.002:
                continue
            for tri in constrained_delaunay_triangles(patch).geoms:
                if tri.area < 0.0001:
                    continue
                arr = np.array(tri.exterior.coords)[:3]
                if not tri.exterior.is_ccw:
                    arr = arr[::-1]
                start = len(coords)
                coords.extend(arr)
                levels.extend(baseline(arr))
                faces.append([start, start + 1, start + 2])
        # Only the true exterior and courtyard edge need a skirt down to the cornice.
        boundary = cell.boundary.intersection(
            (poly if shell is None else shell).boundary
        )
        for line in getattr(boundary, "geoms", [boundary]):
            if line.geom_type != "LineString":
                continue
            for a, b in zip(line.coords, list(line.coords)[1:]):
                za, zb = baseline(np.array([a, b]))
                if max(za, zb) <= floor + 0.02:
                    continue
                n = len(coords)
                coords.extend([a, b, b, a])
                levels.extend([h, h, zb, za])
                faces.extend([[n, n + 1, n + 2], [n, n + 2, n + 3]])
    return coords, levels, faces, baseline


def cross_section(poly, xy, heights, wall):
    """Fit a broken roof section along a street frontage, allowing unequal wings."""
    if len(heights) < 35 or poly.area > 2400:
        return None
    origin = np.asarray(poly.centroid.coords[0])
    points = xy - origin
    edges = np.diff(np.asarray(poly.exterior.coords), axis=0)
    lengths = np.linalg.norm(edges, axis=1)
    target = np.maximum(heights, wall + 0.11)
    flat_error = np.mean(np.minimum(abs(target - np.median(target)), 3))
    best_score = min(1.0, flat_error * 0.79)
    best = None
    seen = []
    for i in np.argsort(lengths)[::-1]:
        if lengths[i] < 4 or len(seen) == 4:
            break
        normal = np.array([-edges[i, 1], edges[i, 0]]) / lengths[i]
        if any(abs(normal @ n) > 0.96 for n in seen):
            continue
        seen.append(normal)
        d = points @ normal
        bins = np.array_split(
            np.argsort(d), min(20, max(4, round(np.ptp(d) / 1.25)), len(d) // 6)
        )
        x = np.array([np.median(d[idx]) for idx in bins])
        y = np.array([np.median(target[idx]) for idx in bins])
        if np.any(np.diff(x) < 0.2):
            continue
        # Keep a crease only if it explains a sustained change in the measured section.
        knots = [0, len(x) - 1]
        for _ in range(3):
            residual = abs(y - np.interp(x, x[knots], y[knots]))
            idx = np.argmax(residual)
            if residual[idx] < 0.46:
                break
            knots = sorted([*knots, idx])
        x, y = x[knots], y[knots]
        slopes = np.clip(np.diff(y) / np.diff(x), -2.4, 2.4)
        y = np.r_[y[0], y[0] + np.cumsum(slopes * np.diff(x))]
        pred = (
            np.interp(d, x, y)
            + slopes[0] * np.minimum(0, d - x[0])
            + slopes[-1] * np.maximum(0, d - x[-1])
        )
        error = np.mean(
            np.minimum(abs(target - np.maximum(wall + 0.11, pred)), 3)
        ) + 0.023 * (len(x) - 2)
        if error < best_score:
            best_score = error
            best = normal, x, y, slopes
    if best is None:
        return None
    normal, x, y, slopes = best
    coords, levels, triangles = [], [], []
    for i, slope in enumerate(slopes):
        patch = poly
        if i:
            patch = halfspace(patch, np.r_[-normal, x[i]], origin)
        if i < len(slopes) - 1:
            patch = halfspace(patch, np.r_[normal, -x[i + 1]], origin)
        if patch.is_empty or patch.area < 0.01:
            continue
        plane = np.r_[slope * normal, y[i] - slope * x[i]]
        verts, z, faces, _ = planar_mesh(
            patch, wall, (origin, plane[None, :]), shell=poly
        )
        start = len(coords)
        triangles.extend([[start + k for k in face] for face in faces])
        coords.extend(verts)
        levels.extend(z)

    def baseline(points):
        d = (points - origin) @ normal
        return np.maximum(
            wall + 0.11,
            np.interp(d, x, y)
            + slopes[0] * np.minimum(0, d - x[0])
            + slopes[-1] * np.maximum(0, d - x[-1]),
        )

    return coords, levels, triangles, baseline
