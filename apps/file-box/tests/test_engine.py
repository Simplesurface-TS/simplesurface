"""The sheets engine in the box (box/engine.py + engine_values.mjs, phase 0 of simplesheets): IronCalc's values for every
formula cell, its private copy, and the comparison with LibreOffice. The engine needs node and @ironcalc/nodejs, which
the image has; LibreOffice is not needed (the comparison is fed an openpyxl workbook).

  docker run --rm --network none -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest discover -s /tests -v
  NODE_PATH=<a node_modules holding @ironcalc/nodejs> python -m unittest tests.test_engine   (from apps/file-box)

engine-model-openpyxl.xlsx is the model Moe's skill builds (packages/sheets-engine/src/__tests__/fixtures, made by
make_fixtures.py): openpyxl, so every formula has an empty value, a note linked by an absolute path, a dropdown."""
import pathlib, sys, tempfile, unittest, zipfile

sys.path.insert(0, "/opt/box")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "box"))
from openpyxl import Workbook  # noqa: E402
import engine  # noqa: E402

FIX = pathlib.Path(__file__).parent / "fixtures"
MODEL = FIX / "engine-model-openpyxl.xlsx"


class EngineValues(unittest.TestCase):
    def test_every_formula_gets_excels_value(self):
        got = engine.values(str(MODEL))
        self.assertTrue(got["ok"], got)
        # Excel's own values for this model (study spike, 02-excel-groundtruth.json).
        self.assertEqual(got["values"]["Model"]["B9"], 269578.125)
        self.assertEqual(got["values"]["Model"]["D9"], 305762.24882812495)
        self.assertEqual(got["values"]["Model"]["B10"], 4258968.28125)
        self.assertEqual(got["values"]["Ties"], {"B2": 1250000, "C2": 1250000, "D2": 0})
        self.assertEqual(got["values"]["Model"]["B12"], "profit")
        self.assertIs(got["values"]["Model"]["C12"], True)
        self.assertEqual(got["formulas"], 31)
        self.assertIn("notes links dropped (1)", got["normalised"])

    def test_the_private_copy_unlinks_notes_and_adds_styles_only_in_the_copy(self):
        tmp = pathlib.Path(tempfile.mkdtemp())
        no_styles = tmp / "no-styles.xlsx"
        with zipfile.ZipFile(MODEL) as z, zipfile.ZipFile(no_styles, "w") as out:
            for n in z.namelist():
                if n != "xl/styles.xml":
                    out.writestr(n, z.read(n))
        before = no_styles.read_bytes()
        changes = engine.private_copy(str(no_styles), str(tmp / "copy.xlsx"))
        self.assertEqual(changes, ["notes links dropped (1)", "styles part added"])
        self.assertEqual(no_styles.read_bytes(), before)
        with zipfile.ZipFile(tmp / "copy.xlsx") as z:
            self.assertIn("xl/styles.xml", z.namelist())
            self.assertNotIn(b"relationships/comments", z.read("xl/worksheets/_rels/sheet1.xml.rels"))
        self.assertTrue(engine.values(str(no_styles))["ok"])

    def test_formulas_with_no_value_at_all_are_computed(self):
        # The Ties rows code writes carry no <v>; the engine warns about each on stdout, which must not spoil its output.
        tmp = pathlib.Path(tempfile.mkdtemp()) / "no-values.xlsx"
        with zipfile.ZipFile(MODEL) as z, zipfile.ZipFile(tmp, "w") as out:
            for n in z.namelist():
                b = z.read(n)
                out.writestr(n, b.replace(b"<v></v>", b"") if n.startswith("xl/worksheets/sheet") else b)
        got = engine.values(str(tmp))
        self.assertTrue(got["ok"], got)
        self.assertEqual(got["values"]["Model"]["B9"], 269578.125)

    def test_a_file_the_engine_cannot_open_is_a_reason_not_an_exception(self):
        bad = pathlib.Path(tempfile.mkdtemp()) / "bad.xlsx"
        bad.write_bytes(b"PK\x03\x04 not really a workbook")
        got = engine.values(str(bad))
        self.assertFalse(got["ok"])
        self.assertTrue(got["why"])


TIES_BY_CODE = FIX / "engine-ties-by-code.xlsx"
# The declarations engine-ties-by-code.xlsx was made from (packages/sheets-engine writeTies, then computeValues and
# stampValues, on model-openpyxl.xlsx): one tie, one with no "cell" (Source only), one can't-tie.
TIES_DECLARED = [
    {"what": "Base revenue FY2025", "value": 1250000, "unit": "USD", "period": "FY2025", "quote": "Revenue 1,250,000",
     "input": "source-1.txt", "cell": "'Model'!B11"},
    {"what": "Opex FY2025", "value": 387500, "unit": "USD", "period": "FY2025", "quote": "Opex 387,500",
     "input": "source-1.txt"},
    {"what": "Total income FY2025", "value": 1637500, "unit": "USD", "period": "FY2025",
     "quote": "Total income 1,637,500", "input": "source-1.txt", "cant_tie": "the source gives no parts for it"},
]


class TiesWrittenByCode(unittest.TestCase):
    """The checker on a Ties sheet the API wrote: what LibreOffice would give is the stamped values (data_only)."""

    def setUp(self):
        import json
        self.in_dir = pathlib.Path(tempfile.mkdtemp())
        (self.in_dir / "source-1.txt").write_text(
            "Source [1]: Company annual report 2025\n\nRevenue 1,250,000\nOpex 387,500\nTotal income 1,637,500\n")
        self.out_dir = pathlib.Path(tempfile.mkdtemp())
        (self.out_dir / "stated_totals.json").write_text(json.dumps(TIES_DECLARED))
        from openpyxl import load_workbook
        self.wb_f = load_workbook(TIES_BY_CODE)
        self.wb_v = load_workbook(TIES_BY_CODE, data_only=True)

    def test_the_declarations_with_cell_and_cant_tie_are_accepted(self):
        import declared
        entries, why = declared.load(self.out_dir)
        self.assertIsNone(why)
        accepted, rejected = declared.verify(entries, self.in_dir)
        self.assertEqual(rejected, [])
        self.assertEqual(len(accepted), 3)

    def test_the_ties_check_passes_the_rows_code_wrote(self):
        import xlsx_checks
        t = xlsx_checks.ties(self.wb_f, self.wb_v, self.in_dir, self.out_dir)
        self.assertTrue(t["sheet"])
        self.assertEqual(t["declared"], 3)
        self.assertEqual(t["rows"], 1)
        self.assertEqual(t["broken"], [])
        self.assertEqual(t["untied"], [])  # the no-cell total stands in Source; the API tells the model what is missing
        self.assertEqual([c["what"] for c in t["cant_tie"]], ["Total income FY2025"])

    def test_nothing_on_the_ties_sheet_is_untraced_or_a_number_stored_as_text(self):
        import xlsx_checks
        from nums import cell_number
        tr = xlsx_checks.trace(self.wb_f, self.in_dir)
        self.assertEqual([u for u in tr["untraced"] if u["sheet"] == "Ties"], [])
        ws = self.wb_f["Ties"]
        as_text = [c.coordinate for row in ws.iter_rows() for c in row
                   if isinstance(c.value, str) and not c.value.startswith("=")
                   and cell_number(c.value) is not None and not xlsx_checks.YEARLIKE.match(c.value)]
        self.assertEqual(as_text, [])


class Compare(unittest.TestCase):
    def test_same_values_agree_and_different_ones_are_listed(self):
        wb = Workbook()
        ws = wb.active
        ws.title = "Model"
        ws["B2"], ws["B3"], ws["B4"], ws["B5"], ws["B6"] = 269578.125, "profit", True, "#N/A", None
        engine_values = {"Model": {"B2": 269578.12500000003, "B3": "profit", "B4": True, "B5": {"error": "#N/A"},
                                   "B6": ""}}
        self.assertEqual(engine.compare(engine_values, wb), {"cells": [], "more": False})
        engine_values["Model"]["B2"] = 269579
        engine_values["Model"]["B4"] = 1
        got = engine.compare(engine_values, wb)
        self.assertEqual([c["cell"] for c in got["cells"]], ["Model!B2", "Model!B4"])
        self.assertFalse(got["more"])


if __name__ == "__main__":
    unittest.main()
