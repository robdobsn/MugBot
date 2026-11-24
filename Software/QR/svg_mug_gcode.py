"""Generate MugBot G-code from a plotter SVG (paths of straight segments, e.g. from Plotcaster).

Plotter drawings are made for a fine pen; shrunk to mug size their shading lines are far closer
together than a glaze line is wide. So the strokes are thinned: taken longest first, each stroke
(or the parts of it) is kept only where it stays at least --spacing from strokes already kept.
Outlines and isolated feature lines survive; dense shading is spread out.

  python svg_mug_gcode.py sketch.svg out_dir --name joesketch --height 70 --spacing 1.7 --cx 45 --cy 50

Writes the usual <name>-A-purge/-B-draw.gcode plus <name>-thinned.svg (mug-size preview).
"""
import argparse
import math
import re

import cv2
import numpy as np

from qr_mug_gcode import MugMap, draw_gcode, write_job

PX = 10  # occupancy raster pixels per mm


def read_svg_paths(path, layer=None):
    """Polylines from <path d="M x y L x y ..."> (absolute M/L only), in SVG units: (all, chosen) where
    chosen is just those inside <g id="layer"> (or all of them if no layer is given)."""
    svg = open(path, encoding="utf-8").read()
    every = parse_paths(svg)
    if not layer:
        return every, every
    m = re.search(r'<g[^>]*\sid="%s"[^>]*>(.*?)</g>' % re.escape(layer), svg, re.S)
    if not m:
        raise SystemExit(f"No layer <g id=\"{layer}\"> in {path}")
    return every, parse_paths(m.group(1))


def parse_paths(svg):
    out = []
    for d in re.findall(r'\sd="([^"]*)"', svg):
        if re.search(r"[A-KN-Za-km-z]", d):
            raise SystemExit("Only absolute M/L path commands are supported")
        for part in re.split(r"(?=M)", d):
            pts = [(float(x), float(y)) for x, y in re.findall(r"(-?[\d.]+)[ ,](-?[\d.]+)", part)]
            if len(pts) >= 2:
                out.append(pts)
    return out


def resample(pts, step):
    """Points every `step` along a polyline."""
    out = [pts[0]]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) / step))
        out += [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(1, n + 1)]
    return out


def length(pts):
    return sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))


def thin(paths, w_mm, h_mm, spacing, min_length, step=0.25):
    """Keep strokes, longest first, where they are at least `spacing` from strokes already kept."""
    occ = np.zeros((int(h_mm * PX) + 2, int(w_mm * PX) + 2), np.uint8)
    kept = []
    for p in sorted(paths, key=length, reverse=True):
        pts = resample(p, step)
        free = [occ[min(occ.shape[0] - 1, int(y * PX)), min(occ.shape[1] - 1, int(x * PX))] == 0 for x, y in pts]
        runs, cur = [], []
        for pt, f in zip(pts, free):
            if f:
                cur.append(pt)
            elif cur:
                runs.append(cur)
                cur = []
        if cur:
            runs.append(cur)
        for run in runs:
            if len(run) >= 2 and length(run) >= min_length:
                kept.append(run)
        for run in runs:  # mark after the whole stroke so it doesn't block itself
            if len(run) >= 2 and length(run) >= min_length:
                a = np.round(np.array(run) * PX * 16).astype(np.int32)
                cv2.polylines(occ, [a], False, 255, thickness=int(2 * spacing * PX), lineType=cv2.LINE_8, shift=4)
    return kept


def simplify(pts, tol):
    a = np.array(pts, np.float32).reshape(-1, 1, 2)
    return [tuple(p) for p in cv2.approxPolyDP(a, tol, False).reshape(-1, 2)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("svg")
    ap.add_argument("out_dir")
    ap.add_argument("--name", default="sketch")
    ap.add_argument("--height", type=float, default=70.0, help="drawing height on the mug, mm")
    ap.add_argument("--spacing", type=float, default=2.0,
                    help="closest two glaze lines may be, centre to centre, mm; 0 = keep every stroke (lettering)")
    ap.add_argument("--layer", help="draw only this <g id=...> layer (one glaze colour), placed from the whole drawing")
    ap.add_argument("--frame", help="x0,y0,x1,y1 in SVG units to scale and centre from, instead of the drawing's own extent "
                                     "(keeps an already-printed layer in place when the design grows)")
    ap.add_argument("--min-length", type=float, default=1.5, help="drop strokes (or pieces) shorter than this, mm")
    ap.add_argument("--diameter", type=float, default=82.0)
    ap.add_argument("--cx", type=float, default=45.0, help="centre X (deg)")
    ap.add_argument("--cy", type=float, default=50.0, help="centre Y (mm from base)")
    ap.add_argument("--view-distance", type=float, default=0.0)
    ap.add_argument("--flow", type=float, default=0.32,
                    help="uL per mm: about 1.2 mm lines (3.7 mm of width per uL/mm)")
    ap.add_argument("--z-draw", type=float, default=0.0)
    ap.add_argument("--z-hop", type=float, default=1.5)
    ap.add_argument("--kick", type=float, default=0.15)
    ap.add_argument("--suck", type=float, default=0.15)
    ap.add_argument("--speed", type=float, default=5.0)
    ap.add_argument("--purge", type=float, default=6.0)
    a = ap.parse_args()

    every, paths = read_svg_paths(a.svg, a.layer)
    allp = np.concatenate([np.array(p) for p in every])  # all layers, so colours line up
    (x0, y0), (x1, y1) = allp.min(0), allp.max(0)
    if a.frame:
        x0, y0, x1, y1 = (float(v) for v in a.frame.split(","))
    s = a.height / (y1 - y0)
    w = (x1 - x0) * s
    mm_paths = [[((x - x0) * s, (y - y0) * s) for x, y in p] for p in paths]
    if a.spacing > 0:
        kept = thin(mm_paths, w, a.height, a.spacing, a.min_length)
    else:
        kept = [p for p in mm_paths if length(p) >= a.min_length]
    kept = [simplify(p, 0.05) for p in kept]

    # Nearest-first order, reversing strokes where that is shorter
    order, left, pos = [], list(range(len(kept))), (0.0, 0.0)
    while left:
        best = min(left, key=lambda i: min(math.dist(pos, kept[i][0]), math.dist(pos, kept[i][-1])))
        if math.dist(pos, kept[best][-1]) < math.dist(pos, kept[best][0]):
            kept[best].reverse()
        order.append(kept[best])
        left.remove(best)
        pos = kept[best][-1]

    mug = MugMap(w, a.diameter, a.cx, a.cy, a.view_distance, height=a.height)

    def to_mug(path):  # drawing mm -> machine, split into ~1mm pieces so the mapping is followed
        out = []
        for (xa, ya), (xb, yb) in zip(path, path[1:]):
            n = max(1, math.ceil(math.hypot(xb - xa, yb - ya)))
            out += [mug.xy(xa + (xb - xa) * i / n, ya + (yb - ya) * i / n) for i in range(n)]
        return out + [mug.xy(*path[-1])]

    mpaths = [to_mug(p) for p in order]
    out, total = draw_gcode(mpaths, a.diameter, a.z_draw, a.z_hop, a.flow, a.kick, a.suck, a.speed)
    xs = [x for p in mpaths for x, _ in p]
    ys = [y for p in mpaths for _, y in p]
    head = [f"; SVG {a.svg}, {w:.1f} x {a.height:.1f}mm, centre X{a.cx} Y{a.cy}, mug {a.diameter}mm,",
            f"; {len(order)} of {len(paths)} strokes kept (spacing {a.spacing}mm), {total:.0f}mm of line, "
            f"{total * a.flow:.0f}uL of glaze"]
    write_job(a.out_dir, a.name, head, out, mpaths[0][0], a.purge)

    with open(f"{a.out_dir}/{a.name}-thinned.svg", "w", newline="\n") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.2f}mm" height="{a.height:.2f}mm" '
                f'viewBox="0 0 {w:.2f} {a.height:.2f}">\n<g fill="none" stroke="#000" stroke-width="1.2" '
                f'stroke-linecap="round" stroke-linejoin="round">\n')
        for p in order:
            f.write('<path d="M' + "L".join(f"{x:.2f} {y:.2f}" for x, y in p) + '"/>\n')
        f.write("</g>\n</svg>\n")
    print("\n".join(head))
    print(f"X {min(xs):.1f}..{max(xs):.1f} deg, Y {min(ys):.1f}..{max(ys):.1f} mm")


if __name__ == "__main__":
    main()
