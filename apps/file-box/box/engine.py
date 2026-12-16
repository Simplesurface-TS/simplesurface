"""engine.py: the sheets engine's values for the workbook being checked (study 17 Nov, phase 0).

IronCalc computes every formula cell (engine_values.mjs, the same engine and version as packages/sheets-engine); the API
stamps those values into the file it hands over, so no reader ever sees a formula with no value. For a release cycle the
engine is also compared with LibreOffice's recalculation here, and every cell where they differ is reported (the API
logs them and leaves those cells unstamped). Nothing here is ever a problem sent to the model: a workbook the engine
can't open comes back as {"ok": false, "why": ...} and is delivered as before.

The engine reads a private copy with its two known load gaps closed (packages/sheets-engine/src/normalise.ts does the
same in TypeScript): notes linked by an absolute path (IronCalc #1693) are unlinked, and a missing styles part is added.
"""
import datetime, json, pathlib, re, subprocess, tempfile, time, zipfile, shutil

SCRIPT = str(pathlib.Path(__file__).with_name("engine_values.mjs"))
TIMEOUT = 60
MAX_MISMATCHES = 500

COMMENTS_REL = re.compile(rb'<Relationship\b[^>]*Type="[^"]*/relationships/comments"[^>]*/>')
MIN_STYLES = (b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
              b'<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font>'
              b'<sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/>'
              b'</fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/>'
              b'<top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" '
              b'fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" '
              b'borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/>'
              b'</cellStyles></styleSheet>')
STYLES_REL = b"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"
STYLES_TYPE = b"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"


def private_copy(path, dest):
    """The engine's copy of `path` at `dest`, and what was changed in it."""
    changes = []
    with zipfile.ZipFile(path) as z:
        parts = {n: z.read(n) for n in z.namelist()}
    notes = 0
    for n in list(parts):
        if re.match(r"xl/worksheets/_rels/[^/]+\.rels$", n):
            b, k = COMMENTS_REL.subn(b"", parts[n])
            if k:
                parts[n], notes = b, notes + k
    if notes:
        changes.append(f"notes links dropped ({notes})")
    rels = parts.get("xl/_rels/workbook.xml.rels")
    has_rel = bool(rels) and b'relationships/styles"' in rels
    if not has_rel or "xl/styles.xml" not in parts:
        parts.setdefault("xl/styles.xml", MIN_STYLES)
        if rels and not has_rel:
            ids = set(re.findall(rb'\sId="([^"]+)"', rels))
            k = len(ids) + 1
            while b"rId%d" % k in ids:
                k += 1
            parts["xl/_rels/workbook.xml.rels"] = re.sub(
                rb"</Relationships>\s*$",
                b'<Relationship Id="rId%d" Type="%s" Target="styles.xml"/></Relationships>' % (k, STYLES_REL), rels)
        ct = parts.get("[Content_Types].xml", b"")
        if b'PartName="/xl/styles.xml"' not in ct:
            parts["[Content_Types].xml"] = re.sub(
                rb"</Types>\s*$", b'<Override PartName="/xl/styles.xml" ContentType="%s"/></Types>' % STYLES_TYPE, ct)
        changes.append("styles part added")
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in parts.items():
            z.writestr(n, b)
    return changes


def values(path):
    """{"ok": True, "values": {sheet: {cell: value}}, "formulas", "ms", "normalised"} or {"ok": False, "why"}."""
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="engine-"))
    t0 = time.time()
    try:
        copy = tmp / "book.xlsx"
        changes = private_copy(path, copy)
        out = tmp / "values.json"
        p = subprocess.run(["node", SCRIPT, str(copy), str(out)], capture_output=True, text=True, timeout=TIMEOUT)
        if p.returncode != 0 or not out.exists():
            return {"ok": False, "why": f"the engine could not open the workbook: {p.stderr.strip()[-300:]}"}
        got = json.loads(out.read_text(encoding="utf-8"))
        return {"ok": True, "values": got.get("values", {}), "formulas": got.get("formulas", 0),
                "ms": round((time.time() - t0) * 1000), "normalised": changes}
    except subprocess.TimeoutExpired:
        return {"ok": False, "why": f"the engine took over {TIMEOUT} s"}
    except Exception as e:
        return {"ok": False, "why": f"the engine failed: {type(e).__name__}: {str(e)[:300]}"}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _lo_value(v):
    if isinstance(v, datetime.datetime):
        from openpyxl.utils.datetime import to_excel
        return to_excel(v)
    if isinstance(v, datetime.date):
        from openpyxl.utils.datetime import to_excel
        return to_excel(datetime.datetime(v.year, v.month, v.day))
    if isinstance(v, datetime.time):
        return (v.hour * 3600 + v.minute * 60 + v.second) / 86400
    return v


def same(engine_v, lo_v):
    """Whether the engine's value and LibreOffice's are the same result (numbers to 1 part in 10^7)."""
    lo_v = _lo_value(lo_v)
    if isinstance(engine_v, dict):
        return isinstance(lo_v, str) and lo_v.strip() == engine_v.get("error")
    if isinstance(engine_v, bool) or isinstance(lo_v, bool):
        return isinstance(engine_v, bool) and isinstance(lo_v, bool) and engine_v == lo_v
    if isinstance(engine_v, (int, float)):
        if not isinstance(lo_v, (int, float)):
            return lo_v in (None, "") and engine_v == 0
        return abs(engine_v - lo_v) <= 1e-7 * max(1.0, abs(engine_v), abs(lo_v))
    if isinstance(engine_v, str):
        return (lo_v if lo_v is not None else "") == engine_v
    return False


def compare(engine_values, wb_v):
    """Every formula cell where the engine and LibreOffice's recalculation differ: {"cells": [{cell, engine, lo}],
    "more": True when there were more than MAX_MISMATCHES (the API then stamps nothing: two engines that disagree that
    widely mean neither is trusted)}."""
    out = []
    for sheet, cells in engine_values.items():
        if sheet not in wb_v.sheetnames:
            continue
        ws = wb_v[sheet]
        for ref, ev in cells.items():
            lv = ws[ref].value
            if not same(ev, lv):
                out.append({"cell": f"{sheet}!{ref}", "engine": ev, "lo": _lo_value(lv)})
                if len(out) >= MAX_MISMATCHES:
                    return {"cells": out, "more": True}
    return {"cells": out, "more": False}
