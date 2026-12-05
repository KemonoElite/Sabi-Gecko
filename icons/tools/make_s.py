"""Draws Sabi Gecko's S in the style of SamsungOne Bold (an original drawing,
not taken from the font): a centre line, stroked with flat ends so the
terminals are cut across the stroke, then squeezed vertically so the top and
bottom curves come out thinner than the sides, as in a typeface.

    pip install skia-pathops fonttools
    python3 icons/tools/make_s.py > s.txt   # path data for the 108x108 icon

Paste the output into icons/sabi.svg and both drawables in
android/app/src/main/res/drawable/sabi_icon_*.xml. Parameters can be
overridden on the command line, e.g. `w=10.5`."""
import sys, pathops
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.recordingPen import RecordingPen

P = dict(
    w=10.0,         # stroke width before squeezing
    squeeze=0.89,   # vertical scale: horizontal strokes end up w*squeeze
    width=32.0,     # centre-line width
    height=48.5,    # centre-line height before squeezing
    k=0.60,         # handle length; >0.55 is squarer than a circle
)
for a in sys.argv[1:]:
    k, v = a.split("="); P[k] = float(v)

def centreline(p):
    # Unit-box centre line, x right, y down.
    s = [
        ("M", (0.93, 0.155)),
        ("C", (0.86, 0.035), (0.70, 0.0), (0.50, 0.0)),
        ("C", (0.26, 0.0), (0.035, 0.105), (0.035, 0.265)),
        ("C", (0.035, 0.425), (0.27, 0.44), (0.50, 0.50)),
        ("C", (0.73, 0.56), (0.965, 0.59), (0.965, 0.75)),
        ("C", (0.965, 0.915), (0.74, 1.0), (0.48, 1.0)),
        ("C", (0.27, 1.0), (0.12, 0.955), (0.045, 0.83)),
    ]
    W, H = p["width"], p["height"]
    path = pathops.Path()
    pen = path.getPen()
    for op, *pts in s:
        pts = [(x * W, y * H) for x, y in pts]
        if op == "M": pen.moveTo(pts[0])
        else: pen.curveTo(*pts)
    pen.endPath()
    return path

def glyph(p):
    path = centreline(p)
    path.stroke(p["w"], pathops.LineCap.BUTT_CAP, pathops.LineJoin.ROUND_JOIN, 4)
    path.simplify()
    # Squeeze, then centre in the 108 viewport.
    rec = RecordingPen()
    path.draw(rec)
    xs, ys = [], []
    for _, pts in rec.value:
        for x, y in pts: xs.append(x); ys.append(y * p["squeeze"])
    cx = (min(xs) + max(xs)) / 2; cy = (min(ys) + max(ys)) / 2
    out = SVGPathPen(None, ntos=lambda v: ("%.2f" % v).rstrip("0").rstrip("."))
    rec.replay(TransformPen(out, (1, 0, 0, p["squeeze"], 54 - cx, 54 - cy)))
    bbox = (min(xs) - cx + 54, min(ys) - cy + 54, max(xs) - cx + 54, max(ys) - cy + 54)
    return out.getCommands(), bbox

if __name__ == "__main__":
    d, bbox = glyph(P)
    print(d)
    print("bbox", ["%.1f" % v for v in bbox], file=sys.stderr)
