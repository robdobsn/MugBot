"""A4 test sheet of the mug QR code at several exact sizes, to print, cut out and wrap round a mug
to see how large the code can be before the curvature stops it scanning.

Sizes are the 21x21 code itself (no quiet zone), matching what qr_mug_gcode.py draws in glaze.
Print at 100% / "actual size" - check the 100mm scale bar.

Usage: python qr_size_sheet.py out.pdf [--text "HAPPY XMAS JOE XXX"] [--diameter 80]
"""
import argparse
import math

import segno
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfgen import canvas

SIZES = [30, 40, 50, 60, 70]


def draw_qr(c, matrix, x, y_top, size):
    n = len(matrix)
    m = size / n
    c.setFillColorRGB(0, 0, 0)
    for r, row in enumerate(matrix):
        col = 0
        while col < n:
            if row[col]:
                c0 = col
                while col < n and row[col]:
                    col += 1
                # Merge runs and overlap rows slightly so no hairline gaps appear when printed
                c.rect((x + c0 * m) * mm, (y_top - (r + 1) * m - 0.02) * mm, (col - c0) * m * mm, (m + 0.04) * mm,
                       stroke=0, fill=1)
            else:
                col += 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--text", default="HAPPY XMAS JOE XXX")
    ap.add_argument("--diameter", type=float, default=80.0)
    a = ap.parse_args()

    qr = segno.make(a.text, version=1, error="M", boost_error=False)
    matrix = [list(r) for r in qr.matrix]
    n = len(matrix)

    page_w, page_h = 210, 297
    c = canvas.Canvas(a.out, pagesize=A4)
    c.setTitle("MugBot QR size test")

    margin_top, x_code = 12, 15
    gap = (page_h - 2 * margin_top - sum(SIZES)) / (len(SIZES) - 1)
    circ = math.pi * a.diameter

    # Header and 100mm scale bar (bottom right, beside the largest code) to check the print scale
    c.setFont("Helvetica-Bold", 10)
    c.drawString(100 * mm, 38 * mm, "MugBot QR size test")
    c.setFont("Helvetica", 8)
    c.drawString(100 * mm, 33 * mm, f'"{a.text}"  -  QR v{qr.version}-{qr.error}, {n}x{n} modules')
    c.drawString(100 * mm, 29 * mm, "Print at 100% (actual size). The bar below must measure 100 mm.")
    bar_y = 22
    c.setLineWidth(0.3)
    c.line(100 * mm, bar_y * mm, 200 * mm, bar_y * mm)
    for i in range(0, 101, 10):
        tick = 3 if i % 50 == 0 else 1.5
        c.line((100 + i) * mm, bar_y * mm, (100 + i) * mm, (bar_y - tick) * mm)
    c.drawString(100 * mm, (bar_y - 6) * mm, "0")
    c.drawRightString(200 * mm, (bar_y - 6) * mm, "100 mm")

    y_top = page_h - margin_top
    for size in SIZES:
        draw_qr(c, matrix, x_code, y_top, size)
        # Light dashed cut guide 2mm outside the code
        c.setStrokeColorRGB(0.6, 0.6, 0.6)
        c.setDash(2, 2)
        c.setLineWidth(0.2)
        c.rect((x_code - 2) * mm, (y_top - size - 2) * mm, (size + 4) * mm, (size + 4) * mm, stroke=1, fill=0)
        c.setDash()
        c.setFillColorRGB(0, 0, 0)
        lx, ly = x_code + size + 8, y_top - size / 2
        c.setFont("Helvetica-Bold", 11)
        c.drawString(lx * mm, (ly + 3) * mm, f"{size} mm")
        c.setFont("Helvetica", 8)
        c.drawString(lx * mm, (ly - 2) * mm,
                     f"module {size / n:.2f} mm  -  {size / circ * 360:.0f} deg ({size / circ * 100:.0f}% of the way round)"
                     f" on a {a.diameter:.0f} mm mug")
        y_top -= size + gap

    c.showPage()
    c.save()


if __name__ == "__main__":
    main()
