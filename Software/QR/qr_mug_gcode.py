"""Generate MugBot G-code to draw a QR code in glaze on a mug.

Machine conventions (see Duet/sys/config.g):
  X = mug rotation in degrees (X+ moves the drawing point to the right when viewed rim-up)
  Y = mm from the mug base (Y+ towards the rim)
  Z = 0 is the glaze nozzle on the surface (surface map compensates for run-out/taper)
  E = microlitres of glaze

Writes two files so the user can check glaze is flowing before drawing:
  <name>-A-purge.gcode  hover over the first line and purge
  <name>-B-draw.gcode   draw the code

Usage: python qr_mug_gcode.py "HAPPY XMAS JOE XXX" out_dir [--module 1.6] [--diameter 80] ...
"""
import argparse
import math
import os

import segno


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("text")
    ap.add_argument("out_dir")
    ap.add_argument("--name", default="qr")
    ap.add_argument("--version", type=int, default=1)
    ap.add_argument("--error", default="M")
    ap.add_argument("--module", type=float, default=1.6, help="module size mm")
    ap.add_argument("--lines", type=int, default=2, help="glaze lines per module row")
    ap.add_argument("--bead", type=float, default=0.8, help="bead width mm (ends of runs are pulled in by half this)")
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

    qr = segno.make(a.text, version=a.version, error=a.error, boost_error=False)
    rows = [list(r) for r in qr.matrix]
    n = len(rows)
    deg_per_mm = 360.0 / (math.pi * a.diameter)
    size = n * a.module

    def gx(mm):  # mm from the left edge of the code -> X degrees
        if a.mirror:
            mm = size - mm
        return a.cx + (mm - size / 2) * deg_per_mm

    def gy(mm):  # mm down from the top edge of the code -> Y
        return a.cy + size / 2 - mm

    # Split the dark modules into horizontal runs (2+ modules), then vertical runs (2+ modules)
    # from what is left, then single-module dots. Short dashes bead up badly, so avoid them.
    used = [[False] * n for _ in range(n)]
    h_runs, v_runs, dots = [], [], []
    for r in range(n):
        c = 0
        while c < n:
            if rows[r][c]:
                c0 = c
                while c < n and rows[r][c]:
                    c += 1
                if c - c0 >= a.min_hrun:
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

    # Glaze strokes as (x0, y0, x1, y1) in code-mm (x from left, y down from top);
    # each run gets a.lines parallel passes, ordered serpentine
    pitch = a.module / a.lines
    strokes = []
    for r in range(n):
        for k in range(a.lines):
            y = r * a.module + (k + 0.5) * pitch
            segs = [(c0 * a.module + a.bead / 2, c1 * a.module - a.bead / 2) for rr, c0, c1 in h_runs if rr == r]
            if (r * a.lines + k) % 2:
                segs = [(e, s) for s, e in reversed(segs)]
            strokes.extend((s, y, e, y) for s, e in segs)
    for i, (c, r0, r1) in enumerate(v_runs):
        for k in range(a.lines):
            x = c * a.module + (k + 0.5) * pitch
            s, e = r0 * a.module + a.bead / 2, r1 * a.module - a.bead / 2
            strokes.append((x, s, x, e) if k % 2 == 0 else (x, e, x, s))
    dot_pts = [((c + 0.5) * a.module, (r + 0.5) * a.module) for r, c in sorted(dots)]

    f_draw = a.speed * 60
    out = []
    total_len = 0.0
    for x0, y0, x1, y1 in strokes:
        length = math.hypot(x1 - x0, y1 - y0)
        total_len += length
        out.append(f"G1 X{gx(x0):.3f} Y{gy(y0):.3f} F3000")
        out.append(f"G1 Z{a.z_draw:.2f} E{a.kick:.3f} F1200")
        if y0 == y1:  # along X: feed rate is in X units (deg) per minute
            out.append(f"G1 X{gx(x1):.3f} E{length * a.flow:.3f} F{f_draw * deg_per_mm:.0f}")
        else:
            out.append(f"G1 Y{gy(y1):.3f} E{length * a.flow:.3f} F{f_draw:.0f}")
        out.append(f"G1 Z{a.z_hop:.2f} E{-a.suck:.3f} F1200")
    for x, y in dot_pts:
        # Dot: plunge, push a fixed dose while making a tiny circle-ish move inside the module
        q = a.module / 4
        out.append(f"G1 X{gx(x - q):.3f} Y{gy(y):.3f} F3000")
        out.append(f"G1 Z{a.z_draw:.2f} E{a.kick:.3f} F1200")
        out.append(f"G1 X{gx(x + q):.3f} E{a.dot:.3f} F{f_draw * deg_per_mm / 2:.0f}")
        out.append(f"G1 Z{a.z_hop:.2f} E{-a.suck:.3f} F1200")
    runs = strokes

    s0, y0 = strokes[0][0], strokes[0][1]
    head = [f"; QR '{a.text}' v{qr.version}-{qr.error} {n}x{n}, module {a.module}mm, {size:.1f}mm square,",
            f"; centre X{a.cx} Y{a.cy}, mug {a.diameter}mm, {len(runs)} lines + {len(dot_pts)} dots, {total_len:.0f}mm of line,",
            f"; {total_len * a.flow + len(dot_pts) * a.dot + (len(runs) + len(dot_pts)) * (a.kick - a.suck):.1f}uL of glaze"]
    part_a = head + ["G90", "M83", "G1 Z5 F1200",
                     f"G1 X{gx(s0):.3f} Y{gy(y0):.3f} F3000",
                     f"G1 E{a.purge:.2f} F300"]
    # Finish with the nozzle lifted and moved to the rim end so the work can be inspected/photographed
    part_b = head + ["G90", "M83"] + out + ["G1 Z20 F1200", "G1 Y85 F1500"]

    os.makedirs(a.out_dir, exist_ok=True)
    for suffix, lines in (("A-purge", part_a), ("B-draw", part_b)):
        with open(os.path.join(a.out_dir, f"{a.name}-{suffix}.gcode"), "w", newline="\n") as f:
            f.write("\n".join(lines) + "\n")
    print("\n".join(head))
    print(f"X {gx(0):.1f}..{gx(size):.1f} deg, Y {gy(size):.1f}..{gy(0):.1f} mm")


if __name__ == "__main__":
    main()
