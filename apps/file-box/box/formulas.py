"""Typed numbers inside formulas (skill rule 7): a rate, price or count belongs in an input cell the formula points at,
so the analyst can change it and see where it came from. Only obvious constants are allowed: 0, 1, 2, 12 months,
100, powers of ten (unit scaling: =B2/1000), and the position or digits arguments of ROUND, INDEX, MATCH, OFFSET and
the lookups. A warning: asked of the model once, never a target."""
from openpyxl.formula import Tokenizer

OBVIOUS = {0, 1, 2, 12, 100}
POSITIONAL = {"ROUND", "ROUNDUP", "ROUNDDOWN", "INDEX", "MATCH", "OFFSET", "VLOOKUP", "HLOOKUP", "LARGE", "SMALL",
              "RANK", "TEXT", "COLUMN", "ROW", "CHOOSE"}


def _obvious(value):
    if value in OBVIOUS:
        return True
    v = abs(value)
    while v >= 10 and v % 10 == 0:
        v //= 10
    return v == 1 and abs(value) >= 10


def typed_numbers(formula):
    """The numbers typed in a formula that are not obvious constants, as written, in order."""
    try:
        tokens = Tokenizer(formula).items
    except Exception:
        return []
    out, stack, prev = [], [], None
    for t in tokens:
        if t.type == "FUNC":
            if t.subtype == "OPEN":
                stack.append(t.value.rstrip("(").upper())
            elif stack:
                stack.pop()
        elif t.type == "OPERAND" and t.subtype == "NUMBER":
            positional = bool(stack) and stack[-1] in POSITIONAL and prev is not None and prev.type == "SEP"
            try:
                value = float(t.value)
            except ValueError:
                value = None
            if value is not None and not positional and not _obvious(value):
                out.append(t.value)
        prev = t
    return out


def check(wb_f, add, limit=15):
    """Warns once per workbook about formulas holding typed numbers; returns the count of formula cells."""
    hits = []
    for ws in wb_f.worksheets:
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                if isinstance(v, str) and v.startswith("="):
                    nums = typed_numbers(v)
                    if nums:
                        hits.append((ws.title, c.coordinate, v, nums))
    if hits:
        shown = "; ".join(f"{s}!{cell} {f[:60]} (typed {', '.join(n[:3])})" for s, cell, f, n in hits[:limit])
        add("constants", f"{len(hits)} formula(s) hold a typed number: {shown}. Put each rate, price or count on Inputs "
                         f"(blue, with a label and unit) and point the formula at it (rule 7); leave it only if it is "
                         f"a plain constant.", warning=True)
    return len(hits)
