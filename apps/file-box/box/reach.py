"""Reach: nothing in the workbook may reach outside it when the analyst opens it.

Refused: formulas calling WEBSERVICE, FILTERXML, RTD, CALL, REGISTER(.ID), IMAGE, STOCKHISTORY or the IMPORT*
functions; DDE links (=app|topic!item, DDEAUTO); references to another workbook ([Book.xlsx]Sheet!A1, [1]Sheet!A1,
paths, UNC paths); data connections (xl/connections.xml), query tables and external-link parts; and any hyperlink
(the HYPERLINK function or a cell link) whose target is not one of the http(s) source URLs the job was given. Defined
names are read as formulas too."""
import re, zipfile, pathlib
from nums import input_files, input_text

FUNCS = re.compile(r"(?<![A-Za-z0-9_.])(?:_xlfn\.|_xlws\.)?(WEBSERVICE|FILTERXML|RTD|CALL|REGISTER(?:\.ID)?|IMAGE|STOCKHISTORY|"
                   r"IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTFEED|IMPORTRANGE|DDEAUTO|DDE|EXEC)\s*\(", re.I)
DDE = re.compile(r"[A-Za-z0-9_.]+\|'?[^'!]*'?!", re.I)
# [Book.xlsx]Sheet!A1 / '[Book.xlsx]Sheet'!A1 / [1]Sheet!A1 (openpyxl's form), a drive path, a UNC path, file:.
# A table's structured reference (Table1[Col]) follows a name, so it never matches.
EXTERNAL = re.compile(r"(?:^|[=(,+\-*/&^<>:;\s'])\[[^\]]+\][A-Za-z0-9_ .]*'?!|[A-Za-z]:\\|\\\\[A-Za-z0-9_.$-]+|(?<![A-Za-z])file:", re.I)
HYPERLINK = re.compile(r"HYPERLINK\s*\(\s*\"([^\"]*)\"", re.I)
HYPERLINK_ANY = re.compile(r"HYPERLINK\s*\(", re.I)
URL = re.compile(r"https?://[^\s<>\"')\]]+", re.I)
PARTS = (("xl/connections.xml", "a data connection"), ("xl/queryTables/", "a query table"),
         ("xl/externalLinks/", "a link to another workbook"), ("customXml/", None))


def allowed_urls(in_dir):
    urls = set()
    for p in input_files(in_dir):
        if p.suffix.lower() in (".txt", ".md", ".csv", ".tsv", ".json", ".html", ".pdf"):
            for u in URL.findall(input_text(p) or ""):
                urls.add(norm(u))
    return urls


def norm(u):
    return u.strip().rstrip(".,;").rstrip("/").lower()


def link_ok(target, allowed):
    t = (target or "").strip()
    if not t or t.startswith("#"):
        return True  # a link inside the workbook
    return bool(re.match(r"^https?://", t, re.I)) and norm(t) in allowed


def formula_problems(where, f, allowed):
    out = []
    m = FUNCS.search(f)
    if m:
        out.append(f"{where} calls {m.group(1).upper()}, which reaches outside the workbook when it is opened. Remove it: "
                   f"put the figure itself on Facts with its source.")
    if DDE.search(f):
        out.append(f"{where} holds a DDE link ({f[:60]}). Remove it.")
    if EXTERNAL.search(f):
        out.append(f"{where} refers to another workbook or a file path ({f[:80]}). Keep every figure inside this workbook.")
    if HYPERLINK_ANY.search(f):
        targets = HYPERLINK.findall(f)
        if not targets:
            out.append(f"{where} builds a hyperlink from a formula. Link only to a source URL, written out in full.")
        for t in targets:
            if not link_ok(t, allowed):
                out.append(f"{where} links to {t[:80]!r}, which is not one of the sources. Link only to the source URLs given.")
    return out


def check(path, wb_f, in_dir, add):
    allowed = allowed_urls(in_dir)
    found = 0
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
    for prefix, what in PARTS:
        if what and any(n == prefix or n.startswith(prefix) for n in names):
            add("reach", f"The workbook contains {what}. Remove it: keep every figure inside the workbook.")
            found += 1
    for ws in wb_f.worksheets:
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                where = f"{ws.title}!{c.coordinate}"
                if isinstance(v, str) and v.startswith("="):
                    for msg in formula_problems(where, v, allowed):
                        add("reach", msg)
                        found += 1
                link = c.hyperlink
                if link is not None:
                    target = link.target or ""
                    if link.location and not target:
                        continue
                    if not link_ok(target, allowed):
                        add("reach", f"{where} links to {target[:80]!r}, which is not one of the sources. Link only to the "
                                     f"source URLs given (http or https).")
                        found += 1
    try:
        names_iter = list(wb_f.defined_names.values()) if hasattr(wb_f.defined_names, "values") else list(wb_f.defined_names.definedName)
    except Exception:
        names_iter = []
    for dn in names_iter:
        text = getattr(dn, "attr_text", None) or getattr(dn, "value", None) or ""
        for msg in formula_problems(f"The name {dn.name}", "=" + str(text), allowed):
            add("reach", msg)
            found += 1
    return {"refused": found, "allowed_urls": len(allowed)}
