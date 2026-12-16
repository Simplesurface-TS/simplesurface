"""Records: every data row of a tabular input (.csv, .tsv, .xlsx) appears exactly once in the output's data table, and a
total or subtotal row is never a data row.

A data row is a row with at least two filled cells, at least one of them a number (a real number, or text that is only a
number: "237,008.05", "$ 15,253.33"). Headers, titles, notes and blank rows are not data rows. A total row is one the
MODEL declared in stated_totals.json (its value is in the row), never one code guesses from a label: a labelled row the
model did not declare only raises a warning.
A row's key is its numbers (dates left out) and its id-like strings (text with a digit, such as "SO-1001"). An input row
is found in an output row when all its key numbers and ids are in that row (the output may add columns, may store "12%"
as 0.12, may tidy text). The output table is the sheet that holds the most input rows."""
import re
from nums import cell_number, tables, input_files, WHOLE_DATE, TOTAL_LABEL, as_date

MAX_ROWS = 250_000


def norm(s):
    return re.sub(r"\s+", " ", str(s)).strip().lower()


def row_key(row):
    numbers, ids, filled = [], [], 0
    for v in row:
        if v is None or (isinstance(v, str) and not v.strip()):
            continue
        filled += 1
        if as_date(v) is not None:
            continue
        n = cell_number(v)
        if n is not None:
            numbers.append(n)
        elif isinstance(v, str) and not WHOLE_DATE.match(v) and re.search(r"\d", v) and len(v) <= 40:
            ids.append(norm(v))
    return filled, numbers, ids


def is_declared(numbers, totals):
    """The row holds a total the model declared (stated_totals.json): a total row, not a data row."""
    return any(abs(n - t) <= 0.005 for n in numbers for t in totals)


def labelled(row):
    """Warning only: a row whose text reads like a total in English. Never decides anything by itself."""
    return any(isinstance(v, str) and TOTAL_LABEL.search(v) for v in row)


def running_totals(rows):
    """Mechanical, no labels: the rows holding a figure equal to the sum of the same column's figures in the rows above
    it, back to the previous such row (at least two of them). Small whole numbers (under 100: counts, units) are not
    taken as a total by themselves. Returns {row index: column index}. Linear: one running sum per column."""
    found = {}
    sums, counts = {}, {}
    for i, row in enumerate(rows):
        vals = {j: cell_number(v) for j, v in enumerate(row)}
        hit = None
        for j, v in vals.items():
            if v is None or (abs(v) < 100 and float(v).is_integer()):
                continue
            if counts.get(j, 0) >= 2 and abs(sums.get(j, 0.0) - v) <= max(0.01, 1e-9 * abs(v)):
                hit = j
                break
        if hit is not None:
            found[i] = hit
            sums, counts = {}, {}
            continue
        for j, v in vals.items():
            if v is not None:
                sums[j] = sums.get(j, 0.0) + v
                counts[j] = counts.get(j, 0) + 1
    return found


def data_rows(rows, totals=()):
    """The input's data rows. A total row is not one: a total the model declared, or (mechanically) a row holding the
    sum of the rows above it."""
    out = []
    summed = running_totals(rows)
    for i, row in enumerate(rows):
        filled, numbers, ids = row_key(row)
        if filled < 2 or not numbers:
            continue
        out.append({"line": i + 1, "numbers": numbers, "ids": ids,
                    "total": is_declared(numbers, totals) or i in summed})
    return out


def close(a, b):
    return abs(a - b) <= max(0.005, 1e-6 * abs(a))


def found_in(inp, out_numbers, out_ids):
    for n in inp["numbers"]:
        if not any(close(n, m) or close(n, m * 100) or close(n / 100, m) for m in out_numbers):
            return False
    return all(i in out_ids for i in inp["ids"])


def output_rows(wb_f, totals=()):
    """Per sheet: each row's literal numbers and id strings (formula cells are derived, not data)."""
    sheets = {}
    for ws in wb_f.worksheets:
        rows = []
        for r in ws.iter_rows():
            vals = [None if (c.data_type == "f" or (isinstance(c.value, str) and c.value.startswith("="))) else c.value for c in r]
            filled, numbers, ids = row_key(vals)
            if numbers:
                rows.append({"row": r[0].row, "numbers": numbers, "ids": set(ids),
                             "total": is_declared(numbers, totals)})
        sheets[ws.title] = rows
    return sheets


def match(inputs, rows):
    """Each input row to one output row (first unused that holds it). Returns (missing, used output row numbers)."""
    by_number = {}
    for k, r in enumerate(rows):
        for n in r["numbers"]:
            by_number.setdefault(round(abs(n), 2), []).append(k)
    used, missing, hit = set(), [], []
    for inp in inputs:
        cand = None
        anchors = sorted(inp["numbers"], key=lambda n: -abs(n))
        pool = by_number.get(round(abs(anchors[0]), 2), []) if anchors else range(len(rows))
        if not pool and anchors:
            pool = by_number.get(round(abs(anchors[0]) / 100, 2), []) + by_number.get(round(abs(anchors[0]) * 100, 2), [])
        for k in pool:
            if k in used:
                continue
            r = rows[k]
            if not r["total"] and found_in(inp, r["numbers"], r["ids"]):
                cand = k
                break
        if cand is None:
            missing.append(inp)
        else:
            used.add(cand)
            hit.append(rows[cand]["row"])
    return missing, used, hit


NOTE_TEXT = re.compile(r"^\s*(notes?\b|n\.b\.|\*|\d+\.\s+\S)", re.I)


SUM_ABOVE = re.compile(r"^=\s*SUM\(\s*\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?([A-Z]{1,3})\$?(\d+)\s*\)\s*$", re.I)


def rows_inside_table(ws, hit_rows, totals=()):
    """Rows between the table's first and last data row that are not data.
    Errors (mechanical, no labels): a row holding a declared total; a row holding the sum of the rows above it (as a
    figure, or a SUM over its own column above it); a text row with no record key (no number, no id) between rows that
    have one, i.e. a note left inside the table.
    Warning: a row whose text reads like a total in English (it may be data)."""
    if not hit_rows:
        return []
    lo, hi = min(hit_rows), max(hit_rows)
    # One pass over the table's rows (ws[r] per row rescans the sheet's size each time: quadratic on 100k rows).
    table = [list(row) for row in ws.iter_rows(min_row=lo, max_row=hi, max_col=ws.max_column)]
    raw = []
    for cells in table:
        raw.append([None if (c.data_type == "f" or (isinstance(c.value, str) and c.value.startswith("="))) else c.value
                    for c in cells])
    summed = running_totals(raw)
    keys = []
    for vals in raw:
        filled, numbers, ids = row_key(vals)
        keys.append((filled, bool(numbers or ids)))
    out = []
    used = set(hit_rows)
    for k, r in enumerate(range(lo, hi + 1)):
        cells = table[k]
        vals = [c.value for c in cells if c.value not in (None, "")]
        if not vals:
            continue
        texts = [v for v in vals if isinstance(v, str) and not v.startswith("=")]
        nums = [x for x in (cell_number(v) for v in vals) if x is not None]
        label = (texts or [f"{nums[0]:,.2f}" if nums else str(vals[0])])[0]
        sum_formula = next((c for c in cells if isinstance(c.value, str) and (m := SUM_ABOVE.match(c.value))
                            and m.group(1).upper() == m.group(3).upper() == c.column_letter
                            and int(m.group(4)) < c.row), None)
        if is_declared(nums, totals):
            out.append((r, "declared", label))
        elif k in summed or sum_formula is not None:
            out.append((r, "summed", label))
        elif r not in used and not keys[k][1]:
            before = next((keys[x][1] for x in range(k - 1, -1, -1) if keys[x][0]), False)
            after = next((keys[x][1] for x in range(k + 1, len(keys)) if keys[x][0]), False)
            if before and after:
                out.append((r, "keyless", label))
        elif r not in used and any(TOTAL_LABEL.search(t) for t in texts):
            out.append((r, "total", next(t for t in texts if TOTAL_LABEL.search(t))))
    return out


def check(wb_f, in_dir, add, declared=()):
    """`declared`: the accepted entries of stated_totals.json (declared.verify), so totals are the model's, not ours."""
    report = []
    every_total = [d["value"] for d in declared]
    sheets = output_rows(wb_f, every_total)
    for p in input_files(in_dir):
        if p.suffix.lower() not in (".csv", ".tsv", ".xlsx", ".xlsm"):
            continue
        try:
            tabs = tables(p)
        except Exception:
            continue
        for name, rows in tabs:
            mine = [d["value"] for d in declared if d.get("input") == p.name]
            drows = data_rows(rows, mine)
            if len(drows) < 3 or len(drows) > MAX_ROWS:
                continue
            data = [d for d in drows if not d["total"]]
            totals = [d for d in drows if d["total"]]
            best = None
            for sheet, orows in sheets.items():
                missing, used, hit = match(data, orows)
                if best is None or len(missing) < len(best["missing"]):
                    best = {"sheet": sheet, "missing": missing, "used": used, "rows": orows, "hit": hit}
            if best is None or len(best["missing"]) == len(data):
                add("records", f"None of the {len(data)} data rows of {name} are in the workbook. Keep every data row "
                               f"on one data sheet, once (rule 27).")
                report.append({"input": name, "data_rows": len(data), "found": 0})
                continue
            rows_out = best["rows"]
            # Output rows on that sheet that hold an input total row's figures, unlabelled: a total written as data.
            as_data = []
            for t in totals:
                for k, r in enumerate(rows_out):
                    if k not in best["used"] and not r["total"] and found_in(t, r["numbers"], r["ids"]):
                        as_data.append(r["row"])
                        break
            # The same input row written twice.
            dupes = []
            by_anchor = {}
            for d in data:
                by_anchor.setdefault(round(max(abs(n) for n in d["numbers"]), 2), []).append(d)
            for k, r in enumerate(rows_out):
                if k in best["used"] or r["total"] or r["row"] in as_data:
                    continue
                cands = [d for n in r["numbers"] for d in by_anchor.get(round(abs(n), 2), [])]
                if any(found_in(d, r["numbers"], r["ids"]) for d in cands):
                    dupes.append(r["row"])
            sheet = best["sheet"]
            if best["missing"]:
                shown = "; ".join(f'line {m["line"]} ({", ".join(m["ids"][:2] or [f"{x:,.2f}" for x in m["numbers"][:3]])})'
                                  for m in best["missing"][:12])
                add("records", f'{len(best["missing"])} of the {len(data)} data rows of {name} are not on {sheet}: {shown}. '
                               f'Every input row must appear once; check that no total row was written over a data row.')
            for r in as_data[:10]:
                add("records", f"{sheet} row {r} holds a total row of {name} as if it were data. Totals are never data rows: "
                               f"leave it out of the table (compute totals with formulas, labelled Total).")
            if dupes:
                add("records", f"{sheet} rows {', '.join(str(r) for r in dupes[:10])} repeat a data row of {name}. Each input row appears once.")
            inside = rows_inside_table(wb_f[sheet], best["hit"], every_total)
            for r, kind, text in inside[:10]:
                if kind in ("declared", "summed"):
                    why = ("a total from stated_totals.json" if kind == "declared"
                           else "the sum of the rows above it")
                    add("records", f'{sheet} row {r} holds {why} inside the data table ("{text[:60]}"). The table holds '
                                   f"data rows only: anything summed over it counts that row twice. Move it below the "
                                   f"table as a formula.")
                elif kind == "keyless":
                    add("records", f'{sheet} row {r} is a text row inside the data table ("{text[:60]}"): it has no record '
                                   f"key (no number, no id) while the rows around it do. Move notes to the Notes sheet.")
                else:
                    what = "a total or subtotal" if kind == "total" else "a note"
                    add("records", f'{sheet} row {r} may be {what} inside the data table ("{text[:60]}"). If it is, move it '
                                   f"out (totals below the table as formulas, notes on the Notes sheet); if it is data, "
                                   f"leave it.", warning=True)
            report.append({"input": name, "data_rows": len(data), "sheet": sheet,
                           "found": len(data) - len(best["missing"]), "missing": len(best["missing"]),
                           "totals_as_data": len(as_data), "duplicates": len(dupes)})
    return report
