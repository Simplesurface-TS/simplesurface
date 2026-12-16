"""stated_totals.json: the model declares the totals the inputs state; code only verifies each against the input.

  docker run --rm --network none -w /tests -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest -v test_declared
"""
import json, pathlib, shutil, sys, tempfile, unittest

sys.path.insert(0, "/opt/box")
from openpyxl import Workbook  # noqa: E402
import pdfplumber  # noqa: E402
import declared, nums, xlsx_checks  # noqa: E402

FIX = pathlib.Path(__file__).parent / "fixtures"
PDF = "GSK-Q4FY26-standalone-results.pdf"


def indir(*names, **texts):
    d = pathlib.Path(tempfile.mkdtemp())
    for n in names:
        shutil.copy(FIX / n, d / n)
    for n, t in texts.items():
        (d / n.replace("__", ".")).write_text(t, encoding="utf-8")
    return d


class Readings(unittest.TestCase):
    def test_number_formats(self):
        for text, value in [("3,93,276", 393276), ("393276", 393276), ("1,234,567.50", 1234567.5), ("(1,827)", -1827),
                            ("1.234,56", 1234.56), ("12,5", 12.5), ("-2,025", -2025), ("1.234.567", 1234567)]:
            with self.subTest(text=text):
                self.assertIn(float(value), declared.numbers_in(text))

    def test_columns_stay_apart(self):
        self.assertEqual(declared.numbers_in("102486   105441"), {102486.0, 105441.0})


class Verify(unittest.TestCase):
    def test_a_quote_not_in_the_source_is_rejected(self):
        d = indir(notes__txt="Total revenue 3,454\n")
        ok, bad = declared.verify([{"what": "Total revenue", "value": 3454, "quote": "Total revenue 3,545",
                                    "input": "notes.txt"}], d)
        self.assertEqual(ok, [])
        self.assertIn("the quote is not in notes.txt", bad[0]["why"])

    def test_a_value_not_inside_its_quote_is_rejected(self):
        d = indir(notes__txt="Total revenue 3,454 and costs 1,200\n")
        ok, bad = declared.verify([{"what": "Total revenue", "value": 3545, "quote": "Total revenue 3,454",
                                    "input": "notes.txt"}], d)
        self.assertEqual(ok, [])
        self.assertIn("the value 3545 is not written in its quote", bad[0]["why"])

    def test_an_unknown_input_and_a_bad_value_are_rejected(self):
        d = indir(notes__txt="Total 10\n")
        _, bad = declared.verify([{"what": "x", "value": 10, "quote": "Total 10", "input": "other.txt"},
                                  {"what": "y", "value": "10", "quote": "Total 10", "input": "notes.txt"}], d)
        self.assertIn('input "other.txt" is not one of the inputs', bad[0]["why"])
        self.assertIn("value must be a number", bad[1]["why"])

    def test_the_gsk_pdf_entries_verify(self):
        # Quotes as pdftotext -layout reads the filing (spacing differs; it is normalised).
        entries = [
            {"what": "Total income, year ended 31.03.2026", "value": 393276, "unit": "Rs lakh", "period": "FY2025-26",
             "quote": "3 Total Income ( 1+2) 102486 105441 100554 393276", "input": PDF, "page": 1},
            {"what": "Total income, year ended 31.03.2025", "value": 386605, "unit": "Rs lakh", "period": "FY2024-25",
             "quote": "3 Total Income ( 1+2)                102486   105441  100554   393276   386605", "input": PDF},
            {"what": "Total current assets", "value": 427491, "unit": "Rs lakh", "period": "31.03.2026",
             "quote": "Total current assets", "input": PDF},
        ]
        ok, bad = declared.verify(entries, indir(PDF))
        self.assertEqual([e["value"] for e in ok], [393276.0, 386605.0])
        self.assertEqual(len(bad), 1)
        self.assertIn("not written in its quote", bad[0]["why"])

    def test_indian_grouping_in_a_quote(self):
        d = indir(r__txt="Total Income (Rs. in lakhs)   3,93,276   3,86,605\n")
        ok, bad = declared.verify([{"what": "Total income FY26", "value": 393276, "quote": "Total Income (Rs. in lakhs) 3,93,276",
                                    "input": "r.txt"}], d)
        self.assertEqual((len(ok), bad), (1, []))

    def test_a_spreadsheet_row_is_its_cells(self):
        ok, bad = declared.verify([{"what": "Subtotal (first 20 orders)", "value": 2014058.46,
                                    "quote": "Subtotal (first 20 orders) 2,014,058.46", "input": "messy.xlsx"}],
                                  indir("messy.xlsx"))
        self.assertEqual((len(ok), bad), (1, []))


class NonEnglish(unittest.TestCase):
    """A German statement works through the model-declared path: no English label is needed anywhere."""

    def test_summe_der_ertraege(self):
        d = indir(gv__txt="Gewinn- und Verlustrechnung 2025 (TEUR)\nUmsatzerlöse 1.000,00\nSonstige Erträge 234,56\n"
                          "Summe der Erträge 1.234,56\n")
        wb = Workbook()
        ws = wb.active
        ws.title = "GuV"
        ws.append(["Posten", "2025 (TEUR)"])
        ws.append(["Umsatzerlöse", 1000.00])
        ws.append(["Sonstige Erträge", 234.56])
        ws.append(["Summe der Erträge", "=SUM(B2:B3)"])
        ties = wb.create_sheet("Ties")
        ties.append(["What", "Ours", "Source", "Difference"])
        ties.append(["Summe der Erträge", "=GuV!B4", 1234.56, "=B2-C2"])
        out = pathlib.Path(tempfile.mkdtemp()) / "guv.xlsx"
        wb.save(out)
        (out.parent / "stated_totals.json").write_text(json.dumps([
            {"what": "Summe der Erträge", "value": 1234.56, "unit": "TEUR", "period": "2025",
             "quote": "Summe der Erträge 1.234,56", "input": "gv.txt"}], ensure_ascii=False), encoding="utf-8")
        problems = []
        details = xlsx_checks.check(str(out), str(d), problems,
                                    lambda c, m, warning=False: problems.append({"check": c, "message": m, "w": warning}))
        self.assertEqual(details["ties"]["declared"], 1)
        self.assertEqual(details["ties"]["rows"], 1)
        self.assertEqual([p for p in problems if p["check"] in ("ties", "stated_totals") and not p["w"]], [], problems)


class PlainSum(unittest.TestCase):
    def test_a_total_that_is_the_sum_of_the_column_above(self):
        hit = declared.plain_sum(indir("messy.xlsx"), 2014058.46)
        self.assertEqual((hit["first"], hit["last"]), (5, 25))
        self.assertIsNone(declared.plain_sum(indir("messy.xlsx"), 12345.67))


def text_pdf(path, runs):
    """A one-page PDF (Helvetica 10pt) with text runs [(x, y, text)] placed where given: no library needed."""
    body = "BT /F1 10 Tf " + " ".join(f"1 0 0 1 {x} {y} Tm ({t}) Tj" for x, y, t in runs) + " ET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
            "/Resources << /Font << /F1 5 0 R >> >> >>",
            f"<< /Length {len(body)} >>\nstream\n{body}\nendstream",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offs).encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    pathlib.Path(path).write_bytes(out)


def split_figure_pdf():
    """A results page where "393276" is drawn as "393" and "276" 2pt apart: pdftotext reads "393 276", pdfplumber
    reads "393276" (point 5: a true quote copied from pdfplumber was "not in the PDF")."""
    d = pathlib.Path(tempfile.mkdtemp())
    lines = [(50, 800 - 14 * i, f"Line {i} of the statement with enough words to read as a text page {i * 1111}")
             for i in range(10)]
    text_pdf(d / "results.pdf", lines + [(50, 600, "Total Income"), (120, 600, "393"), (120 + 3 * 5.56 + 2, 600, "276")])
    return d


class BothReadings(unittest.TestCase):
    """Point 5: a PDF quote is looked for in both readings the skill offers the model, pdftotext and pdfplumber."""

    def test_the_two_readings_differ_on_this_page(self):
        d = split_figure_pdf()
        tt = declared.norm_space(nums.pdf_text(d / "results.pdf"))
        pl = declared.norm_space(nums.pdf_plumber_text(d / "results.pdf"))
        self.assertIn("total income 393 276", tt)
        self.assertNotIn("total income 393276", tt)
        self.assertIn("total income 393276", pl)

    def test_a_quote_only_pdfplumber_reads_is_accepted(self):
        ok, bad = declared.verify([{"what": "Total income", "value": 393276, "quote": "Total Income 393276",
                                    "input": "results.pdf"}], split_figure_pdf())
        self.assertEqual(bad, [])
        self.assertEqual([e["value"] for e in ok], [393276.0])

    def test_a_quote_only_pdftotext_reads_is_still_accepted(self):
        ok, bad = declared.verify([{"what": "Line 3 figure", "value": 3333,
                                    "quote": "Line 3 of the statement with enough words to read as a text page 3333",
                                    "input": "results.pdf"}], split_figure_pdf())
        self.assertEqual((len(ok), bad), (1, []))

    def test_a_quote_in_neither_reading_is_rejected(self):
        ok, bad = declared.verify([{"what": "Total income", "value": 393277, "quote": "Total Income 393277",
                                    "input": "results.pdf"}], split_figure_pdf())
        self.assertEqual(ok, [])
        self.assertIn("the quote is not in results.pdf", bad[0]["why"])

    def test_pdfplumber_is_read_only_when_pdftotext_misses(self):
        d = split_figure_pdf()
        key = str(d / "results.pdf")
        declared.verify([{"what": "Line 2 figure", "value": 2222,
                          "quote": "Line 2 of the statement with enough words to read as a text page 2222",
                          "input": "results.pdf"}], d)
        self.assertNotIn(key, nums._PLUMBER_CACHE)
        declared.verify([{"what": "Total income", "value": 393276, "quote": "Total Income 393276",
                          "input": "results.pdf"}], d)
        self.assertIn(key, nums._PLUMBER_CACHE)

    def test_the_gsk_filing_as_pdfplumber_reads_it(self):
        with pdfplumber.open(str(FIX / PDF)) as pdf:
            text = pdf.pages[0].extract_text() or ""
        line = next(l for l in text.splitlines() if "393276" in l.replace(",", ""))
        ok, bad = declared.verify([{"what": "Total income", "value": 393276, "quote": line, "input": PDF}], indir(PDF))
        self.assertEqual((len(ok), bad), (1, []))


def checked(in_dir, totals):
    """Runs the xlsx checks on a small workbook with the given stated_totals.json; returns the error messages."""
    wb = Workbook()
    ws = wb.active
    ws.title = "Data"
    ws.append(["Item", "Value"])
    ws.append(["A", 1000.5])
    ws.append(["B", 2000.25])
    ws.append(["Total", "=SUM(B2:B3)"])
    out = pathlib.Path(tempfile.mkdtemp()) / "out.xlsx"
    wb.save(out)
    (out.parent / "stated_totals.json").write_text(json.dumps(totals), encoding="utf-8")
    problems = []
    xlsx_checks.check(str(out), str(in_dir), problems,
                      lambda c, m, warning=False: problems.append({"check": c, "message": m, "w": warning}))
    return [p["message"] for p in problems if p["check"] == "stated_totals" and not p["w"]]


class EmptyDeclaration(unittest.TestCase):
    """Point 6 (the small part): [] on a tabular input that holds a total is an error, not a pass."""

    def test_empty_on_a_sheet_holding_a_subtotal_is_an_error(self):
        errors = checked(indir("messy.xlsx"), [])
        hit = [m for m in errors if "stated_totals.json is empty" in m]
        self.assertEqual(len(hit), 1, errors)
        self.assertIn("2,014,058.46", hit[0])
        self.assertIn("rule 10 a0", hit[0])

    def test_empty_on_a_csv_with_no_totals_passes(self):
        self.assertEqual([m for m in checked(indir("sales.csv"), []) if "is empty" in m], [])

    def test_empty_on_a_text_input_passes(self):
        # PDF and text inputs: the plain-sum read of their columns waits for the shared table extraction.
        self.assertEqual([m for m in checked(indir(n__txt="Total revenue 3,454\n"), []) if "is empty" in m], [])

    def test_a_declared_total_clears_it(self):
        totals = [{"what": "Subtotal (first 20 orders)", "value": 2014058.46,
                   "quote": "Subtotal (first 20 orders) 2,014,058.46", "input": "messy.xlsx"}]
        self.assertEqual([m for m in checked(indir("messy.xlsx"), totals) if "is empty" in m], [])

    def test_stated_sums_finds_the_subtotal_without_reading_a_label(self):
        found = declared.stated_sums(indir("messy.xlsx"))
        self.assertIn(2014058.46, [round(f["value"], 2) for f in found])
        self.assertEqual(declared.stated_sums(indir("sales.csv")), [])


if __name__ == "__main__":
    unittest.main()
