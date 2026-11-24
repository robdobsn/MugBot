"""Build the 'Happy Xmas / Love Dad' design as a two-colour plotter SVG for svg_mug_gcode.py.

"Happy Xmas" is inflated balloon lettering: Hershey single-stroke sans letters thickened, filled with
green lines that follow the letter outline inwards, and ringed in red just outside. "Joe", "Love Dad x" and
"2026" are a single-stroke script. Layers (one per glaze colour, printed as separate jobs that line up because both
are placed from the whole design's extent):
  green - balloon letter fill, holly leaves (print first)
  red   - balloon letter outlines, "Joe", "Love Dad x", "2026", holly berries

  python xmas_dad_svg.py ../../Drawings/designs/xmas-dad.svg
"""
import math
import sys

from HersheyFonts import HersheyFonts
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union


def text_lines(text, font, size):
    """Polylines (lists of (x, y), y down) for `text`, starting at x=0 on the baseline y=0."""
    f = HersheyFonts()
    f.load_default_font(font)
    f.normalize_rendering(size)
    lines = []
    for (x1, y1), (x2, y2) in f.lines_for_text(text):
        a, b = (x1, -y1), (x2, -y2)
        if lines and math.dist(lines[-1][-1], a) < 1e-6:
            lines[-1].append(b)
        else:
            lines.append([a, b])
    return lines


def bounds(lines):
    xs = [x for l in lines for x, _ in l]
    ys = [y for l in lines for _, y in l]
    return min(xs), min(ys), max(xs), max(ys)


def place(lines, cx, top):
    """Move lines so they are centred on x=cx with their top edge at y=top."""
    x0, y0, x1, _ = bounds(lines)
    dx, dy = cx - (x0 + x1) / 2, top - y0
    return [[(x + dx, y + dy) for x, y in l] for l in lines]


def rings(geom, min_area=0.0):
    """Boundary rings of a (multi)polygon, skipping holes smaller than min_area mm^2."""
    polys = [geom] if isinstance(geom, Polygon) else list(getattr(geom, "geoms", []))
    out = []
    for p in polys:
        if p.is_empty:
            continue
        out.append(list(p.exterior.coords))
        out += [list(i.coords) for i in p.interiors if Polygon(i).area >= min_area]
    return out


def balloon(lines, radius, line_w, pitch, gap):
    """Inflate single-stroke lettering: (fill rings working inwards from the edge, outline rings outside)."""
    fat = unary_union([LineString(l).buffer(radius, quad_segs=12) for l in lines if len(l) > 1])
    fill, d = [], line_w / 2
    while True:
        g = fat.buffer(-d, quad_segs=8)
        if g.is_empty:
            break
        fill += rings(g)
        d += pitch
    outline = rings(fat.buffer(gap + line_w / 2, quad_segs=12), min_area=6.0)
    return fill, outline


def holly_leaf(length, width, spikes=4, bend=1.2):
    """Outline of a holly leaf along +x from the origin (stem end): scalloped bays between sharp points,
    a slightly curved midrib, plus the vein."""
    n = 160
    top, bot = [], []
    for i in range(n + 1):
        t = i / n
        x = t * length
        mid = bend * math.sin(math.pi * t)  # midrib curves gently
        env = width / 2 * math.sin(math.pi * t) ** 0.7
        # points at t = (k + 0.5) / spikes, round bays between them
        k = abs(math.cos(math.pi * spikes * t))
        prof = env * (0.62 + 0.38 * k ** 4)
        top.append((x, mid - prof))
        bot.append((x, mid + prof))
    outline = top + bot[::-1][1:]
    vein = [(length * 0.06 + j * length * 0.84 / 20, bend * math.sin(math.pi * (0.06 + j * 0.84 / 20))) for j in range(21)]
    return [outline, vein]


def rotate(lines, ang, ox, oy):
    c, s = math.cos(ang), math.sin(ang)
    return [[(ox + x * c - y * s, oy + x * s + y * c) for x, y in l] for l in lines]


def berry(cx, cy, r):
    """A filled berry: a tight spiral from the outside in."""
    pts, turns, n = [], 2.5, 60
    for i in range(n + 1):
        t = i / n
        a = t * turns * 2 * math.pi
        rr = r * (1 - t * 0.85)
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    return [pts]


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "xmas-dad.svg"
    cx = 40.0
    red, green = [], []

    # Holly sprig on top: two leaves from a point, three berries where they meet
    hx, hy = cx, 6.0
    green += rotate([[(x, -y) for x, y in l] for l in holly_leaf(13, 6.5)], math.radians(195), hx - 1.3, hy + 0.4)
    green += rotate(holly_leaf(13, 6.5), math.radians(-15), hx + 1.3, hy + 0.4)
    for bx, by in [(-1.9, 1.4), (1.9, 1.4), (0, -1.0)]:
        red += berry(hx + bx, hy + by, 1.3)

    # Balloon "Happy" / "Xmas": green fill, red outline
    top = 12.5
    for text in ["Happy", "Xmas"]:
        lines = place(text_lines(text, "futural", 16.5), cx, top)
        fill, outline = balloon(lines, radius=1.5, line_w=0.95, pitch=0.8, gap=0.7)
        green += fill
        red += outline
        top = bounds(outline)[3] + 1.5

    # Who it's for, from whom, and the year, in red script. Added after the green was printed, so this block
    # only grows downwards: everything above it (and the green) keeps its place in the old frame
    # (svg_mug_gcode.py --frame 2,2,59.795,64.083).
    t = top - 0.3
    for text, size, gap in [("Joe", 9.5, 0.8), ("Love Dad x", 9, 1.2), ("2026", 7.5, 0)]:
        lines = place(text_lines(text, "scriptc", size), cx, t)
        red += lines
        t = bounds(lines)[3] + gap

    allx0, ally0, allx1, ally1 = bounds(red + green)
    pad = 2
    w, h = allx1 - allx0 + 2 * pad, ally1 - ally0 + 2 * pad
    sh = lambda ls: [[(x - allx0 + pad, y - ally0 + pad) for x, y in l] for l in ls]

    def group(name, colour, ls):
        paths = "\n".join('<path d="M' + "L".join(f"{x:.3f} {y:.3f}" for x, y in l) + '"/>' for l in sh(ls))
        return (f'<g id="{name}" fill="none" stroke="{colour}" stroke-width="1" stroke-linecap="round" '
                f'stroke-linejoin="round">\n{paths}\n</g>')

    with open(out, "w", newline="\n", encoding="utf-8") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:.2f}mm" height="{h:.2f}mm" viewBox="0 0 {w:.2f} {h:.2f}">\n')
        f.write(group("green", "#1e7b34", green) + "\n" + group("red", "#c0161c", red) + "\n</svg>\n")
    print(f"{out}: {w:.1f} x {h:.1f} mm, red {len(red)} strokes, green {len(green)} strokes")


if __name__ == "__main__":
    main()
