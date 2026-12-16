"""inspect_pptx.py <pptx>: JSON per slide: shapes, text, position/size in inches, font sizes, charts;
flags shapes beyond the slide, overlapping text boxes, text likely overflowing its box (lines x font size
vs box height, an estimate), text below 10pt, and leftover placeholder text."""
import sys, json, math, re
from pptx import Presentation

EMU = 914400
NS = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main",
      "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
      "c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
PLACEHOLDER_TEXT = re.compile(r"click to (add|edit)|lorem ipsum|\bTODO\b|\bTBD\b|XXX|\[insert|\[placeholder", re.I)


def inch(v):
    return None if v is None else round(v / EMU, 3)


def sz_from_xml(el, lvl=1):
    """First explicit sz (hundredths of a pt) under an lstStyle / txStyle / txBody element."""
    if el is None:
        return None
    for path in (f".//a:lvl{lvl}pPr/a:defRPr", ".//a:defRPr", ".//a:rPr", ".//a:endParaRPr"):
        for e in el.findall(path, NS):
            if e.get("sz"):
                return int(e.get("sz")) / 100
    return None


def master_default(shape, slide):
    master = slide.slide_layout.slide_master
    tx = master.element.find("p:txStyles", NS)
    if tx is None:
        return None
    kind = "other"
    if shape.is_placeholder:
        kind = "title" if "TITLE" in str(shape.placeholder_format.type) else "body"
    node = tx.find({"title": "p:titleStyle", "body": "p:bodyStyle", "other": "p:otherStyle"}[kind], NS)
    return sz_from_xml(node)


def inherited_size(shape, slide):
    """Shape lstStyle, then the matching layout placeholder, then the master's text styles."""
    s = sz_from_xml(shape.text_frame._txBody.find("a:lstStyle", NS))
    if s:
        return s, "shape-lstStyle"
    if shape.is_placeholder:
        try:
            idx = shape.placeholder_format.idx
            for lp in slide.slide_layout.placeholders:
                if lp.placeholder_format.idx == idx:
                    s = sz_from_xml(lp.text_frame._txBody)
                    if s:
                        return s, "layout"
                    break
        except Exception:
            pass
    s = master_default(shape, slide)
    if s:
        return s, "master"
    return 18.0, "default-guess"


def body_pr(shape):
    return shape.text_frame._txBody.find("a:bodyPr", NS)


def autofit(shape):
    bp = body_pr(shape)
    if bp is None:
        return None, 1.0, None
    wrap = bp.get("wrap")
    na = bp.find("a:normAutofit", NS)
    if na is not None:
        return "shrink", int(na.get("fontScale", "100000")) / 100000, wrap
    if bp.find("a:spAutoFit", NS) is not None:
        return "resize-shape", 1.0, wrap
    return None, 1.0, wrap


def insets(shape):
    bp = body_pr(shape)

    def g(k, d):
        return int(bp.get(k)) / EMU if bp is not None and bp.get(k) else d
    return g("lIns", 0.1), g("tIns", 0.05), g("rIns", 0.1), g("bIns", 0.05)


def chart_info(shape):
    ch = shape.chart
    pa = ch._chartSpace.find(".//c:plotArea", NS)
    kinds, val_axes, titled = [], 0, 0
    if pa is not None:
        kinds = [el.tag.split("}")[1] for el in pa if el.tag.endswith("Chart")]
        val_axes = len(pa.findall("c:valAx", NS))
        axes = pa.findall("c:valAx", NS) + pa.findall("c:catAx", NS) + pa.findall("c:dateAx", NS)
        titled = sum(1 for ax in axes if ax.find("c:title", NS) is not None)
    series = []
    try:
        for plot in ch.plots:
            for s in plot.series:
                series.append({"name": s.name, "values": list(s.values)})
    except Exception:
        pass
    return {"plot_types": kinds, "value_axes": val_axes, "axes_with_title": titled,
            "has_title": ch.has_title, "has_legend": ch.has_legend, "series": series}


def main():
    prs = Presentation(sys.argv[1])
    W, H = prs.slide_width, prs.slide_height
    out = {"file": sys.argv[1], "slide_width_in": inch(W), "slide_height_in": inch(H),
           "layouts_available": [l.name for m in prs.slide_masters for l in m.slide_layouts],
           "slides": [], "problems": []}
    tol = 0.02 * EMU
    for n, slide in enumerate(prs.slides, start=1):
        s = {"slide": n, "layout": slide.slide_layout.name, "shapes": [], "notes": None}
        text_boxes = []
        for sh in slide.shapes:
            d = {"name": sh.name, "type": str(sh.shape_type), "placeholder": sh.is_placeholder,
                 "left": inch(sh.left), "top": inch(sh.top), "width": inch(sh.width), "height": inch(sh.height)}
            if sh.left is not None and sh.width is not None:
                if sh.left < -tol or sh.top < -tol or sh.left + sh.width > W + tol or sh.top + sh.height > H + tol:
                    out["problems"].append({"slide": n, "shape": sh.name, "problem": "extends beyond the slide",
                                            "box_in": [d["left"], d["top"], d["width"], d["height"]]})
            if sh.has_chart:
                d["chart"] = chart_info(sh)
            if getattr(sh, "has_table", False) and sh.has_table:
                d["table"] = [[c.text for c in r.cells] for r in sh.table.rows][:20]
            if sh.has_text_frame:
                tf = sh.text_frame
                text = tf.text
                d["text"] = text[:400]
                base, src = inherited_size(sh, slide)
                mode, scale, wrap = autofit(sh)
                sizes, need_h = [], 0.0
                l, t, r, b = insets(sh)
                inner_w = max(0.1, (sh.width or 0) / EMU - l - r)
                inner_h = max(0.05, (sh.height or 0) / EMU - t - b)
                for p in tf.paragraphs:
                    ps = None
                    for run in p.runs:
                        if run.font.size:
                            ps = run.font.size.pt
                            break
                    if ps is None and p.font.size:
                        ps = p.font.size.pt
                    ps = (ps or base) * scale
                    sizes.append(ps)
                    chars = len(p.text)
                    if wrap == "none":
                        lines = 1
                        if chars * 0.5 * ps / 72 > inner_w * 1.05:
                            out["problems"].append({"slide": n, "shape": sh.name, "problem": "unwrapped text wider than its box"})
                    else:
                        lines = max(1, math.ceil(chars * 0.5 * ps / 72 / inner_w)) if chars else 1
                    need_h += lines * ps * 1.2 / 72
                d.update({"font_sizes_pt": sorted(set(round(x, 1) for x in sizes)), "font_size_source": src,
                          "autofit": mode, "est_text_height_in": round(need_h, 2), "inner_height_in": round(inner_h, 2)})
                if text.strip():
                    text_boxes.append(sh)
                    if need_h > inner_h * 1.15 and mode != "resize-shape":
                        note = ", shrink-on-overflow set, PowerPoint may shrink it" if mode == "shrink" else ""
                        out["problems"].append({"slide": n, "shape": sh.name,
                                                "problem": f"text likely overflows its box (needs ~{need_h:.2f}in, box {inner_h:.2f}in{note})"})
                    small = [x for x in sizes if x < 10]
                    if small:
                        out["problems"].append({"slide": n, "shape": sh.name, "problem": f"text below 10pt ({min(small):.1f}pt)"})
                    if PLACEHOLDER_TEXT.search(text):
                        out["problems"].append({"slide": n, "shape": sh.name, "problem": "leftover placeholder text", "text": text[:80]})
                elif sh.is_placeholder:
                    out["problems"].append({"slide": n, "shape": sh.name, "problem": "empty placeholder (PowerPoint shows 'Click to add...')"})
            s["shapes"].append(d)
        for i in range(len(text_boxes)):
            for j in range(i + 1, len(text_boxes)):
                a, b2 = text_boxes[i], text_boxes[j]
                if None in (a.left, a.top, a.width, a.height, b2.left, b2.top, b2.width, b2.height):
                    continue
                ix = max(0, min(a.left + a.width, b2.left + b2.width) - max(a.left, b2.left))
                iy = max(0, min(a.top + a.height, b2.top + b2.height) - max(a.top, b2.top))
                smaller = min(a.width * a.height, b2.width * b2.height) or 1
                if ix * iy / smaller > 0.10:
                    out["problems"].append({"slide": n, "problem": "overlapping text boxes",
                                            "shapes": [a.name, b2.name], "overlap_share": round(ix * iy / smaller, 2)})
        if slide.has_notes_slide:
            s["notes"] = slide.notes_slide.notes_text_frame.text[:300]
        out["slides"].append(s)
    print(json.dumps(out, indent=1, default=str))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"file": sys.argv[1], "error": f"{type(e).__name__}: {e}", "slides": [], "problems": []}))
