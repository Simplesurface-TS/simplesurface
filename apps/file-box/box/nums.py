"""Shared parsing for the checks: numbers written as text, dates written as text, and the inputs as tables."""
import re, datetime, pathlib, csv, bisect

# A whole cell that is a number in disguise: currency signs, thousands commas, brackets for negatives, a %.
CELL_NUMBER = re.compile(r"^\s*(?:[₹$€£¥]|Rs\.?|INR|USD)?\s*\(?\s*[-+]?\s*(?:[₹$€£¥]\s*)?(\d[\d,]*(?:\.\d+)?|\.\d+)\s*\)?\s*(%)?\s*$")
# A decimal comma: "1.234,56", "12,5" (two digits at most after a lone comma, so "1,234" stays a thousands comma).
EURO_NUMBER = re.compile(r"^\s*(?:[₹$€£¥]\s*)?\(?\s*-?\s*(\d{1,3}(?:\.\d{3})+,\d+|\d+,\d{1,2})\s*\)?\s*(?:€)?\s*$")
# Numbers inside free text. Thousands groups must be 2-3 digits (Indian 1,23,456 or 1,234,567).
TEXT_NUMBER = re.compile(r"(?<![\w.])\(?-?[₹$€£]?\s?(?:\d{1,3}(?:,\d{2,3})+(?!\d)|\d+)(?:\.\d+)?\)?%?")

MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}
ISO = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?![\d])")
DMY_SLASH = re.compile(r"(?<!\d)(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?!\d)")
D_MON_Y = re.compile(r"(?<!\d)(\d{1,2})[\s-]+([A-Za-z]{3})[a-z]*[\s,-]+(\d{4})(?!\d)")
MON_D_Y = re.compile(r"\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})(?!\d)")
WHOLE_DATE = re.compile(r"^\s*(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}[\s-]+[A-Za-z]{3,9}[\s,-]+\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})\s*$")
TOTAL_LABEL = re.compile(r"\b(sub-?total|grand total|total\b|profit before tax|profit for the|net profit|net income)", re.I)


def cell_number(v):
    """A cell's number: a real number, or text that is only a number (with currency, commas, brackets, %)."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        if WHOLE_DATE.match(v):
            return None
        e = EURO_NUMBER.match(v)
        if e:  # 1.234,56 / 12,5 (a decimal comma, as in German or French data)
            x = float(e.group(1).replace(".", "").replace(",", "."))
            return -x if "-" in v or "(" in v else x
        m = CELL_NUMBER.match(v)
        if not m:
            return None
        try:
            x = float(m.group(1).replace(",", ""))
        except ValueError:
            return None
        if "(" in v and ")" in v or re.match(r"^\s*[^\d]*-", v):
            x = -x
        return x / 100 if m.group(2) else x
    return None


class Num(float):
    """A number read from text, with how many decimals it was written with ("34.2" is 1): a figure written to one
    decimal stands for anything that rounds to it ("34.2 billion" is "34 159 MSEK" to three figures)."""
    dec = 0


def _num(v, dec=0):
    n = Num(v)
    n.dec = dec
    return n


# Digits grouped by a space (Swedish and French filings print 33 160, or 1 234 567,89), a plain space, a no-break space
# or a thin space; and a decimal comma on a short tail ("34,2"). Read IN ADDITION to the ordinary reading, never
# instead of it, so a number is only ever easier to find.
SPACE_GROUPED = re.compile(r"(?<![\w.,])(\d{1,3}(?:[    ]\d{3})+)(?!\d)(?:[.,](\d+))?")
DECIMAL_COMMA = re.compile(r"(?<![\w.,])(\d{1,3}),(\d{1,2})(?![\d,])")


def text_numbers(text):
    out = []
    for m in TEXT_NUMBER.finditer(text):
        tok = m.group(0)
        neg = (tok.startswith("(") and tok.endswith(")")) or tok.lstrip("(").startswith("-")
        t = re.sub(r"[^\d.]", "", tok)
        if not t or t == ".":
            continue
        try:
            v = float(t)
        except ValueError:
            continue
        dec = len(t.split(".")[1]) if "." in t else 0
        out.append(_num(-v if neg else v, dec))
    for m in SPACE_GROUPED.finditer(text):
        whole = re.sub(r"\D", "", m.group(1))
        frac = m.group(2) or ""
        out.append(_num(float(whole + ("." + frac if frac else "")), len(frac)))
    for m in DECIMAL_COMMA.finditer(text):
        out.append(_num(float(m.group(1) + "." + m.group(2)), len(m.group(2))))
    return out


def _date(y, m, d):
    try:
        return datetime.date(int(y), int(m), int(d))
    except ValueError:
        return None


def iso_dates(text):
    """(true date, the same date read day-first) for every ISO date in the text."""
    out = []
    for y, m, d in ISO.findall(text):
        true = _date(y, m, d)
        if not true:
            continue
        swapped = _date(y, d, m) if int(d) <= 12 and d != m else None
        out.append((true, swapped))
    return out


def text_dates(text, day_first=True):
    """Every date written in the text (ISO, d/m/y, 12 May 2025, May 12, 2025)."""
    out = [t for t, _ in iso_dates(text)]
    for a, b, y in DMY_SLASH.findall(text):
        d = _date(y, b, a) if day_first else _date(y, a, b)
        if d:
            out.append(d)
    for d, mon, y in D_MON_Y.findall(text):
        if mon.lower()[:3] in MONTHS:
            x = _date(y, MONTHS[mon.lower()[:3]], d)
            if x:
                out.append(x)
    for mon, d, y in MON_D_Y.findall(text):
        if mon.lower()[:3] in MONTHS:
            x = _date(y, MONTHS[mon.lower()[:3]], d)
            if x:
                out.append(x)
    return out


def as_date(v):
    if isinstance(v, datetime.datetime):
        return v.date()
    if isinstance(v, datetime.date):
        return v
    return None


def input_files(in_dir):
    return sorted(p for p in pathlib.Path(in_dir).glob("*") if p.is_file())


def tables(path):
    """The tabular inputs as lists of rows (values as read): one table per csv/tsv, one per xlsx sheet."""
    ext = path.suffix.lower()
    if ext in (".csv", ".tsv"):
        with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
            return [(path.name, list(csv.reader(f, delimiter="\t" if ext == ".tsv" else ",")))]
    if ext in (".xlsx", ".xlsm"):
        from openpyxl import load_workbook
        wb = load_workbook(path, data_only=True, read_only=True)
        out = [(f"{path.name} / {ws.title}", [list(r) for r in ws.iter_rows(values_only=True)]) for ws in wb.worksheets]
        wb.close()
        return out
    return []


class Near:
    """Sorted numbers for fast 'is this value (or a power-of-ten rescale of it) among them' lookups."""
    # The unit changes an analyst makes: thousands, lakh, million, crore, billion, trillion, and percent.
    SCALES = [1, 100, 1000, 1e5, 1e6, 1e7, 1e9, 1e12]
    # A figure written with decimals stands for what rounds to it only when it shows three or more figures.
    ROUNDED = 0.005

    def __init__(self, values):
        self.v = sorted(abs(x) for x in values if x)
        # (value, half a unit of its last written digit) for the numbers written with decimals and enough digits.
        self.fine = sorted((abs(x), 0.5 * 10 ** -x.dec) for x in values
                           if x and getattr(x, "dec", 0) >= 1 and 0.5 * 10 ** -x.dec <= self.ROUNDED * abs(x))
        self._fine_v = [f[0] for f in self.fine]

    def _rounded(self, cand):
        """A written figure whose rounding covers `cand` ("34.2" covers 34.159)."""
        if not self.fine:
            return False
        widest = max(h for _, h in self.fine)
        i = bisect.bisect_left(self._fine_v, cand - widest - 1e-9)
        while i < len(self.fine) and self.fine[i][0] <= cand + widest + 1e-9:
            if abs(self.fine[i][0] - cand) <= self.fine[i][1] + 1e-9:
                return True
            i += 1
        return False

    def has(self, x, rel=0.002, scaled=True):
        a = abs(x)
        if a == 0:
            return True
        for s in (self.SCALES if scaled else [1]):
            for cand in ((a * s, a / s) if s != 1 else (a,)):
                # A rescaled match must be close (0.05%): small numbers are dense, and a loose window finds anything.
                tol = max((rel if s == 1 else min(rel, 0.0005)) * cand, 0.51 if cand >= 10 and s == 1 else 0.0051 if s == 1 else 0)
                i = bisect.bisect_left(self.v, cand - tol)
                if i < len(self.v) and self.v[i] <= cand + tol:
                    return True
                if s != 1 and self._rounded(cand):
                    return True
        return False


TEXT_EXT = (".txt", ".md", ".csv", ".tsv", ".json", ".html")
_TEXT_CACHE = {}
# Below this many letters and digits a PDF has no text layer worth reading: it is pictures of pages (a scan).
PDF_MIN_CHARS = 200


def pdf_text(path):
    """A PDF's text with its layout kept (columns stay apart), via poppler's pdftotext; "" when it has none."""
    import subprocess
    try:
        p = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", str(path), "-"], capture_output=True,
                           timeout=120)
        return p.stdout.decode("utf-8", "replace") if p.returncode == 0 else ""
    except Exception:
        return ""


# pdfplumber reads at most this many pages for the quote check (a second reading, only when pdftotext's misses a quote).
PLUMBER_MAX_PAGES = 300
_PLUMBER_CACHE = {}


def pdf_plumber_text(path):
    """A PDF's text as pdfplumber reads it (the reader the skill also offers the model): each page's text, then each
    table row with its cells joined by spaces. Spacing inside a line can differ from pdftotext's ("393276" against
    "393 276"), so a quote copied from either reading is found in one of them. "" when it cannot be read. Cached."""
    key = str(path)
    if key in _PLUMBER_CACHE:
        return _PLUMBER_CACHE[key]
    parts = []
    try:
        import pdfplumber
        with pdfplumber.open(str(path)) as pdf:
            for page in pdf.pages[:PLUMBER_MAX_PAGES]:
                parts.append(page.extract_text() or "")
                for table in page.extract_tables() or []:
                    for row in table:
                        parts.append(" ".join(str(c) for c in row if c not in (None, "")))
    except Exception:
        parts = []
    text = "\n".join(parts)
    _PLUMBER_CACHE[key] = text
    return text


def input_text(path):
    """The text of a text-like or PDF input (cached per path); None for other kinds."""
    path = pathlib.Path(path)
    ext = path.suffix.lower()
    key = str(path)
    if key in _TEXT_CACHE:
        return _TEXT_CACHE[key]
    if ext in TEXT_EXT:
        text = path.read_text(encoding="utf-8", errors="replace")
    elif ext == ".pdf":
        text = pdf_text(path)
    else:
        text = None
    _TEXT_CACHE[key] = text
    return text


def unreadable_inputs(in_dir):
    """Inputs that hold nothing the checks (or a script) can read, each with the plain reason."""
    out = []
    for p in input_files(in_dir):
        ext = p.suffix.lower()
        if p.stat().st_size == 0:
            out.append({"name": p.name, "why": f"{p.name} is empty."})
        elif ext == ".pdf":
            text = input_text(p) or ""
            if len(re.sub(r"[^A-Za-z0-9]", "", text)) < PDF_MIN_CHARS:
                out.append({"name": p.name, "why": f"The PDF {p.name} has no readable text; it looks like a scan."})
    return out
