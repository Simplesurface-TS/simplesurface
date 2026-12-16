"""inspect_xlsx.py <xlsx> [--max-cells N]: JSON of every sheet (cells with type, value, number format,
font colour), native chart count, and "text that looks like a number" cells, which are failures."""
import sys, json, re, zipfile, datetime
from openpyxl import load_workbook

# A string that is a number in disguise: currency signs, thousands commas, a %, a trailing remark.
NUMLIKE = re.compile(r"""^\s*[-+]?\s*(?:[₹$€£¥]|Rs\.?|INR|USD)?\s*\(?[-+]?\d[\d,]*(?:\.\d+)?\)?\s*
                         (?:%|[kKmMbB]n?|cr|crore|lakh|lakhs|mn|bn)?\s*(?:\(.*\)|\*+|[-–—].*)?\s*$""", re.X)
YEARLIKE = re.compile(r"^\s*(?:FY|CY|Q[1-4]\s*)?'?\d{2,4}(?:\s*[-/–]\s*\d{2,4})?\s*[A-Za-z]?\s*$")

def colour(c):
    try:
        col = c.font.color
        if col is None: return None
        if col.type == "rgb" and isinstance(col.rgb, str): return col.rgb[-6:]
        if col.type == "theme": return f"theme{col.theme}"
    except Exception:
        pass
    return None

def ctype(c):
    v = c.value
    if c.data_type == "f" or (isinstance(v, str) and v.startswith("=")): return "formula"
    if isinstance(v, bool): return "bool"
    if isinstance(v, (int, float)): return "number"
    if isinstance(v, (datetime.datetime, datetime.date)): return "date"
    if isinstance(v, str): return "string"
    return type(v).__name__

def main():
    path = sys.argv[1]
    max_cells = int(sys.argv[sys.argv.index("--max-cells") + 1]) if "--max-cells" in sys.argv else 300
    out = {"file": path, "sheets": [], "text_numbers": [], "charts": 0, "error": None}
    try:
        with zipfile.ZipFile(path) as z:
            out["charts"] = sum(1 for n in z.namelist() if re.match(r"xl/charts/chart\d+\.xml$", n))
            out["has_macros"] = any(n.endswith("vbaProject.bin") for n in z.namelist())
        wb = load_workbook(path, data_only=False)
        for ws in wb.worksheets:
            sheet = {"name": ws.title, "dims": ws.dimensions, "max_row": ws.max_row, "max_col": ws.max_column,
                     "freeze_panes": ws.freeze_panes, "merged": [str(m) for m in ws.merged_cells.ranges][:20],
                     "counts": {}, "cells": [], "truncated": False}
            for row in ws.iter_rows():
                for c in row:
                    if c.value is None: continue
                    t = ctype(c)
                    sheet["counts"][t] = sheet["counts"].get(t, 0) + 1
                    if t == "string" and NUMLIKE.match(c.value) and not YEARLIKE.match(c.value):
                        out["text_numbers"].append({"sheet": ws.title, "cell": c.coordinate, "value": c.value[:80]})
                    if len(sheet["cells"]) < max_cells:
                        v = c.value
                        if isinstance(v, (datetime.datetime, datetime.date)): v = v.isoformat()
                        elif isinstance(v, str): v = v[:120]
                        sheet["cells"].append({"cell": c.coordinate, "type": t, "value": v,
                                               "format": c.number_format, "font": colour(c)})
                    else:
                        sheet["truncated"] = True
            out["sheets"].append(sheet)
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {e}"
    print(json.dumps(out, indent=1, default=str))

if __name__ == "__main__":
    main()
