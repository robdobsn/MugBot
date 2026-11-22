"""Simulate how a MugBot QR job looks to a phone camera, and try to decode it.

Reads a <name>-B-draw.gcode, paints each glaze line onto the unrolled mug surface at the width glaze
actually spreads to, wraps that round the mug and renders the view from a pinhole camera square on to
the code centre at one or more distances. Each view is decoded with OpenCV.

  python qr_mug_sim.py job-B-draw.gcode out_dir --diameter 82 --width 1.8 --dist 150 200 300

Also writes <name>-wrap.pdf: the unrolled code at 1:1 for printing on paper and wrapping round a mug.
"""
import argparse
import math
import os
import re

import cv2
import numpy as np
import zxingcpp

PX = 10  # texture pixels per mm


def read_strokes(path, mm_per_deg):
    """Glaze lines as lists of (X deg, Y mm) points, from moves that extrude at the drawing height,
    and each line's flow in uL per mm."""
    strokes, flows, cur = [], [], None
    x = y = z = 0.0
    for raw in open(path):
        line = raw.split(";")[0].strip()
        if not re.match(r"G0?1\b", line):
            continue
        v = {k: float(n) for k, n in re.findall(r"([XYZE])(-?[\d.]+)", line)}
        nx, ny, nz = v.get("X", x), v.get("Y", y), v.get("Z", z)
        if v.get("E", 0) > 0 and nz <= 1 and (nx, ny) != (x, y):
            if cur is None:
                cur = [(x, y)]
                strokes.append(cur)
                flows.append([0.0, 0.0])
            cur.append((nx, ny))
            flows[-1][0] += v["E"]
            flows[-1][1] += math.hypot((nx - x) * mm_per_deg, ny - y)
        else:
            cur = None
        x, y, z = nx, ny, nz
    return strokes, [e / n if n else 0 for e, n in flows]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("gcode")
    ap.add_argument("out_dir")
    ap.add_argument("--diameter", type=float, default=82.0)
    ap.add_argument("--width", type=float, default=1.8, help="glaze line width after spreading, mm")
    ap.add_argument("--width-per-flow", type=float, default=0.0,
                    help="if set, draw each line this many mm wide per uL/mm of its flow instead of --width")
    ap.add_argument("--dist", type=float, nargs="+", default=[200.0], help="camera distance from the mug surface, mm")
    ap.add_argument("--fov", type=float, default=30.0, help="rendered field of view, degrees")
    a = ap.parse_args()

    r = a.diameter / 2
    mm_per_deg = math.pi * a.diameter / 360
    strokes, flows = read_strokes(a.gcode, mm_per_deg)
    xs = [p[0] for s in strokes for p in s]
    ys = [p[1] for s in strokes for p in s]
    x_mid, y_mid = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2

    # Unrolled surface: across = arc mm from the code centre, up = Y; generous margins for the quiet zone
    half_w = (max(xs) - min(xs)) / 2 * mm_per_deg + 20
    half_h = (max(ys) - min(ys)) / 2 + 20
    tw, th = int(2 * half_w * PX), int(2 * half_h * PX)
    tex = np.full((th, tw), 255, np.uint8)
    for s, fl in zip(strokes, flows):
        lw = fl * a.width_per_flow if a.width_per_flow else a.width
        pts = np.array([[(px - x_mid) * mm_per_deg * PX + tw / 2, (y_mid - py) * PX + th / 2] for px, py in s])
        cv2.polylines(tex, [np.round(pts * 16).astype(np.int32)], False, 0,
                      thickness=max(1, int(lw * PX)), lineType=cv2.LINE_AA, shift=4)

    name = os.path.basename(a.gcode).replace("-B-draw.gcode", "")
    os.makedirs(a.out_dir, exist_ok=True)
    cv2.imwrite(os.path.join(a.out_dir, f"{name}-unrolled.png"), tex)
    write_wrap_pdf(tex, half_w, half_h, os.path.join(a.out_dir, f"{name}-wrap.pdf"), name, a)

    det = cv2.QRCodeDetector()
    size = 900
    for dist in a.dist:
        # Camera on the line through the mug axis and the code centre, `dist` from the surface.
        # Image plane coords (u across, v up) in mm at the camera's focal length f.
        f = size / 2 / math.tan(math.radians(a.fov / 2))
        jj, ii = np.meshgrid(np.arange(size), np.arange(size))
        du = (jj - size / 2) / f
        dv = (size / 2 - ii) / f
        # Ray from camera at (cam_z = dist + r from the axis) towards -z: hits x^2 + z^2 = r^2
        cz = dist + r
        A = du * du + 1
        B = -2 * cz
        C = cz * cz - r * r
        disc = B * B - 4 * A * C
        hit = disc >= 0
        t = np.where(hit, (-B - np.sqrt(np.maximum(disc, 0))) / (2 * A), 0)
        px, pz, py = du * t, cz - t, dv * t
        theta = np.arctan2(px, pz)
        mx = (theta * r * PX + tw / 2).astype(np.float32)
        my = (th / 2 - py * PX).astype(np.float32)
        view = cv2.remap(tex, mx, my, cv2.INTER_AREA, borderValue=255)
        view[~hit] = 90  # background beyond the mug
        cv2.imwrite(os.path.join(a.out_dir, f"{name}-view{dist:.0f}.png"), view)
        print(f"{name}: camera {dist:.0f}mm from the mug: {decode(det, view)}")
    print(f"{name}: unrolled flat: {decode(det, tex)}")


def decode(det, img):
    # Two decoders: OpenCV's is strict; zxing-cpp is the library behind many phone scanner apps
    cv = det.detectAndDecode(img)[0]
    zx = [r.text for r in zxingcpp.read_barcodes(img) if r.valid]
    return f"opencv {'OK' if cv else '--'}, zxing {'OK' if zx else '--'}"


def write_wrap_pdf(tex, half_w, half_h, path, name, a):
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.fromarray(tex).save(buf, "PNG")
    buf.seek(0)
    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    c.setFont("Helvetica-Bold", 12)
    c.drawString(15 * mm, h - 15 * mm, f"{name}: unrolled for a {a.diameter:.0f}mm mug, glaze lines {a.width}mm wide")
    c.setFont("Helvetica", 9)
    c.drawString(15 * mm, h - 21 * mm, "Print at 100% (no fit to page). Cut along the frame, wrap round the mug with the rim at the top.")
    x0, y0 = (w - 2 * half_w * mm) / 2, h - 30 * mm - 2 * half_h * mm
    c.drawImage(ImageReader(buf), x0, y0, 2 * half_w * mm, 2 * half_h * mm)
    c.rect(x0, y0, 2 * half_w * mm, 2 * half_h * mm)
    c.line(15 * mm, 20 * mm, 115 * mm, 20 * mm)
    c.drawString(15 * mm, 14 * mm, "100 mm")
    c.save()


if __name__ == "__main__":
    main()
