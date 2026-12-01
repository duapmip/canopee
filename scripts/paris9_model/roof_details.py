"""Small, compact roof projections supported by multiple 50 cm laser-raster samples."""

import cv2
import numpy as np
from shapely import contains_xy
from shapely.geometry import Polygon


def projections(poly, h, sample, triangulation, heights):
    if poly.area < 14:
        return
    w, s, e, n = poly.bounds
    # Match the IGN pixel centres. Reject mixed returns on the edges of buildings.
    xs = np.arange(np.ceil(w * 2) * 0.5, e, 0.5)
    ys = np.arange(np.ceil(s * 2) * 0.5, n, 0.5)
    gx, gy = np.meshgrid(xs, ys)
    inside = contains_xy(poly.buffer(-1.35), gx, gy)
    if np.count_nonzero(inside) < 5:
        return
    xy = np.column_stack([gx[inside], gy[inside]])
    roof = sample(xy)

    def baseline(points):
        ids = triangulation.find_simplex(points)
        transform = triangulation.transform[ids]
        weights = np.einsum(
            "ijk,ik->ij", transform[:, :2, :], points - transform[:, 2, :]
        )
        weights = np.column_stack([weights, 1 - weights.sum(axis=1)])
        return np.where(
            ids < 0,
            np.nan,
            (weights * heights[triangulation.simplices[ids]]).sum(axis=1),
        )

    above = roof - baseline(xy)
    mask = np.zeros(inside.shape, "uint8")
    mask[inside] = (above > 0.79) & (above < 4.2) & (roof > h + 1)
    actual = np.zeros(inside.shape)
    actual[inside] = roof
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    for k in range(1, count):
        x, y, width, height, area = stats[k]
        if not (4 <= area <= 24 and width <= 9 and height <= 9):
            continue
        row, col = np.where(labels[y : y + height, x : x + width] == k)
        points = np.float32(np.column_stack([col, row])) * 0.5
        rect = cv2.minAreaRect(points)
        lengths = np.sort(rect[1]) + 0.42
        if (
            lengths[0] < 0.75
            or lengths[1] / lengths[0] > 3.5
            or area * 0.25 < lengths.prod() * 0.61
        ):
            continue
        top = actual[row + y, col + x]
        if np.ptp(np.percentile(top, [15, 85])) > 0.72:
            continue
        corners = cv2.boxPoints(
            (rect[0], tuple(v + 0.42 for v in rect[1]), rect[2])
        ).astype(float) + [xs[x], ys[y]]
        if not poly.covers(Polygon(corners)):
            continue
        bottom = baseline(corners)
        cap = np.median(top)
        if not np.all(np.isfinite(bottom)) or cap - np.max(bottom) < 0.36:
            continue
        yield corners, bottom - 0.09, cap
