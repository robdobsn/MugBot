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
    ap.add_argument("--z-hop", type=float, default=0.4)
    ap.add_argument("--flow", type=float, default=0.28, help="uL of glaze per mm of line")
    ap.add_argument("--kick", type=float, default=0.2, help="extra uL pushed as each line starts")
    ap.add_argument("--suck", type=float, default=0.2, help="uL pulled back as each line ends")
    ap.add_argument("--speed", type=float, default=5.0, help="drawing speed mm/s")
    ap.add_argument("--purge", type=float, default=6.0, help="uL purged while hovering in part A")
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

    # Build the glaze runs: one horizontal line per pass, serpentine order
    runs = []
    pitch = a.module / a.lines
    for r, row in enumerate(rows):
        for k in range(a.lines):
            y = r * a.module + (k + 0.5) * pitch
            segs = []
            c = 0
            while c < n:
                if row[c]:
                    c0 = c
                    while c < n and row[c]:
                        c += 1
                    segs.append((c0 * a.module + a.bead / 2, c * a.module - a.bead / 2))
                else:
                    c += 1
            if (r * a.lines + k) % 2:
                segs = [(e, s) for s, e in reversed(segs)]
            runs.extend((s, e, y) for s, e in segs)

    f_draw_y = a.speed * 60
    out = []
    total_len = 0.0
    for s, e, y in runs:
        length = abs(e - s)
        total_len += length
        out.append(f"G1 X{gx(s):.3f} Y{gy(y):.3f} F3000")
        out.append(f"G1 Z{a.z_draw:.2f} E{a.kick:.3f} F1200")
        # Feed rate is in X units (deg) per minute for moves along X
        out.append(f"G1 X{gx(e):.3f} E{length * a.flow:.3f} F{f_draw_y * deg_per_mm:.0f}")
        out.append(f"G1 Z{a.z_hop:.2f} E{-a.suck:.3f} F1200")

    s0, _, y0 = runs[0]
    head = [f"; QR '{a.text}' v{qr.version}-{qr.error} {n}x{n}, module {a.module}mm, {size:.1f}mm square,",
            f"; centre X{a.cx} Y{a.cy}, mug {a.diameter}mm, {len(runs)} lines, {total_len:.0f}mm of line,",
            f"; {total_len * a.flow + len(runs) * (a.kick - a.suck):.1f}uL of glaze"]
    part_a = head + ["G90", "M83", "G1 Z5 F1200",
                     f"G1 X{gx(s0):.3f} Y{gy(y0):.3f} F3000",
                     f"G1 E{a.purge:.2f} F300"]
    part_b = head + ["G90", "M83"] + out + ["G1 Z8 F1200", "G1 X0 Y40 F3000"]

    os.makedirs(a.out_dir, exist_ok=True)
    for suffix, lines in (("A-purge", part_a), ("B-draw", part_b)):
        with open(os.path.join(a.out_dir, f"{a.name}-{suffix}.gcode"), "w", newline="\n") as f:
            f.write("\n".join(lines) + "\n")
    print("\n".join(head))
    print(f"X {gx(0):.1f}..{gx(size):.1f} deg, Y {gy(size):.1f}..{gy(0):.1f} mm")


if __name__ == "__main__":
    main()
