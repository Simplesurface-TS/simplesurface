"""stated_totals.py: the BACKSTOP. An English-label finder for totals, used only to ask the model once about a total its
stated_totals.json may have missed (a warning, never a target). The totals a file must tie are the ones the model
declares and declared.py verifies. Reads /work/in (.txt .md .csv .tsv .xlsx). A stated total is a line or row whose label
says total / subtotal / profit before tax / profit for the period / net profit, with figures after the label.

Each total carries `near`: the figures around it (30 lines either side in text, the same sheet in a table). The tie
asks only for totals whose surroundings the workbook used, so a long source page read in full does not demand ties
for tables the file never drew on."""
import re, pathlib, csv
from nums import text_numbers

LABEL = re.compile(r"\b(sub-?total|grand total|total\b[^0-9]{0,60}|profit before tax|profit for the|net profit|net income)",
                   re.I)
NUM = re.compile(r"\(?-?\d[\d,]*(?:\.\d+)?\)?")
WINDOW = 30


# The backstop's own guard: a year WRITTEN as a bare token (2025, (2025), 2025.0) in a line of text is not taken as a
# total's figure (run 5 read "(2025)" as -2025). Token-based only, and only here: a figure written 2,014 is a figure,
# and a numeric cell is never skipped by its value.
YEAR_TOKEN = re.compile(r"^\(?(?:19|20)\d{2}(?:\.0+)?\)?$")


def to_number(s):
    neg = s.startswith("(") and s.endswith(")")
    s = s.strip("()").replace(",", "")
    try:
        v = float(s)
    except ValueError:
        return None
    return -v if neg else v


def from_text_line(line):
    m = LABEL.search(line)
    if not m:
        return None
    label = re.sub(r"\s+", " ", line[:m.end()]).strip()[:80]
    # Figures after the label only: a leading row index ("4 Total expenses") is not a stated figure.
    # Bracketed note numbers in the label ("( 5+6)") are skipped by requiring 3+ digits.
    figs = [to_number(n) for n in NUM.findall(line[m.end():]) if not YEAR_TOKEN.match(n)]
    figs = [f for f in figs if f is not None and abs(f) >= 100]
    return {"label": label, "figures": figs} if figs else None


def from_text(name, text):
    lines = text.splitlines()
    nums_by_line = [[x for x in text_numbers(l) if abs(x) >= 100] for l in lines]
    found = []
    for i, line in enumerate(lines):
        t = from_text_line(line)
        # PDF text often puts a total's figures on the next line: take them when that line is only figures.
        if not t and LABEL.search(line) and i + 1 < len(lines) and re.fullmatch(r"[\s\d,.()\-]+", lines[i + 1] or "x"):
            t = from_text_line(line + "   " + lines[i + 1])
        if t:
            lo, hi = max(0, i - WINDOW), min(len(lines), i + WINDOW + 1)
            near = [x for k in range(lo, hi) if k != i for x in nums_by_line[k]]
            found.append(dict(t, file=name, line=i + 1, near=near))
    return found


def from_rows(name, rows):
    found, every = [], []
    for row in rows:
        for c in row:
            if isinstance(c, (int, float)) and not isinstance(c, bool):
                every.append(float(c))
            elif isinstance(c, str):
                every += text_numbers(c)
    every = [x for x in every if abs(x) >= 100]
    for i, row in enumerate(rows):
        cells = [c for c in row if c not in (None, "")]
        labels = [c for c in cells if isinstance(c, str) and LABEL.search(c)]
        if not labels:
            continue
        figs = []
        for c in row:
            if c in (None, ""):
                continue
            vals = []
            if isinstance(c, (int, float)) and not isinstance(c, bool):
                vals.append(float(c))
            elif isinstance(c, str) and not LABEL.search(c):
                vals += [f for f in (to_number(n) for n in NUM.findall(c) if not YEAR_TOKEN.match(n)) if f is not None]
            for v in vals:
                if abs(v) < 100:
                    continue
                figs.append(v)
        if figs:
            found.append({"label": labels[0][:80], "figures": figs, "file": name, "line": i + 1,
                          "near": [x for x in every if x not in figs]})
    return found


def stated_totals(in_dir="/work/in"):
    from nums import tables, input_text
    found = []
    for p in sorted(pathlib.Path(in_dir).glob("*")):
        ext = p.suffix.lower()
        try:
            if ext in (".xlsx", ".xlsm", ".csv", ".tsv"):
                for name, rows in tables(p):
                    found += from_rows(name, rows)
            elif ext in (".txt", ".md", ".pdf"):
                found += from_text(p.name, input_text(p) or "")
        except Exception:
            pass
    return found


if __name__ == "__main__":
    import json, sys
    print(json.dumps([{k: v for k, v in t.items() if k != "near"} for t in
                      stated_totals(sys.argv[1] if len(sys.argv) > 1 else "/work/in")], indent=1))
