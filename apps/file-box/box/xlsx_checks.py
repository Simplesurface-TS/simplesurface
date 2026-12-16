"""The Excel checks: recalculate, scan for errors, numbers stored as text, macros, the tie (incl. the totals the inputs
state), trace (typed-in figures that are in no input), typed numbers inside formulas, records and dates. Each problem
is a plain sentence the model can act on."""
import re, zipfile, tempfile, shutil, pathlib
from openpyxl import load_workbook
import lo
import engine
from nums import Near, input_files, text_numbers, cell_number, input_text, unreadable_inputs
from stated_totals import stated_totals
from inspect_xlsx import NUMLIKE, YEARLIKE

ERRORS = {"#REF!", "#DIV/0!", "#VALUE!", "#NAME?", "#N/A", "#NUM!", "#NULL!"}
INPUT_SHEET = re.compile(r"input|assumption", re.I)
CALCULATED = re.compile(r"\b(calculated|derived|assumption)\b", re.I)
BLUE = {"0000FF", "0000ff"}


def is_formula(c):
    return c.data_type == "f" or (isinstance(c.value, str) and c.value.startswith("="))


def font_rgb(c):
    try:
        col = c.font.color
        if col is not None and col.type == "rgb" and isinstance(col.rgb, str):
            return col.rgb[-6:].upper()
    except Exception:
        pass
    return None


def recalc(path, tmp):
    conv = lo.convert(path, "xlsx:Calc MS Excel 2007 XML", tmp)
    return conv


def workbook_values(wb_v):
    vals = []
    for ws in wb_v.worksheets:
        for row in ws.iter_rows(values_only=True):
            for v in row:
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    vals.append(float(v))
    return vals


def text_rows(wb_v):
    """Rows that hold two or more filled text cells, on every sheet but the box's own (Ties, Sources, Notes, Facts):
    what a table of words is made of. A column of labels with empty cells beside them (a skeleton) has none."""
    n = 0
    for ws in wb_v.worksheets:
        if SKIP_MAP.match(ws.title.strip()):
            continue
        for row in ws.iter_rows(values_only=True):
            if sum(1 for v in row if isinstance(v, str) and v.strip()) >= 2:
                n += 1
    return n


def ties(wb_f, wb_v, in_dir, out_dir):
    """The Ties sheet: What | Ours | Source | Difference, against the totals the MODEL declared in stated_totals.json
    (declared.py verifies each one against the inputs). Code never decides what is a total.
      broken    |Ours - Source| > 1 after recalculation; Ours just pointing at the stated figure; or a can't-tie on a
                figure that is the plain sum of the numbers above it in its input column (mechanical, no labels).
      untied    an accepted declared total whose value is on no Ties row (tie it, or can't-tie it with a reason).
      backstop  WARNING only: the old label finder sees a total the declarations do not name (asked about once)."""
    import declared
    out = {"sheet": False, "rows": 0, "broken": [], "cant_tie": [], "untied": [], "stated": 0,
           "declared": None, "rejected": [], "backstop": [], "empty_but": []}
    entries, why = declared.load(out_dir)
    accepted = []
    if entries is None:
        out["declared"] = why
    else:
        accepted, out["rejected"] = declared.verify(entries, in_dir)
        out["declared"] = len(accepted)
        # An empty declaration is a pass only when no tabular input holds a total (found mechanically, no labels).
        if entries == []:
            out["empty_but"] = declared.stated_sums(in_dir)
    out["stated"] = len(accepted)
    name = next((n for n in wb_v.sheetnames if n.strip().lower() == "ties"), None)
    seen = []
    if name:
        out["sheet"] = True
        f, v = wb_f[name], wb_v[name]
        for r in range(2, v.max_row + 1):
            what, ours, src = v.cell(r, 1).value, v.cell(r, 2).value, v.cell(r, 3).value
            if isinstance(src, (int, float)):
                seen.append(src)
            if isinstance(ours, (int, float)):
                seen.append(ours)
            if isinstance(ours, str) and re.match(r"\s*can'?t tie|\s*cannot tie", ours, re.I) and isinstance(src, (int, float)):
                hit = declared.plain_sum(in_dir, float(src))
                if hit:
                    out["broken"].append({"row": r, "what": str(what)[:80], "source": src, "summable": hit})
                    continue
                out["cant_tie"].append({"row": r, "what": str(what)[:80], "source": src, "reason": ours[:120]})
                continue
            if not isinstance(ours, (int, float)) or not isinstance(src, (int, float)):
                continue
            out["rows"] += 1
            ours_f = str(f.cell(r, 2).value or "")
            if abs(ours - src) > 1:
                out["broken"].append({"row": r, "what": str(what)[:80], "ours": ours, "source": src})
            elif "facts" in ours_f.lower() and not any(ch in ours_f for ch in "+-*/(:"):
                out["broken"].append({"row": r, "what": str(what)[:80], "ours": ours, "source": src, "self_tie": ours_f[:60]})
    out["untied"] = [a for a in accepted if not any(abs(a["value"] - s_) <= 1 for s_ in seen)]
    # The backstop: an English-label finder, kept only to ask the model once about a total it may have missed.
    used = Near(workbook_values(wb_v))
    named = [a["value"] for a in accepted]
    for t in stated_totals(in_dir):
        if any(abs(x - n) <= 1 for x in t["figures"] for n in named + seen):
            continue
        own = any(used.has(x, scaled=False) for x in t["figures"])
        near_used = sum(1 for x in t["near"][:400] if used.has(x, scaled=False))
        if own or near_used >= 2:
            out["backstop"].append({"label": t["label"], "figures": t["figures"][:6], "file": t["file"]})
    return out


def input_numbers(in_dir):
    nums = []
    for p in input_files(in_dir):
        ext = p.suffix.lower()
        if ext in (".txt", ".md", ".csv", ".tsv", ".json", ".html", ".pdf"):
            nums += text_numbers(input_text(p) or "")
        elif ext in (".xlsx", ".xlsm"):
            try:
                wb = load_workbook(p, data_only=True, read_only=True)
                for ws in wb.worksheets:
                    for row in ws.iter_rows(values_only=True):
                        for v in row:
                            n = cell_number(v)
                            if n is not None:
                                nums.append(n)
                            elif isinstance(v, str):
                                nums += text_numbers(v)
                wb.close()
            except Exception:
                pass
    return nums


def ignorable(v, fmt="General"):
    """Small counts, and a bare year cell (a whole number 1990-2100 shown with no thousands format): not traced.
    A figure formatted as an amount (#,##0) is always traced, whatever its value."""
    a = abs(v)
    if not float(a).is_integer():
        return False
    return a <= 12 or (1990 <= a <= 2100 and "," not in str(fmt or ""))


def label_of(ws, c):
    """What a cell is, as the analyst reads it: the row's label (the first text to its left) and the column's header
    (the first text above it in the top rows), e.g. "Revenue FY25"."""
    row_label = next((x.value.strip() for x in ws[c.row][: c.column - 1]
                      if isinstance(x.value, str) and x.value.strip() and not x.value.startswith("=")), "")
    header = ""
    for r in range(1, min(c.row, 8)):
        v = ws.cell(r, c.column).value
        if isinstance(v, str) and v.strip() and not v.startswith("="):
            header = v.strip()
            break
    if isinstance(header, str) and header.lower() in ("value", "values", "amount", "figure"):
        header = ""
    return " ".join(x for x in (row_label[:60], header[:40]) if x)[:100]


SKIP_MAP = re.compile(r"^(ties|sources?|notes?|facts)$", re.I)


def formula_map(wb_f, limit=150):
    """The computing rows, for the model's logic review: sheet, cell, row label and formula, up to three formula cells
    per row (enough to see a pattern such as growth compounding across periods)."""
    out = []
    for ws in wb_f.worksheets:
        if SKIP_MAP.match(ws.title.strip()):
            continue
        for row in ws.iter_rows():
            label = next((c.value.strip() for c in row if isinstance(c.value, str) and c.value.strip()
                          and not c.value.startswith("=")), "")
            fs = [c for c in row if is_formula(c)][:3]
            for c in fs:
                out.append({"sheet": ws.title, "cell": c.coordinate, "label": label[:60], "formula": str(c.value)[:200]})
                if len(out) >= limit:
                    return out
    return out


PLAIN_SHEET = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")


def report_errors(wb_f, wb_v, add):
    """Every #NAME?/#REF!/#VALUE!/... after recalculation is an error fed back WITH its formula, and the commonest
    cause is named: a sheet whose name has a space or a symbol (P&L, Income Statement) referenced without quotes
    (=P&L!B4 instead of ='P&L'!B4). Per-cell lines are capped; the cause line comes first."""
    needs_quotes = [ws.title for ws in wb_f.worksheets if not PLAIN_SHEET.match(ws.title)]
    bad = []
    for ws in wb_v.worksheets:
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                if isinstance(v, str) and v.strip() in ERRORS:
                    f = wb_f[ws.title][c.coordinate].value
                    bad.append((ws.title, c.coordinate, v.strip(), str(f) if isinstance(f, str) else ""))
    unquoted = {}
    for sheet, cell, err, f in bad:
        for name in needs_quotes:
            if re.search(r"(?<!')" + re.escape(name) + r"!", f):
                unquoted.setdefault(name, []).append((sheet, cell, f))
    for name, cells in unquoted.items():
        sheet, cell, f = cells[0]
        add("errors", f"{len(cells)} formula(s) refer to the sheet {name} without quotes, so they show an error "
                      f"(e.g. {sheet}!{cell} {f[:80]}). A sheet name with a space or a symbol must be quoted in every "
                      f"reference: ='{name}'!B4 (rule 8a).")
    explained = {(s_, c_) for cells in unquoted.values() for s_, c_, _ in cells}
    rest = [b for b in bad if (b[0], b[1]) not in explained]
    for sheet, cell, err, f in rest[:25]:
        add("errors", f"{sheet}!{cell} shows {err} after recalculation" + (f" (formula {f[:100]})" if f else ""))
    if len(rest) > 25:
        add("errors", f"{len(rest) - 25} more cells show an error after recalculation.")


SOURCES_SHEET = re.compile(r"^sources?$", re.I)
ASSUMPTION = re.compile(r"\bassumption\b", re.I)
# A cell reference: an optional sheet ('Quoted name'! or Name!, as Excel writes them), then the cell (C12, $C$12).
CELL_REF = re.compile(r"(?:(?:'([^']{1,60})'|([A-Za-z0-9_&.-]{1,60}))!)?(?<![A-Za-z0-9])\$?([A-Z]{1,3})\$?(\d{1,7})\b")


def labelled_assumptions(wb_f):
    """The cells the Sources sheet labels "Assumption" (CEO, 22 Oct: an input with no source is labelled, never
    removed): every cell reference ("P&L!C12", "'P&L'!C12" or "C12") on a Sources row that says Assumption. A bare
    reference matches that cell only on the sheet that wrote the label, not the same coordinate on every sheet."""
    out = set()
    for ws in wb_f.worksheets:
        if not SOURCES_SHEET.match(ws.title.strip()):
            continue
        for row in ws.iter_rows(values_only=True):
            texts = [str(v) for v in row if isinstance(v, str)]
            if not any(ASSUMPTION.search(t) for t in texts):
                continue
            for t in texts:
                for m in CELL_REF.finditer(t):
                    sheet = (m.group(1) or m.group(2) or "").strip() or ws.title
                    out.add((sheet, f"{m.group(3)}{m.group(4)}"))
    return out


def trace(wb_f, in_dir):
    """Typed-in numbers that are in no input (allowing power-of-ten rescales and % <-> fraction). Only typed-in input
    cells are checked: not formulas, years and small counts, blue cells on an Inputs/Assumptions sheet (the analyst's
    assumptions), numbers on a row whose Notes say "calculated" (or "derived" / "assumption"), and cells the Sources
    sheet labels "Assumption"."""
    src = Near(input_numbers(in_dir))
    labelled_cells = labelled_assumptions(wb_f)
    checked, untraced, traced, assumptions = 0, [], 0, 0
    for ws in wb_f.worksheets:
        for row in ws.iter_rows():
            labelled = any(isinstance(c.value, str) and not is_formula(c) and CALCULATED.search(c.value) for c in row)
            for c in row:
                v = c.value
                if is_formula(c) or isinstance(v, bool) or not isinstance(v, (int, float)):
                    continue
                if ignorable(v, c.number_format):
                    continue
                checked += 1
                if (INPUT_SHEET.search(ws.title) and font_rgb(c) in BLUE) or \
                        (ws.title, c.coordinate) in labelled_cells:
                    assumptions += 1
                    continue
                if labelled:
                    continue
                if src.has(v) or src.has(v * 100, scaled=False):
                    traced += 1
                    continue
                untraced.append({"where": f"{ws.title}!{c.coordinate}", "sheet": ws.title, "cell": c.coordinate,
                                 "label": label_of(ws, c), "value": v})
    return {"checked": checked, "untraced": untraced[:200], "count": len(untraced), "traced": traced,
            "assumptions": assumptions, "input_numbers": len(src.v)}


def engine_values(path):
    """The engine's values, or why there are none; any failure of the engine step is caught here (never a problem)."""
    try:
        return engine.values(path)
    except Exception as e:
        return {"ok": False, "why": f"the engine step failed: {type(e).__name__}: {str(e)[:300]}"}


def check(path, in_dir, problems, add):  # add(check, message, warning=False)
    """Runs every Excel check on `path`; `add(check, message)` records a problem. Returns the details."""
    import records, dates, reach, formulas
    details = {}
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="check-"))
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
        if any(n.endswith("vbaProject.bin") for n in names):
            add("macros", "The workbook contains macros. Remove them.")
        wb_f = load_workbook(path, data_only=False)
        formula_cells = set()
        for ws in wb_f.worksheets:
            for row in ws.iter_rows():
                for c in row:
                    if is_formula(c):
                        formula_cells.add((ws.title, c.coordinate))
                    # Only a cell whose whole content is a number ("3,454", "$938", "12%"); a title such as
                    # "5-Year Forecast by Scenario" is text.
                    elif isinstance(c.value, str) and cell_number(c.value) is not None and not YEARLIKE.match(c.value):
                        add("text_numbers", f'{ws.title}!{c.coordinate} holds a number stored as text: "{c.value[:60]}"')
        details["formulas"] = len(formula_cells)
        details["typed_in_formulas"] = formulas.check(wb_f, add)
        details["formula_map"] = formula_map(wb_f)
        # Before LibreOffice opens it: nothing may reach outside the workbook (reach.py).
        details["reach"] = reach.check(path, wb_f, in_dir, add)
        details["sheets"] = [{"name": ws.title, "dims": ws.dimensions} for ws in wb_f.worksheets]
        details["charts"] = sum(1 for n in names if re.match(r"xl/charts/chart\d+\.xml$", n))
        # The sheets engine's values (engine.py): what the API stamps into the file it hands over. Never a problem.
        details["engine"] = engine_values(path)
        try:
            rc = recalc(path, tmp)
            wb_v = load_workbook(rc, data_only=True)
        except Exception as e:
            add("open", f"The file did not open or recalculate: {type(e).__name__}: {str(e)[:300]}")
            return details
        if details["engine"].get("ok"):
            try:
                details["engine"]["mismatches"] = engine.compare(details["engine"]["values"], wb_v)
            except Exception as e:
                details["engine"]["mismatches"] = {"cells": [], "more": True, "why": f"{type(e).__name__}: {str(e)[:200]}"}
        report_errors(wb_f, wb_v, add)
        t = ties(wb_f, wb_v, in_dir, pathlib.Path(path).parent)
        details["ties"] = t
        if t["declared"] == "missing" and input_files(in_dir):
            add("stated_totals", "There is no stated_totals.json in /work/out. Write it (rule 10a): every total the inputs "
                                 "state, as a list of {what, value, unit, period, quote, input, page}, with quote copied "
                                 "exactly from the input. Write [] when the inputs state no totals.")
        elif isinstance(t["declared"], str) and t["declared"] != "missing":
            add("stated_totals", t["declared"])
        for r_ in t["rejected"][:20]:
            add("stated_totals", f"stated_totals.json {r_['why']}")
        if t["empty_but"]:
            held = "; ".join(f'{h["file"]} row {h["row"]} ({h["value"]:,.2f})' for h in t["empty_but"][:5])
            add("stated_totals", f"stated_totals.json is empty, but the input states totals: {held}, each the sum of "
                                 f"the rows above it. List every total the inputs state (rule 10 a0) and tie each one.")
        # The Ties sheet is written by code (the API, before these checks) from each entry's "cell" in
        # stated_totals.json, so what is missing is said in terms of the declaration (rule 10c).
        if not t["sheet"] and t["untied"]:
            add("ties", "There is no Ties sheet: give every total in stated_totals.json the \"cell\" where you computed "
                        "it, and the Ties sheet is written from them (rule 10c)")
        for u in t["untied"][:20]:
            add("ties", f'"{u["what"]}" ({u["value"]:,.2f}, {u["input"]}) is in stated_totals.json but on no Ties row. '
                        f'Give it a "cell" in stated_totals.json: the cell where you computed that total from its parts '
                        f'(the Ties row is written from it); only if its parts cannot be found, give "cant_tie": '
                        f'"<reason>" instead (rule 10c)')
        for b_ in t["backstop"][:10]:
            add("stated_totals", f'The input may state a total that stated_totals.json does not list: "{b_["label"]}" '
                                 f'{" / ".join(f"{x:,.2f}".rstrip("0").rstrip(".") for x in b_["figures"])} ({b_["file"]}). If it is a total, add it '
                                 f'to stated_totals.json and tie it; if not, leave it.', warning=True)
        for b in t["broken"][:20]:
            if b.get("summable"):
                h = b["summable"]
                add("ties", f'Ties row {b["row"]} ({b["what"]}) says it can\'t tie, but it can: {b["source"]:,.2f} is '
                            f'the sum of rows {h["first"]} to {h["last"]} of {h["file"]}. Compute it from those rows and '
                            f'give that cell as its "cell" in stated_totals.json.')
                continue
            add("ties", f'Ties row {b["row"]} ({b["what"]}): Ours is just the stated figure ({b["self_tie"]}); its "cell" in stated_totals.json must be the total you computed from the parts'
                if b.get("self_tie") else
                f'Tie broken, Ties row {b["row"]} ({b["what"]}): ours {b["ours"]}, the source says {b["source"]}. Your parts or rows are wrong; fix the build, not the figures')
        tr = trace(wb_f, in_dir)
        details["trace"] = tr
        if tr["count"]:
            shown = ", ".join(f'{u["where"]} {u["value"]:g}' for u in tr["untraced"][:15])
            add("trace", f'{tr["count"]} typed-in figure(s) are in no input: {shown}. Take each from an input (on Facts, with where it is), '
                         f'or make it a formula. A figure you computed yourself is a formula, or says "calculated" in its Notes column. '
                         f'Keep any other figure and label it on the Sources sheet: its cell (Sheet!C12) and the word Assumption. '
                         f'Never remove it.')
        # The workbook must hold data from the inputs: a file with no figures (a scanned PDF read as nothing) is not made.
        figures = sum(1 for x in workbook_values(wb_v) if x)
        unreadable = unreadable_inputs(in_dir)
        details["data"] = {"figures": figures, "traced": tr["traced"], "assumptions": tr["assumptions"],
                           "unreadable": unreadable}
        # No data = an empty workbook, or figures to trace of which none traces to a readable input and none is an
        # assumption of the analyst's. An unreadable sole input (a scan) is no data whatever else the sheet holds ("No
        # data available" with a page number is not data). A table of text (a checklist, schools x items to confirm,
        # with at most row numbers and years) has no figure to trace: it is a workbook the analyst can ask for (3 Nov,
        # live: four refusals of one). Its figures, when it has any, keep every check above.
        all_unreadable = bool(unreadable) and len(unreadable) == len(input_files(in_dir))
        # A header row and one more: a table, not a title.
        empty = not tr["checked"] and text_rows(wb_v) < 2
        made_up = tr["checked"] and not tr["traced"] and not tr["assumptions"] and input_files(in_dir)
        if all_unreadable or empty or made_up:
            why = " ".join(u["why"] for u in unreadable)
            add("no_data", (why + " " if why else "") + "The workbook holds no figures from the inputs. Do not make up "
                "figures: if nothing can be read, write nothing and say so in your summary.")
        elif unreadable:
            # Some inputs gave nothing and others did: the workbook is thinner than the request, and the analyst is told.
            add("unreadable", " ".join(u["why"] for u in unreadable) + " Nothing was read from it, so no figure in the "
                "workbook comes from it. Say so in your summary.", warning=True)
        accepted = []
        if isinstance(t.get("declared"), int):
            import declared as _declared
            entries, _ = _declared.load(pathlib.Path(path).parent)
            accepted, _r = _declared.verify(entries or [], in_dir)
        details["records"] = records.check(wb_f, in_dir, add, accepted)
        details["dates"] = dates.check(wb_f, in_dir, add)
        return details
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
