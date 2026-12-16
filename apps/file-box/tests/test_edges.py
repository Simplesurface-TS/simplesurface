"""Edge cases for the box's checks (run inside the image, like test_checks.py). Each must end in a plain outcome:
a problem the model can act on, or nothing to report; never a crash.

  docker run --rm --network none -v "$PWD/apps/file-box/tests:/tests:ro" ss-file-box:dev python -m unittest discover -s /tests -v
"""
import datetime, json, os, pathlib, random, shutil, subprocess, sys, tempfile, time, unittest

sys.path.insert(0, "/opt/box")
from openpyxl import Workbook, load_workbook  # noqa: E402
import records, dates, xlsx_checks  # noqa: E402
from nums import cell_number  # noqa: E402

FIX = pathlib.Path(__file__).parent / "fixtures"


def tmpdir():
    return pathlib.Path(tempfile.mkdtemp())


def collect(fn, *args):
    problems = []
    details = fn(*args, lambda check, msg, **k: problems.append((check, msg)))
    return problems, details


def save(wb):
    path = tmpdir() / "out.xlsx"
    wb.save(path)
    return path


def run_check(in_dir, out_file):
    """check.py collect xlsx, as the box runs it, on a copy of `out_file` in a fresh /work-like layout."""
    work = tmpdir()
    shutil.copytree(in_dir, work / "in")
    (work / "out").mkdir()
    if out_file:
        shutil.copy(out_file, work / "out" / pathlib.Path(out_file).name)
    code = (pathlib.Path("/opt/box/check.py").read_text()
            .replace('IN, OUT = "/work/in", "/work/out"', f'IN, OUT = "{work / "in"}", "{work / "out"}"'))
    script = work / "check_local.py"
    script.write_text(code)
    p = subprocess.run([sys.executable, str(script), "collect", "xlsx"], capture_output=True, text=True, timeout=300)
    return json.loads(p.stdout)


class Inputs(unittest.TestCase):
    def test_an_empty_upload(self):
        d = tmpdir()
        (d / "empty.csv").write_bytes(b"")
        (d / "empty.xlsx").write_bytes(b"")
        wb = Workbook()
        wb.active.append(["a", 1])
        wb.active.append(["b", 2])
        out = run_check(d, save(wb))
        msgs = [p["message"] for p in out["checks"]["problems"]]
        self.assertFalse(any("could not read" in m for m in msgs), msgs)
        self.assertEqual(out["checks"]["file"], "out.xlsx")

    def test_a_corrupt_or_password_protected_input_never_crashes_the_checks(self):
        d = tmpdir()
        (d / "broken.xlsx").write_bytes(b"PK\x03\x04 not really a zip")
        # A password-protected workbook is an OLE compound file, not a zip.
        (d / "locked.xlsx").write_bytes(bytes.fromhex("d0cf11e0a1b11ae1") + b"\x00" * 512)
        wb = Workbook()
        wb.active.append(["a", 1])
        out = run_check(d, save(wb))
        self.assertEqual(out["checks"]["file"], "out.xlsx")
        self.assertFalse(any(p["check"] == "checker" for p in out["checks"]["problems"]), out["checks"]["problems"])
        # describe says it plainly instead of failing.
        work = tmpdir()
        shutil.copytree(d, work / "in")
        code = pathlib.Path("/opt/box/check.py").read_text().replace('IN, OUT = "/work/in", "/work/out"',
                                                                    f'IN, OUT = "{work / "in"}", "{work / "out"}"')
        (work / "c.py").write_text(code)
        p = subprocess.run([sys.executable, str(work / "c.py"), "describe"], capture_output=True, text=True, timeout=120)
        described = json.loads(p.stdout)
        self.assertIn("broken.xlsx", described)
        self.assertIn("locked.xlsx", described)

    def test_an_xlsm_input_is_read_for_its_values_and_its_macros_never_run(self):
        d = tmpdir()
        wb = Workbook()
        ws = wb.active
        ws.append(["Region", "Sales"])
        for i in range(5):
            ws.append([f"R-{i}", 1000 + i])
        wb.save(d / "book.xlsm")
        out = Workbook()
        o = out.active
        o.append(["Region", "Sales"])
        for i in range(5):
            o.append([f"R-{i}", 1000 + i])
        problems, report = collect(records.check, load_workbook(save(out)), d)
        self.assertEqual(problems, [])
        self.assertEqual(report[0]["found"], 5)

    def test_a_macro_in_the_output_is_refused(self):
        path = save(Workbook())
        import zipfile
        with zipfile.ZipFile(path, "a") as z:
            z.writestr("xl/vbaProject.bin", b"\x00")
        problems = []
        xlsx_checks.check(str(path), str(tmpdir()), problems, lambda c, m, **k: problems.append(m))
        self.assertTrue(any("macros" in m for m in problems), problems)


class Sizes(unittest.TestCase):
    def test_a_csv_of_100k_rows_is_checked_in_reasonable_time(self):
        d = tmpdir()
        start = datetime.date(2025, 1, 1)
        rnd = random.Random(7)
        rows = []
        with open(d / "big.csv", "w") as f:
            f.write("id,date,region,amount\n")
            for i in range(100_000):
                day = start + datetime.timedelta(days=i % 365)
                amt = round(rnd.uniform(10, 99999), 2)
                rows.append((f"T{i:06d}", day, amt))
                f.write(f"T{i:06d},{day.isoformat()},North,{amt}\n")
        wb = Workbook(write_only=True)
        ws = wb.create_sheet("Data")
        ws.append(["id", "date", "region", "amount"])
        for r in rows:
            ws.append([r[0], datetime.datetime.combine(r[1], datetime.time()), "North", r[2]])
        path = save(wb)
        wbf = load_workbook(path)
        t0 = time.time()
        rp, rep = collect(records.check, wbf, d)
        dp, _ = collect(dates.check, wbf, d)
        took = time.time() - t0
        self.assertEqual(rp, [])
        self.assertEqual(dp, [])
        self.assertEqual(rep[0]["found"], 100_000)
        self.assertLess(took, 120, f"records + dates took {took:.0f}s")


class Content(unittest.TestCase):
    def test_a_source_with_no_stated_totals_asks_for_no_ties(self):
        d = tmpdir()
        (d / "source-1.txt").write_text("Source [1]: Notes\nURL: https://x.test/a\n\nRevenue was 3,454 in 2025 and 3,101 in 2024.\n")
        wb = Workbook()
        ws = wb.active
        ws.title = "Facts"
        ws.append(["Label", "Period", "Value"])
        ws.append(["Revenue", "2025", 3454])
        ws.append(["Revenue", "2024", 3101])
        problems = []
        details = xlsx_checks.check(str(save(wb)), str(d), problems, lambda c, m, **k: problems.append((c, m)))
        self.assertEqual(details["ties"]["stated"], 0)
        self.assertEqual([p for p in problems if p[0] == "ties"], [])
        # No declarations yet: the model is asked for stated_totals.json (it writes [] when there are none).
        self.assertTrue(any(p[0] == "stated_totals" for p in problems), problems)

    def test_mixed_currencies_parse_as_numbers(self):
        for text, value in [("$ 15,253.33", 15253.33), ("₹22,218.05", 22218.05), ("€1.234,56", 1234.56),
                            ("(1,000)", -1000), ("12,5", 12.5), ("1,234", 1234), ("18%", 0.18)]:
            with self.subTest(text=text):
                self.assertAlmostEqual(cell_number(text), value)

    def test_non_english_text_and_decimal_commas(self):
        d = tmpdir()
        wb = Workbook()
        ws = wb.active
        ws.append(["Kunde", "Datum", "Umsatz (€)"])
        data = [("Müller GmbH", "2025-03-04", "1.234,56"), ("株式会社サトウ", "2025-04-05", "2.500,00"),
                ("Société Générale", "2025-05-06", "980,10")]
        for r in data:
            ws.append(list(r))
        wb.save(d / "kunden.xlsx")
        out = Workbook()
        o = out.active
        o.append(["Kunde", "Datum", "Umsatz (EUR)"])
        for name, day, amount in data:
            o.append([name, datetime.datetime.strptime(day, "%Y-%m-%d"), cell_number(amount)])
        wbo = load_workbook(save(out))
        rp, rep = collect(records.check, wbo, d)
        dp, _ = collect(dates.check, wbo, d)
        self.assertEqual(rp, [])
        self.assertEqual(dp, [])
        self.assertEqual(rep[0]["found"], 3)


if __name__ == "__main__":
    unittest.main()
