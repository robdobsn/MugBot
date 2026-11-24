"""Generate MugBot G-code to draw a QR code in glaze on a mug.

Machine conventions (see Duet/sys/config.g):
  X = mug rotation in degrees (X+ moves the drawing point to the right when viewed rim-up)
  Y = mm from the mug base (Y+ towards the rim)
  Z = 0 is the glaze nozzle on the surface (surface map compensates for run-out/taper)
  E = microlitres of glaze

Writes two files so the user can check glaze is flowing before drawing:
  <name>-A-purge.gcode  hover over the first line and purge
  <name>-B-draw.gcode   draw the code

--view-distance pre-distorts the code so that a camera that distance from the mug surface, square on
to the code centre, sees a flat square code: modules get wider towards the sides (where the mug turns
away) and taller (where they are further from the camera). --module is then the apparent module size.

--shrink draws every dark area that much smaller on each edge to allow for glaze spreading.

Usage: python qr_mug_gcode.py "HAPPY XMAS JOE XXX" out_dir [--module 1.6] [--diameter 80] ...
"""
import argparse
import math
import os

import segno


class MugMap:
    """Maps code coordinates (q mm across from the left edge, p mm down from the top edge)
    to machine X (degrees) and Y (mm)."""

    def __init__(self, size, diameter, cx, cy, view_distance=0.0, mirror=False, height=None):
        self.size, self.cx, self.cy = size, cx, cy
        self.height = height or size  # for pictures that aren't square
        self.r = diameter / 2
        self.d = view_distance
        self.mirror = mirror
        if self.d:
            tangent = math.acos(self.r / (self.d + self.r))
            if self._u(tangent) <= size / 2:
                raise SystemExit(f"Code too big to pre-distort: at {self.d}mm the widest a code on this mug "
                                 f"can look is {2 * self._u(tangent):.1f}mm")

    def _u(self, th):  # apparent offset from the centre of a surface point th radians round from the centre
        return self.r * math.sin(th) * self.d / (self.d + self.r * (1 - math.cos(th)))

    def theta(self, q):  # radians round the mug from the code centre
        u = (self.size - q if self.mirror else q) - self.size / 2
        if not self.d:
            return u / self.r
        lo, hi = 0.0, math.pi / 2
        for _ in range(50):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if self._u(mid) < abs(u) else (lo, mid)
        return math.copysign(lo, u)

    def xy(self, q, p):
        th = self.theta(q)
        k = (self.d + self.r * (1 - math.cos(th))) / self.d if self.d else 1.0
        return self.cx + math.degrees(th), self.cy + (self.height / 2 - p) * k

    def stretch(self, q):  # physical mm on the mug per mm of code, across
        h = 0.01
        return abs(self.theta(q + h) - self.theta(q - h)) * self.r / (2 * h)


def qr_matrix(text, version, error):
    qr = segno.make(text, version=version, error=error, boost_error=False, micro=False)
    return qr, [list(r) for r in qr.matrix]


def plan_strokes(rows, module, lines, bead, shrink, min_hrun, mug):
    """Glaze strokes in code mm as (x0, y0, x1, y1): horizontal passes serpentine, then vertical runs,
    plus single-module dots. Run ends are pulled in by half a bead plus the shrink, in mug mm."""
    n = len(rows)
    # Split the dark modules into horizontal runs, then vertical runs (2+ modules) from what is left,
    # then single-module dots. Short dashes bead up badly, so avoid them.
    used = [[False] * n for _ in range(n)]
    h_runs, v_runs, dots = [], [], []
    for r in range(n):
        c = 0
        while c < n:
            if rows[r][c]:
                c0 = c
                while c < n and rows[r][c]:
                    c += 1
                if c - c0 >= min_hrun:
                    h_runs.append((r, c0, c))
                    for cc in range(c0, c):
                        used[r][cc] = True
            else:
                c += 1
    for c in range(n):
        r = 0
        while r < n:
            if rows[r][c] and not used[r][c]:
                r0 = r
                while r < n and rows[r][c] and not used[r][c]:
                    r += 1
                if r - r0 >= 2:
                    v_runs.append((c, r0, r))
                else:
                    dots.append((r0, c))
            else:
                r += 1

    inset = bead / 2 + shrink

    def pull_in(q, sign):  # move a run end inwards by `inset` mm measured on the mug
        return q + sign * inset / mug.stretch(q)

    # Pass positions across a module, from the first to the last, inside the shrunk band
    if lines == 1:
        offsets = [module / 2]
    else:
        lo, hi = inset, module - inset
        offsets = [lo + (hi - lo) * k / (lines - 1) for k in range(lines)]

    strokes = []
    for r in range(n):
        for k, off in enumerate(offsets):
            y = r * module + off
            segs = [(pull_in(c0 * module, 1), pull_in(c1 * module, -1)) for rr, c0, c1 in h_runs if rr == r]
            if (r * lines + k) % 2:
                segs = [(e, s) for s, e in reversed(segs)]
            strokes.extend((s, y, e, y) for s, e in segs)
    for c, r0, r1 in v_runs:
        for k, off in enumerate(offsets):
            x = c * module + off
            s, e = r0 * module + inset, r1 * module - inset
            strokes.append((x, s, x, e) if k % 2 == 0 else (x, e, x, s))
    dot_pts = [((c + 0.5) * module, (r + 0.5) * module) for r, c in sorted(dots)]
    return strokes, dot_pts


def draw_gcode(paths, diameter, z_draw, z_hop, flow, kick, suck, speed, travel_lift=5.0, travel_min=3.0):
    """G-code for glaze paths given as lists of machine (X deg, Y mm) points: travel to the start,
    plunge pushing `kick`, draw, lift pulling back `suck`. `flow` is uL per mm, or a list with one
    value per path. Travels longer than travel_min mm go up to z_draw + travel_lift first, so the
    nozzle can't drag over glaze already on the mug. Returns (lines, mm of glaze line)."""
    mm_per_deg = math.pi * diameter / 360.0
    f_draw = speed * 60  # mm/min on the mug
    flows = flow if isinstance(flow, list) else [flow] * len(paths)
    out, total = [], 0.0
    prev = None
    for pts, fl in zip(paths, flows):
        if prev and math.hypot((pts[0][0] - prev[0]) * mm_per_deg, pts[0][1] - prev[1]) > travel_min:
            out.append(f"G1 Z{z_draw + travel_lift:.2f} F1200")
        prev = pts[-1]
        out.append(f"G1 X{pts[0][0]:.3f} Y{pts[0][1]:.3f} F3000")
        out.append(f"G1 Z{z_draw:.2f} E{kick:.3f} F1200")
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            # RRF feed rate is in machine units (degrees and mm mixed), so scale to keep the mug speed
            phys = math.hypot((x1 - x0) * mm_per_deg, y1 - y0)
            if phys < 1e-6:
                continue
            f = f_draw * math.hypot(x1 - x0, y1 - y0) / phys
            out.append(f"G1 X{x1:.3f} Y{y1:.3f} E{phys * fl:.3f} F{f:.0f}")
            total += phys
        out.append(f"G1 Z{z_hop:.2f} E{-suck:.3f} F1200")
    return out, total


def write_job(out_dir, name, head, draw_lines, start, purge):
    """Write <name>-A-purge.gcode (hover over the start and purge) and <name>-B-draw.gcode."""
    part_a = head + ["G90", "M83", "G1 Z5 F1200", f"G1 X{start[0]:.3f} Y{start[1]:.3f} F3000", f"G1 E{purge:.2f} F300"]
    # Finish with the nozzle lifted and moved to the rim end so the work can be inspected/photographed
    part_b = head + ["G90", "M83"] + draw_lines + ["G1 Z20 F1200", "G1 Y85 F1500"]
    os.makedirs(out_dir, exist_ok=True)
    for suffix, lines in (("A-purge", part_a), ("B-draw", part_b)):
        with open(os.path.join(out_dir, f"{name}-{suffix}.gcode"), "w", newline="\n") as f:
            f.write("\n".join(lines) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("text")
    ap.add_argument("out_dir")
    ap.add_argument("--name", default="qr")
    ap.add_argument("--version", type=int, default=1, help="QR version; 0 = the smallest that fits")
    ap.add_argument("--error", default="M")
    ap.add_argument("--module", type=float, default=1.6, help="module size mm (apparent size with --view-distance)")
    ap.add_argument("--size", type=float, default=0.0, help="whole code size mm (sets --module)")
    ap.add_argument("--lines", type=int, default=2, help="glaze lines per module row; 0 = about one per 0.8 mm")
    ap.add_argument("--bead", type=float, default=0.8, help="bead width mm (ends of runs are pulled in by half this)")
    ap.add_argument("--shrink", type=float, default=0.0, help="draw dark areas this much smaller on each edge (mm)")
    ap.add_argument("--view-distance", type=float, default=0.0,
                    help="pre-distort for a camera this far (mm) from the mug surface; 0 = plain wrap")
    ap.add_argument("--diameter", type=float, default=80.0, help="mug diameter mm")
    ap.add_argument("--cx", type=float, default=0.0, help="centre X (deg)")
    ap.add_argument("--cy", type=float, default=40.0, help="centre Y (mm from base)")
    ap.add_argument("--z-draw", type=float, default=0.0)
    ap.add_argument("--z-hop", type=float, default=1.5, help="lift between lines (low hops drag drips into dots)")
    ap.add_argument("--flow", type=float, default=0.28, help="uL of glaze per mm of line")
    ap.add_argument("--kick", type=float, default=0.2, help="extra uL pushed as each line starts")
    ap.add_argument("--suck", type=float, default=0.2, help="uL pulled back as each line ends")
    ap.add_argument("--speed", type=float, default=5.0, help="drawing speed mm/s")
    ap.add_argument("--purge", type=float, default=6.0, help="uL purged while hovering in part A")
    ap.add_argument("--dot", type=float, default=1.0, help="uL for an isolated single-module dot")
    ap.add_argument("--min-hrun", type=int, default=2,
                    help="shortest horizontal run in modules; 1 draws everything as horizontal lines (fine for big modules)")
    ap.add_argument("--mirror", action="store_true", help="flip left/right")
    a = ap.parse_args()

    qr, rows = qr_matrix(a.text, a.version or None, a.error)
    n = len(rows)
    if a.size:
        a.module = a.size / n
    if not a.lines:
        a.lines = max(2, min(5, round(a.module / 0.8)))
    size = n * a.module
    mug = MugMap(size, a.diameter, a.cx, a.cy, a.view_distance, a.mirror)
    mm_per_deg = math.pi * a.diameter / 360.0
    strokes, dot_pts = plan_strokes(rows, a.module, a.lines, a.bead, a.shrink, a.min_hrun, mug)

    f_draw = a.speed * 60  # mm/min on the mug

    def move(x0, y0, x1, y1, e):
        # RRF feed rate is in machine units (degrees and mm mixed), so scale to keep the mug speed
        mach = math.hypot(x1 - x0, y1 - y0)
        phys = math.hypot((x1 - x0) * mm_per_deg, y1 - y0)
        f = f_draw * mach / phys if phys else f_draw
        return f"G1 X{x1:.3f} Y{y1:.3f} E{e:.3f} F{f:.0f}", phys

    # Split each stroke into ~1mm pieces so pre-distorted rows follow their curve
    paths = []
    for q0, p0, q1, p1 in strokes:
        steps = max(1, math.ceil(math.hypot(q1 - q0, p1 - p0)))
        paths.append([mug.xy(q0 + (q1 - q0) * i / steps, p0 + (p1 - p0) * i / steps) for i in range(steps + 1)])
    out, total_len = draw_gcode(paths, a.diameter, a.z_draw, a.z_hop, a.flow, a.kick, a.suck, a.speed)
    for q, p in dot_pts:
        # Dot: plunge, push a fixed dose while making a short move inside the module
        h = a.module / 4
        (x0, y0), (x1, y1) = mug.xy(q - h, p), mug.xy(q + h, p)
        out.append(f"G1 X{x0:.3f} Y{y0:.3f} F3000")
        out.append(f"G1 Z{a.z_draw:.2f} E{a.kick:.3f} F1200")
        out.append(move(x0, y0, x1, y1, a.dot)[0])
        out.append(f"G1 Z{a.z_hop:.2f} E{-a.suck:.3f} F1200")

    xs = [mug.xy(0, 0)[0], mug.xy(size, 0)[0]]
    ys = [mug.xy(q, p)[1] for q in (0, size / 2, size) for p in (0, size)]
    view = f", pre-distorted for a camera {a.view_distance:.0f}mm away" if a.view_distance else ""
    head = [f"; QR '{a.text}' v{qr.version}-{qr.error} {n}x{n}, module {a.module}mm, {size:.1f}mm square{view},",
            f"; centre X{a.cx} Y{a.cy}, mug {a.diameter}mm, shrink {a.shrink}mm, {len(strokes)} lines + {len(dot_pts)} dots, "
            f"{total_len:.0f}mm of line,",
            f"; {total_len * a.flow + len(dot_pts) * a.dot:.1f}uL of glaze"]
    write_job(a.out_dir, a.name, head, out, mug.xy(strokes[0][0], strokes[0][1]), a.purge)
    print("\n".join(head))
    print(f"X {min(xs):.1f}..{max(xs):.1f} deg, Y {min(ys):.1f}..{max(ys):.1f} mm")


if __name__ == "__main__":
    main()
