"""declared.py: the totals the MODEL says the inputs state, verified mechanically against the inputs.

The model reads the inputs and writes /work/out/stated_totals.json alongside the workbook:

  [{"what": "Total income", "value": 393276, "unit": "Rs lakh", "period": "FY2025-26",
    "quote": "3 Total Income ( 1+2) 102486 105441 100554 393276", "input": "results.pdf", "page": 1}, ...]

Code never decides what is a total. It only checks, per entry:
  - `input` is one of the inputs;
  - `quote` is found in that input's text after whitespace is normalised (for a PDF, either reading the skill offers:
    pdftotext -layout or pdfplumber; the cells of each row joined by spaces for a spreadsheet; the file itself for
    text);
  - `value` is one of the numbers written inside the quote, under any reading of its format: thousands commas
    (1,234,567), Indian grouping (3,93,276), a decimal comma (1.234,56), brackets for a negative ((1,827)).
An entry that fails is rejected back to the model with the reason; the Ties sheet must cover every accepted entry.

Also mechanical: whether a figure is the plain sum of the numbers above it in its column of a tabular input (no
label is read), which refuses a "can't tie" on such a total, and which totals a tabular input holds that way, which
refuses an empty declaration ([]) for such an input.
"""
import json, pathlib, re
from nums import input_files, input_text, pdf_plumber_text, tables, cell_number

TABULAR = (".xlsx", ".xlsm", ".csv", ".tsv")

FILE = "stated_totals.json"
# A written figure: digits with , . or ' inside (no plain space: columns are separated by spaces), an optional minus
# or brackets. A thin or no-break space inside a number counts as part of it.
TOKEN = re.compile(r"\(?[-\u2212\u2013]?\d[\d.,'\u00a0\u202f]*\d\)?|\(?[-\u2212\u2013]?\d\)?")


def norm_space(s):
    return re.sub(r"\s+", " ", str(s).replace(" ", " ").replace(" ", " ")).strip().casefold()


def readings(token):
    """Every number a written figure can mean, whatever its format's conventions."""
    t = token.strip()
    neg = (t.startswith("(") and t.endswith(")")) or bool(re.match(r"^\(?\s*[-−–]", t))
    core = re.sub(r"[()\s  '−–-]", "", t)
    if not core or not re.search(r"\d", core):
        return set()
    out = set()

    def put(s):
        try:
            v = float(s)
        except ValueError:
            return
        out.add(-v if neg else v)

    if "," in core and "." in core:
        if core.rfind(",") > core.rfind("."):          # 1.234,56
            put(core.replace(".", "").replace(",", "."))
        else:                                           # 1,234.56 / 3,93,276.50
            put(core.replace(",", ""))
    elif "," in core:
        put(core.replace(",", ""))                      # 1,234 / 3,93,276 (thousands)
        if re.fullmatch(r"\d+,\d+", core):              # 12,5 / 1,234 read as a decimal comma
            put(core.replace(",", "."))
    elif "." in core:
        put(core)                                       # 1.5 / 1.234
        if re.fullmatch(r"\d{1,3}(\.\d{3})+", core):    # 1.234.567 / 1.234 read as thousands dots
            put(core.replace(".", ""))
    else:
        put(core)
    return out


def numbers_in(quote):
    vals = set()
    for m in TOKEN.finditer(quote):
        vals |= readings(m.group(0))
    return vals


def _cell_text(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def source_text(path):
    """The text a quote is looked for in: pdftotext -layout, the rows' cells joined by spaces, or the file."""
    ext = path.suffix.lower()
    if ext in TABULAR:
        lines = []
        for _, rows in tables(path):
            for row in rows:
                lines.append(" ".join(_cell_text(c) for c in row if c not in (None, "")))
        return "\n".join(lines)
    return input_text(path) or ""


def quote_found(quote, path, cache):
    """The (normalised) quote is in the input: pdftotext's reading first; for a PDF, pdfplumber's when that misses."""
    key = str(path)
    if key not in cache:
        cache[key] = [norm_space(source_text(path))]
    q = norm_space(quote)
    if q in cache[key][0]:
        return True
    if path.suffix.lower() != ".pdf":
        return False
    if len(cache[key]) == 1:
        cache[key].append(norm_space(pdf_plumber_text(path)))
    return q in cache[key][1]


def load(out_dir):
    """The model's declarations, or (None, reason) when the file is missing or malformed."""
    p = pathlib.Path(out_dir) / FILE
    if not p.exists():
        return None, "missing"
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return None, f"{FILE} is not valid JSON ({type(e).__name__}: {str(e)[:120]})"
    if not isinstance(data, list):
        return None, f"{FILE} must be a JSON list of entries"
    return data, None


def verify(entries, in_dir):
    """(accepted, rejected): rejected entries carry the exact reason the model can act on."""
    inputs = {p.name: p for p in input_files(in_dir)}
    texts = {}
    accepted, rejected = [], []
    for i, e in enumerate(entries):
        where = f"entry {i + 1}"
        if not isinstance(e, dict):
            rejected.append({"entry": i + 1, "why": f"{where} is not an object"})
            continue
        what = str(e.get("what", "")).strip()[:80] or where
        name, quote, value = e.get("input"), e.get("quote"), e.get("value")
        if name not in inputs:
            rejected.append({"entry": i + 1, "what": what,
                             "why": f'"{what}": input "{name}" is not one of the inputs ({", ".join(sorted(inputs))})'})
            continue
        if not isinstance(quote, str) or not quote.strip():
            rejected.append({"entry": i + 1, "what": what, "why": f'"{what}": quote is empty'})
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            rejected.append({"entry": i + 1, "what": what, "why": f'"{what}": value must be a number, not {value!r}'})
            continue
        if not quote_found(quote, inputs[name], texts):
            rejected.append({"entry": i + 1, "what": what,
                             "why": f'"{what}": the quote is not in {name}. Copy the exact text from the input '
                                    f'(spaces may differ, nothing else): "{quote[:120]}"'})
            continue
        if not any(abs(v - float(value)) <= max(0.005, 1e-9 * abs(v)) for v in numbers_in(quote)):
            rejected.append({"entry": i + 1, "what": what,
                             "why": f'"{what}": the value {value} is not written in its quote "{quote[:120]}". '
                                    f"The value must be one of the figures in the quote, as stated."})
            continue
        accepted.append({"what": what, "value": float(value), "unit": e.get("unit"), "period": e.get("period"),
                         "quote": quote[:300], "input": name, "page": e.get("page")})
    return accepted, rejected


def plain_sum(in_dir, value):
    """Where `value` sits in a tabular input as the plain sum of the numbers above it in its column (back from it, at
    least two of them): {file, first, last}. Mechanical: no label is read. None when it is not such a sum."""
    for p in input_files(in_dir):
        if p.suffix.lower() not in TABULAR:
            continue
        try:
            tabs = tables(p)
        except Exception:
            continue
        for name, rows in tabs:
            for i, row in enumerate(rows):
                for j, c in enumerate(row):
                    v = cell_number(c)
                    if v is None or abs(v - value) > 0.005:
                        continue
                    total, n, last = 0.0, 0, None
                    for k in range(i - 1, -1, -1):
                        x = cell_number(rows[k][j]) if j < len(rows[k]) else None
                        if x is None:
                            continue
                        total += x
                        n += 1
                        last = last or k + 1
                        if n >= 2 and abs(total - value) <= 1:
                            return {"file": name, "first": k + 1, "last": last}
    return None


def stated_sums(in_dir, limit=5):
    """The totals a tabular input holds, found mechanically (records.running_totals: a figure equal to the sum of the
    same column's figures above it, no label read): [{file, row, value}], at most `limit`. A PDF is not read here (its
    columns need the shared table extraction, still to come)."""
    from records import running_totals
    out = []
    for p in input_files(in_dir):
        if p.suffix.lower() not in TABULAR:
            continue
        try:
            tabs = tables(p)
        except Exception:
            continue
        for name, rows in tabs:
            for i, j in sorted(running_totals(rows).items()):
                out.append({"file": name, "row": i + 1, "value": cell_number(rows[i][j])})
                if len(out) >= limit:
                    return out
    return out
