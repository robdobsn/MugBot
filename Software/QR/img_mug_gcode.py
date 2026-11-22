"""Generate MugBot G-code to draw black-and-white line art (PNG) in glaze on a mug.

Thin features are drawn as single strokes along their centre lines, each with a flow chosen from how
wide that feature is in the picture (flow sets the glaze line width). Areas wider than --fill-width
are filled with back-and-forth lines like the QR codes.

  python img_mug_gcode.py face.png out_dir --name joeface --height 70 --cx 45 --cy 50 --diameter 82

Machine conventions are as for qr_mug_gcode.py. The top of the picture goes towards the rim.
"""
import argparse
import math

import cv2
import numpy as np
from skimage.morphology import skeletonize

from qr_mug_gcode import MugMap, draw_gcode, write_job

NBRS = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def trace_skeleton(sk):
    """Split a one-pixel skeleton into polylines (lists of (row, col)) between ends and junctions."""
    pts = set(zip(*np.nonzero(sk)))
    nb = {p: [(p[0] + dr, p[1] + dc) for dr, dc in NBRS if (p[0] + dr, p[1] + dc) in pts] for p in pts}
    nodes = {p for p in pts if len(nb[p]) != 2}
    used = set()  # edges already walked, as frozensets of two pixels
    lines = []

    def walk(a, b):
        line = [a, b]
        used.add(frozenset((a, b)))
        while line[-1] not in nodes:
            nxt = [q for q in nb[line[-1]] if frozenset((line[-1], q)) not in used]
            if not nxt:
                break
            used.add(frozenset((line[-1], nxt[0])))
            line.append(nxt[0])
        return line

    for n in nodes:
        for m in nb[n]:
            if frozenset((n, m)) not in used:
                lines.append(walk(n, m))
    for p in pts:  # closed loops with no ends or junctions
        for m in nb[p]:
            if frozenset((p, m)) not in used:
                nodes.add(p)
                lines.append(walk(p, m))
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("out_dir")
    ap.add_argument("--name", default="picture")
    ap.add_argument("--height", type=float, default=70.0, help="picture height on the mug, mm")
    ap.add_argument("--diameter", type=float, default=82.0)
    ap.add_argument("--cx", type=float, default=45.0, help="centre X (deg)")
    ap.add_argument("--cy", type=float, default=50.0, help="centre Y (mm from base)")
    ap.add_argument("--view-distance", type=float, default=0.0, help="pre-distort for a viewer this far away (mm)")
    ap.add_argument("--bead", type=float, default=0.8, help="nominal bead width, mm")
    ap.add_argument("--width-per-flow", type=float, default=3.7,
                    help="glaze line width (mm) per uL/mm of flow (Joe face test: 0.30-0.37 gave 1.0-1.3 mm)")
    ap.add_argument("--min-flow", type=float, default=0.22,
                    help="thinnest line, uL/mm (0.22 gave about 0.7 mm; dried glaze looks grey but fires black)")
    ap.add_argument("--max-flow", type=float, default=0.45, help="thickest single line, uL/mm")
    ap.add_argument("--fill-width", type=float, default=2.6, help="features wider than this (mm) are filled")
    ap.add_argument("--fill-flow", type=float, default=0.30, help="flow for filled areas, uL/mm")
    ap.add_argument("--fill-pitch", type=float, default=0.75, help="spacing of fill lines, mm")
    ap.add_argument("--min-length", type=float, default=0.8, help="drop strokes shorter than this, mm")
    ap.add_argument("--simplify", type=float, default=0.08, help="path simplification tolerance, mm")
    ap.add_argument("--z-draw", type=float, default=0.0)
    ap.add_argument("--z-hop", type=float, default=1.5)
    ap.add_argument("--kick", type=float, default=0.15)
    ap.add_argument("--suck", type=float, default=0.15)
    ap.add_argument("--speed", type=float, default=5.0)
    ap.add_argument("--purge", type=float, default=6.0)
    a = ap.parse_args()

    ink = cv2.imread(a.image, cv2.IMREAD_GRAYSCALE) < 128
    h_px, w_px = ink.shape
    mmpp = a.height / h_px
    width = w_px * mmpp
    mug = MugMap(width, a.diameter, a.cx, a.cy, a.view_distance, height=a.height)
    dist = cv2.distanceTransform(ink.astype(np.uint8), cv2.DIST_L2, 5) * mmpp  # mm to the nearest edge

    # Wide areas: opening with a disc the fill width across keeps only what a single line can't cover
    r = max(1, int(round(a.fill_width / 2 / mmpp)))
    disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    wide = cv2.morphologyEx(ink.astype(np.uint8), cv2.MORPH_OPEN, disc).astype(bool)

    # Fill: horizontal lines inside the wide areas, kept half a bead in from the edge
    inset = max(1, int(round(a.bead / 2 / mmpp)))
    fill_area = cv2.erode(wide.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * inset + 1,) * 2))
    fills = []
    rows = np.arange(a.fill_pitch / 2 / mmpp, h_px, a.fill_pitch / mmpp)
    for i, rr in enumerate(rows):
        line = fill_area[int(rr)]
        edges = np.flatnonzero(np.diff(np.r_[0, line, 0]))
        segs = [(edges[k] * mmpp, (edges[k + 1] - 1) * mmpp) for k in range(0, len(edges), 2)]
        segs = [s for s in segs if s[1] - s[0] >= a.min_length]
        if i % 2:
            segs = [(e, s) for s, e in reversed(segs)]
        fills += [[(s, rr * mmpp), (e, rr * mmpp)] for s, e in segs]

    # Thin features: centre lines of everything not already filled
    sk = skeletonize(ink) & ~cv2.dilate(wide.astype(np.uint8), disc).astype(bool)
    strokes, flows = [], []
    for line in trace_skeleton(sk):
        pts = np.array([[c, rr] for rr, c in line], np.float32)
        if len(pts) < 2:
            continue
        length = np.sum(np.hypot(*np.diff(pts, axis=0).T)) * mmpp
        if length < a.min_length:
            continue
        simple = cv2.approxPolyDP(pts.reshape(-1, 1, 2), a.simplify / mmpp, False).reshape(-1, 2)
        w = 2 * np.median([dist[rr, c] for rr, c in line])  # feature width in the picture, mm
        strokes.append([(x * mmpp, y * mmpp) for x, y in simple])
        flows.append(float(np.clip(w / a.width_per_flow, a.min_flow, a.max_flow)))

    # Order: fills as they are (serpentine), then strokes nearest-first, reversing where that is shorter
    order, left = [], list(range(len(strokes)))
    pos = fills[-1][-1] if fills else (0.0, 0.0)
    while left:
        best = min(left, key=lambda i: min(math.dist(pos, strokes[i][0]), math.dist(pos, strokes[i][-1])))
        if math.dist(pos, strokes[best][-1]) < math.dist(pos, strokes[best][0]):
            strokes[best].reverse()
        order.append(best)
        left.remove(best)
        pos = strokes[best][-1]

    def to_mug(path):  # picture mm -> machine, split into ~1mm pieces so mapping curves are followed
        out = []
        for (x0, y0), (x1, y1) in zip(path, path[1:]):
            n = max(1, math.ceil(math.hypot(x1 - x0, y1 - y0)))
            out += [mug.xy(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(n)]
        return out + [mug.xy(*path[-1])]

    paths = [to_mug(p) for p in fills] + [to_mug(strokes[i]) for i in order]
    path_flows = [a.fill_flow] * len(fills) + [flows[i] for i in order]
    out, total = draw_gcode(paths, a.diameter, a.z_draw, a.z_hop, path_flows, a.kick, a.suck, a.speed)
    glaze = sum(f * sum(math.hypot((x1 - x0) * math.pi * a.diameter / 360, y1 - y0)
                        for (x0, y0), (x1, y1) in zip(p, p[1:])) for p, f in zip(paths, path_flows))

    xs = [x for p in paths for x, _ in p]
    ys = [y for p in paths for _, y in p]
    head = [f"; Picture {a.image}, {width:.1f} x {a.height:.1f}mm, centre X{a.cx} Y{a.cy}, mug {a.diameter}mm,",
            f"; {len(fills)} fill lines + {len(strokes)} strokes (flow {min(flows):.2f}-{max(flows):.2f} uL/mm), "
            f"{total:.0f}mm of line, {glaze:.0f}uL of glaze"]
    write_job(a.out_dir, a.name, head, out, paths[0][0], a.purge)
    print("\n".join(head))
    print(f"X {min(xs):.1f}..{max(xs):.1f} deg, Y {min(ys):.1f}..{max(ys):.1f} mm")
    hist = np.histogram(flows, bins=[0, 0.25, 0.3, 0.35, 0.4, 1])[0]
    print("stroke flows <0.25/0.25-0.3/0.3-0.35/0.35-0.4/>0.4:", hist.tolist())


if __name__ == "__main__":
    main()
