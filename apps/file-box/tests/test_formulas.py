"""Typed numbers inside formulas (box/formulas.py, skill rule 7): no LibreOffice needed, so this runs anywhere.

  docker run --rm --network none -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest discover -s /tests -v
  python -m unittest tests.test_formulas   (from apps/file-box, with box/ on the path)"""
import pathlib, sys, unittest

sys.path.insert(0, "/opt/box")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "box"))
from openpyxl import Workbook  # noqa: E402
import formulas  # noqa: E402


class TypedNumbers(unittest.TestCase):
    def test_a_rate_in_a_formula_is_named(self):
        self.assertEqual(formulas.typed_numbers("=B2*0.08"), ["0.08"])
        self.assertEqual(formulas.typed_numbers("=SUM(A1:A5)*1.18"), ["1.18"])

    def test_obvious_constants_and_references_are_not(self):
        for f in ["=C5*(1+'Inputs'!$B$3)", "=IF(B2>0,B2*12,0)", "=B2/1000", "=B2*100", "=SUM(A1:A5)", "=B2^2"]:
            with self.subTest(f=f):
                self.assertEqual(formulas.typed_numbers(f), [])

    def test_position_arguments_of_rounding_and_lookups_are_not(self):
        self.assertEqual(formulas.typed_numbers("=ROUND(B2/3,2)"), ["3"])
        self.assertEqual(formulas.typed_numbers("=INDEX(A:A,MATCH(B1,B:B,0))"), [])

    def test_the_check_warns_once_for_the_workbook(self):
        wb = Workbook()
        ws = wb.active
        ws["A1"], ws["B1"], ws["C1"] = 10, "=A1*0.2", "=A1*Inputs!B1"
        found = []
        n = formulas.check(wb, lambda check, msg, warning=False: found.append((check, msg, warning)))
        self.assertEqual(n, 1)
        self.assertEqual(len(found), 1)
        check, msg, warning = found[0]
        self.assertEqual(check, "constants")
        self.assertTrue(warning)
        self.assertIn("Sheet!B1", msg)

    def test_a_clean_workbook_says_nothing(self):
        wb = Workbook()
        wb.active["A1"] = "=SUM(B1:B3)"
        found = []
        self.assertEqual(formulas.check(wb, lambda *a, **k: found.append(a)), 0)
        self.assertEqual(found, [])


if __name__ == "__main__":
    unittest.main()
