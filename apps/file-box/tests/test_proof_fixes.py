"""The fixes from the paid proof (13 Oct, integ/moe-makers), each against the case that showed it. Run inside the image:

  docker run --rm --network none -w /tests -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest -v test_proof_fixes
"""
import json, pathlib, shutil, subprocess, sys, tempfile, unittest

sys.path.insert(0, "/opt/box")
from openpyxl import Workbook, load_workbook  # noqa: E402
from openpyxl.styles import Font  # noqa: E402
import records, xlsx_checks  # noqa: E402
from stated_totals import stated_totals, from_text_line  # noqa: E402
from nums import unreadable_inputs, input_text, cell_number  # noqa: E402

FIX = pathlib.Path(__file__).parent / "fixtures"
PDF = "GSK-Q4FY26-standalone-results.pdf"
SCAN = "GSK-results-scanned.pdf"


def indir(*names):
    d = pathlib.Path(tempfile.mkdtemp())
    for n in names:
        shutil.copy(FIX / n, d / n)
    return d


def save(wb, name="out.xlsx"):
    path = pathlib.Path(tempfile.mkdtemp()) / name
    wb.save(path)
    return path


def full_check(path, in_dir):
    problems = []
    details = xlsx_checks.check(str(path), str(in_dir), problems, lambda c, m, **k: problems.append({"check": c, "message": m}))
    return problems, details


def box_collect(in_dir, out_files):
    """check.py collect none and check xlsx, as the two boxes run them, on a /work-like layout."""
    work = pathlib.Path(tempfile.mkdtemp())
    shutil.copytree(in_dir, work / "in")
    (work / "out").mkdir()
    for name, src in out_files.items():
        shutil.copy(src, work / "out" / name)
    code = pathlib.Path("/opt/box/check.py").read_text().replace(
        'IN, OUT = "/work/in", "/work/out"', f'IN, OUT = "{work / "in"}", "{work / "out"}"')
    script = work / "c.py"
    script.write_text(code)
    got = json.loads(subprocess.run([sys.executable, str(script), "collect", "none"], capture_output=True, text=True,
                                    timeout=300).stdout)
    checks = json.loads(subprocess.run([sys.executable, str(script), "check", "xlsx"], capture_output=True, text=True,
                                       timeout=300).stdout)
    return got, checks["checks"]


class Names(unittest.TestCase):
    """1. An & in the name no longer drops the file; a name the box refuses comes back with the exact reason."""

    def test_an_ampersand_is_kept(self):
        wb = Workbook()
        wb.active.append(["Revenue", 1])
        got, checks = box_collect(tmp := pathlib.Path(tempfile.mkdtemp()), {"GSK India P&L FY26.xlsx": save(wb)})
        self.assertEqual([f["name"] for f in got["files"]], ["GSK India P&L FY26.xlsx"])
        self.assertEqual(got["rejected"], [])
        self.assertEqual(checks["file"], "GSK India P&L FY26.xlsx")

    def test_a_refused_name_is_never_silent(self):
        wb = Workbook()
        wb.active.append(["Revenue", 1])
        got, _ = box_collect(pathlib.Path(tempfile.mkdtemp()), {"P&L: FY26?.xlsx": save(wb)})
        self.assertEqual(got["files"], [])
        self.assertEqual(len(got["rejected"]), 1)
        self.assertIn("':'", got["rejected"][0]["why"])
        self.assertIn("'?'", got["rejected"][0]["why"])


class NoData(unittest.TestCase):
    """2 + 3. A scanned PDF has no readable text; an empty workbook is never clean."""

    def test_a_scanned_pdf_is_named_as_unreadable(self):
        self.assertEqual(unreadable_inputs(indir(SCAN)),
                         [{"name": SCAN, "why": f"The PDF {SCAN} has no readable text; it looks like a scan."}])
        self.assertEqual(unreadable_inputs(indir(PDF)), [])

    def test_an_empty_workbook_from_a_scan_fails_with_the_reason(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "P&L"
        ws.append(["Line", "FY26", "FY25"])
        for label in ["Revenue", "Other income", "Total income"]:
            ws.append([label, None, None])
        problems, details = full_check(save(wb), indir(SCAN))
        no_data = [p for p in problems if p["check"] == "no_data"]
        self.assertEqual(len(no_data), 1, problems)
        self.assertIn("has no readable text; it looks like a scan", no_data[0]["message"])
        self.assertEqual(details["data"]["figures"], 0)

    def test_a_table_of_text_is_a_workbook(self):
        """Live, 3 Nov: schools x fee items to confirm, refused four times as "no figures". Row numbers and a grade are
        not figures to trace; a table of words is made."""
        wb = Workbook()
        ws = wb.active
        ws.title = "Visits"
        ws.append(["#", "School", "Grade", "Fee item", "To confirm"])
        ws.append([1, "Greenwood High", 2, "Bus to the farm", "Who pays, and when"])
        ws.append([2, "Oak Valley", 2, "Museum entry", "Group rate"])
        problems, details = full_check(save(wb), indir(PDF))
        self.assertFalse([p for p in problems if p["check"] == "no_data"], problems)

    def test_labels_with_nothing_beside_them_are_still_no_data(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["Line", "FY26", "FY25"])
        for label in ["Revenue", "Other income", "Total income"]:
            ws.append([label, None, None])
        problems, _ = full_check(save(wb), indir(PDF))
        self.assertEqual(len([p for p in problems if p["check"] == "no_data"]), 1, problems)

    def test_figures_none_of_which_trace_are_still_no_data(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["School", "Fee"])
        ws.append(["Greenwood High", 48213.5])
        ws.append(["Oak Valley", 91877.25])
        problems, _ = full_check(save(wb), indir(PDF))
        self.assertEqual(len([p for p in problems if p["check"] == "no_data"]), 1, problems)

    def test_a_workbook_with_figures_from_the_pdf_has_data(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["Line", "FY26"])
        ws.append(["Total income", 393276])
        problems, details = full_check(save(wb), indir(PDF))
        self.assertFalse([p for p in problems if p["check"] == "no_data"], problems)
        self.assertGreater(details["data"]["traced"], 0)


class Pdf(unittest.TestCase):
    """3. The checks read PDFs: their numbers trace, and their stated totals are found."""

    def test_pdf_text_is_read_with_its_layout(self):
        text = input_text(FIX / PDF)
        self.assertIn("Total Income", text)
        self.assertIn("393276", text)

    def test_stated_totals_come_from_the_pdf(self):
        labels = {t["label"]: t["figures"] for t in stated_totals(indir(PDF))}
        self.assertIn(393276.0, next(v for k, v in labels.items() if k.startswith("3 Total Income")))
        self.assertIn(427491.0, labels["Total current assets"])

    def test_a_figure_from_the_pdf_traces(self):
        wb = Workbook()
        ws = wb.active
        ws.append(["Line", "FY26"])
        ws.append(["Total income", 393276])
        ws.append(["Made up", 271828.18])
        res = xlsx_checks.trace(load_workbook(save(wb)), str(indir(PDF)))
        self.assertEqual([u["where"] for u in res["untraced"]], ["Sheet!B3"])


class CantTie(unittest.TestCase):
    """4. A can't-tie on a total the input's rows add up to is refused."""

    def test_the_first_20_orders_can_be_tied(self):
        # Run 2's own file: it marked "Subtotal (first 20 orders)" can't tie.
        problems, details = full_check(FIX / "x2-proof-output.xlsx", indir("messy.xlsx"))
        msgs = [p["message"] for p in problems if p["check"] == "ties"]
        self.assertTrue(any("says it can't tie, but it can" in m and "2,014,058.46" in m and "rows 5 to 25" in m
                            for m in msgs), msgs)
        self.assertEqual(details["ties"]["cant_tie"], [])

    def test_a_garbled_total_may_still_be_marked(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Ties"
        ws.append(["What", "Ours", "Source", "Difference"])
        ws.append(["Total expenses", "can't tie: the filing's columns are shifted", 469, None])
        problems, details = full_check(save(wb), indir("gsk-results.txt"))
        self.assertEqual([c["what"] for c in details["ties"]["cant_tie"]], ["Total expenses"])


class InTable(unittest.TestCase):
    """5. A total row left inside the data table: an error when it is a total the model declared; a warning when only
    its English label says so."""

    def run_2(self, declared):
        problems = []
        records.check(load_workbook(FIX / "x2-proof-output.xlsx"), indir("messy.xlsx"),
                      lambda c, m, warning=False: problems.append((m, warning)), declared)
        return [(m, w) for m, w in problems if "inside the data table" in m]

    def test_a_declared_total_inside_the_table_is_an_error(self):
        inside = self.run_2([{"what": "Subtotal (first 20 orders)", "value": 2014058.46, "input": "messy.xlsx"}])
        self.assertTrue(any("holds a total from stated_totals.json" in m and not w for m, w in inside), inside)

    def test_an_undeclared_subtotal_is_found_by_its_sum_not_its_label(self):
        # The model declared nothing (re-proof x2). The row is still a hard error, because its figure is the sum of the
        # rows above it: mechanics, not the word "Subtotal". The label finder only adds a warning.
        work = pathlib.Path(tempfile.mkdtemp())
        out = work / "x2.xlsx"
        shutil.copy(FIX / "x2-proof-output.xlsx", out)
        (work / "stated_totals.json").write_text("[]")
        problems = []
        xlsx_checks.check(str(out), str(indir("messy.xlsx")), problems,
                          lambda c, m, warning=False: problems.append((c, m, warning)))
        inside = [m for c, m, w in problems if c == "records" and not w and "inside the data table" in m]
        self.assertTrue(any("holds the sum of the rows above it" in m for m in inside), problems)
        # The input's own subtotal row is not demanded as a data row (it is the sum of the rows above it there too).
        self.assertFalse([m for c, m, w in problems if c == "records" and "are not on" in m], problems)

    def test_a_note_row_inside_a_table_is_an_error_and_a_real_data_table_is_clean(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Orders"
        ws.append(["Order No", "Net", "Tax"])
        ws.append(["SO-1", 237008.05, 42661.45])
        ws.append(["Amounts marked $ were billed in USD"])
        ws.append(["SO-2", 205461.55, 36983.08])
        ws.append(["SO-3", 15253.33, 2745.60])
        src = Workbook()
        s_ = src.active
        s_.append(["Order No", "Net", "Tax"])
        s_.append(["SO-1", 237008.05, 42661.45])
        s_.append(["SO-2", 205461.55, 36983.08])
        s_.append(["SO-3", 15253.33, 2745.60])
        d = pathlib.Path(tempfile.mkdtemp())
        src.save(d / "orders.xlsx")
        problems = []
        records.check(load_workbook(save(wb)), d, lambda c, m, warning=False: problems.append((m, warning)))
        self.assertTrue(any("is a text row inside the data table" in m and not w for m, w in problems), problems)
        wb.active.delete_rows(3)
        problems = []
        records.check(load_workbook(save(wb)), d, lambda c, m, warning=False: problems.append((m, warning)))
        self.assertEqual(problems, [])


class Years(unittest.TestCase):
    """6. Years are never a total: totals are the model's declarations; the label finder skips year TOKENS only, and
    only warns. A real total of 2,014 is checked."""

    def test_run_5s_years_never_become_totals(self):
        d = pathlib.Path(tempfile.mkdtemp())
        (d / "answer.md").write_text(
            "**AMD is growing but far smaller.** AMD's 2025 revenue was US$34.6 billion, with total 2024 and 2025 "
            "growth.\n| Net income | 267 | (2025) |\n| Total | 2024 | 2025 |\n")
        found = stated_totals(d)
        figures = [x for t in found for x in t["figures"]]
        self.assertFalse([x for x in figures if abs(x) in (2024.0, 2025.0)], found)
        self.assertIsNone(from_text_line("| Net income | (2025) | 2024 |"))

    def test_a_year_header_is_at_most_a_warning(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Ties"
        ws.append(["What", "Ours", "Source", "Difference"])
        d = pathlib.Path(tempfile.mkdtemp())
        src = Workbook()
        src.active.append(["Total by year", 2024.0, 2025.0])
        src.active.append(["Revenue", 2024.0, 2025.0])
        src.save(d / "t.xlsx")
        out = save(wb)
        (out.parent / "stated_totals.json").write_text("[]")
        problems, details = full_check(out, d)
        self.assertFalse([p for p in problems if p["check"] == "ties"], problems)
        self.assertEqual(details["ties"]["untied"], [])

    def test_a_real_total_of_2014_is_checked(self):
        d = pathlib.Path(tempfile.mkdtemp())
        (d / "notes.txt").write_text("Units shipped\nNorth 1,007\nSouth 1,007\nTotal units 2,014\n")
        wb = Workbook()
        ws = wb.active
        ws.title = "Ties"
        ws.append(["What", "Ours", "Source", "Difference"])
        out = save(wb)
        (out.parent / "stated_totals.json").write_text(json.dumps(
            [{"what": "Total units", "value": 2014, "unit": "units", "period": "2025", "quote": "Total units 2,014",
              "input": "notes.txt"}]))
        problems, details = full_check(out, d)
        self.assertEqual(details["ties"]["declared"], 1)
        self.assertTrue(any(p["check"] == "ties" and "Total units" in p["message"] and "on no Ties row" in p["message"]
                            for p in problems), problems)


class TextNumbers(unittest.TestCase):
    """7. Only a cell whose whole content is a number is a number stored as text."""

    def test_titles_are_not_numbers(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Forecast"
        ws.append(["5-Year Forecast by Scenario"])
        ws.append(["Revenue", "3,454"])
        ws.append(["FY2026", "2025"])
        problems, _ = full_check(save(wb), pathlib.Path(tempfile.mkdtemp()))
        msgs = [p["message"] for p in problems if p["check"] == "text_numbers"]
        self.assertEqual(msgs, ['Forecast!B2 holds a number stored as text: "3,454"'])
        self.assertIsNone(cell_number("5-Year Forecast by Scenario"))


class FormulaMap(unittest.TestCase):
    """9. The checks hand the review the computing rows."""

    def test_the_map_names_rows_and_formulas(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Forecast"
        ws.append(["Line", "2026", "2027", "2028"])
        ws.append(["Revenue", 100, "=B2*(1+Inputs!$B$2)", "=C2*(1+Inputs!$B$2)"])
        inp = wb.create_sheet("Inputs")
        inp.append(["Growth", 0.1])
        inp["B1"].font = Font(color="0000FF")
        _, details = full_check(save(wb), pathlib.Path(tempfile.mkdtemp()))
        self.assertEqual(details["formula_map"][0],
                         {"sheet": "Forecast", "cell": "C2", "label": "Revenue", "formula": "=B2*(1+Inputs!$B$2)"})


if __name__ == "__main__":
    unittest.main()
