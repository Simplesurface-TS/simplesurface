# Builds the test workbooks the way Moe's xlsx skill builds a model today (study 17 Nov, spike make_fixture.py): Inputs
# (sourced figures and assumptions), Scenarios with a switch (a data-validation dropdown), Model with cross-sheet
# formulas and defined names, a note on an input, a native chart, Facts, Sources. Two writers the skill allows:
#   model-openpyxl.xlsx      openpyxl 3.1.5: formulas with an empty <v></v>, fullCalcOnLoad, notes by absolute path
#   model-xlsxwriter.xlsx    xlsxwriter: formulas with a fake <v>0</v>, fullCalcOnLoad
# Each also comes as *-ties.xlsx with the model's own Ties sheet (the skill before phase 0) for the "kept" path.
# Usage (from this folder): python make_fixtures.py
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.styles import Font, PatternFill
import xlsxwriter

INPUTS = [
    ("Base revenue FY2025", 1250000, "USD", "S1: Company annual report 2025, p.42"),
    ("Market growth", 0.065, "%", "S2: IDC market tracker, Oct 2026"),
    ("Gross margin", 0.58, "%", "S1: Company annual report 2025, p.44"),
    ("Opex as % of revenue", 0.31, "%", "Assumption"),
    ("Tax rate", 0.25, "%", "S3: Statutory rate, finance act 2025"),
    ("Scenario", "Base", "", "Assumption (switch)"),
]
SCEN = [("Low", -0.03, -0.04), ("Base", 0, 0), ("High", 0.025, 0.02)]
MODEL = [
    ["Growth used", "=Growth+INDEX(Scenarios!$B$2:$B$4,MATCH(ScenarioName,Scenarios!$A$2:$A$4,0))", "=B2", "=C2"],
    ["Revenue", "=Inputs!B2*(1+B2)", "=B3*(1+C2)", "=C3*(1+D2)"],
    ["Gross margin %", "=Inputs!$B$4+INDEX(Scenarios!$C$2:$C$4,MATCH(ScenarioName,Scenarios!$A$2:$A$4,0))", "=B4", "=C4"],
    ["Gross profit", "=B3*B4", "=C3*C4", "=D3*D4"],
    ["Opex", "=B3*Inputs!$B$5", "=C3*Inputs!$B$5", "=D3*Inputs!$B$5"],
    ["EBIT", "=B5-B6", "=C5-C6", "=D5-D6"],
    ["Tax", "=MAX(0,B7*Inputs!$B$6)", "=MAX(0,C7*Inputs!$B$6)", "=MAX(0,D7*Inputs!$B$6)"],
    ["Net income", "=B7-B8", "=C7-C8", "=D7-D8"],
    ["3-yr revenue", "=SUM(B3:D3)", None, None],
    ["Base revenue check", "=Inputs!B2", None, None],
    ["Label", '=IF(B9>0,"profit","loss")', "=B9>0", None],
]
SOURCES = [("S1", "Company annual report 2025", "p.42", "Revenue 1,250,000"),
           ("S2", "IDC market tracker", "Oct 2026", "market to grow 6.5% a year"),
           ("S3", "Finance act 2025", "s.115", "corporate rate 25%")]


def openpyxl_model(out, with_ties):
    wb = Workbook()
    inp = wb.active
    inp.title = "Inputs"
    inp.append(["Input", "Value", "Unit", "Source / Assumption"])
    for r in INPUTS:
        inp.append(list(r))
    for c in ("B3", "B4", "B5", "B6"):
        inp[c].number_format = "0.0%"
    inp["B2"].number_format = "#,##0"
    for c in ("B5", "B7"):
        inp[c].fill = PatternFill("solid", fgColor="FFF2CC")
    inp["B2"].comment = Comment("Source S1: annual report 2025, p.42, 'Revenue 1,250,000'", "Moe")
    dv = DataValidation(type="list", formula1='"Low,Base,High"', allow_blank=False)
    inp.add_data_validation(dv)
    dv.add("B7")
    for c in inp[1]:
        c.font = Font(bold=True)
    sc = wb.create_sheet("Scenarios")
    sc.append(["Scenario", "Growth delta", "Margin delta"])
    for r in SCEN:
        sc.append(list(r))
    wb.defined_names["Growth"] = DefinedName("Growth", attr_text="Inputs!$B$3")
    wb.defined_names["ScenarioName"] = DefinedName("ScenarioName", attr_text="Inputs!$B$7")
    m = wb.create_sheet("Model")
    m.append(["Line", "FY2026", "FY2027", "FY2028"])
    for row in MODEL:
        m.append(row)
    ch = BarChart()
    ch.title = "Revenue"
    ch.add_data(Reference(m, min_col=2, max_col=4, min_row=3, max_row=3), from_rows=True)
    m.add_chart(ch, "F2")
    f = wb.create_sheet("Facts")
    f.append(["Fact", "Value", "Source"])
    f.append(["Revenue FY2025 (stated)", 1250000, "S1 p.42"])
    if with_ties:
        t = wb.create_sheet("Ties")
        t.append(["What", "Ours", "Source", "Difference"])
        t.append(["Base revenue", "=Inputs!B2", "=Facts!B2", "=B2-C2"])
    s = wb.create_sheet("Sources")
    s.append(["Id", "Source", "Where", "Quote"])
    for r in SOURCES:
        s.append(list(r))
    wb.save(out)


def xlsxwriter_model(out, with_ties):
    wb = xlsxwriter.Workbook(out)
    bold = wb.add_format({"bold": True})
    pct = wb.add_format({"num_format": "0.0%"})
    inp = wb.add_worksheet("Inputs")
    inp.write_row(0, 0, ["Input", "Value", "Unit", "Source / Assumption"], bold)
    for i, r in enumerate(INPUTS, start=1):
        inp.write_row(i, 0, r)
    for r in (2, 3, 4, 5):
        inp.write(r, 1, INPUTS[r - 1][1], pct)
    inp.write_comment("B2", "Source S1: annual report 2025, p.42, 'Revenue 1,250,000'")
    inp.data_validation("B7", {"validate": "list", "source": ["Low", "Base", "High"]})
    sc = wb.add_worksheet("Scenarios")
    sc.write_row(0, 0, ["Scenario", "Growth delta", "Margin delta"], bold)
    for i, r in enumerate(SCEN, start=1):
        sc.write_row(i, 0, r)
    wb.define_name("Growth", "=Inputs!$B$3")
    wb.define_name("ScenarioName", "=Inputs!$B$7")
    m = wb.add_worksheet("Model")
    m.write_row(0, 0, ["Line", "FY2026", "FY2027", "FY2028"], bold)
    for i, row in enumerate(MODEL, start=1):
        m.write(i, 0, row[0])
        for j, v in enumerate(row[1:], start=1):
            if v is not None:
                m.write_formula(i, j, v)
    ch = wb.add_chart({"type": "column"})
    ch.add_series({"name": "Revenue", "values": "=Model!$B$3:$D$3"})
    m.insert_chart("F2", ch)
    f = wb.add_worksheet("Facts")
    f.write_row(0, 0, ["Fact", "Value", "Source"], bold)
    f.write_row(1, 0, ["Revenue FY2025 (stated)", 1250000, "S1 p.42"])
    if with_ties:
        t = wb.add_worksheet("Ties")
        t.write_row(0, 0, ["What", "Ours", "Source", "Difference"], bold)
        t.write(1, 0, "Base revenue")
        t.write_formula(1, 1, "=Inputs!B2")
        t.write_formula(1, 2, "=Facts!B2")
        t.write_formula(1, 3, "=B2-C2")
    s = wb.add_worksheet("Sources")
    s.write_row(0, 0, ["Id", "Source", "Where", "Quote"], bold)
    for i, r in enumerate(SOURCES, start=1):
        s.write_row(i, 0, r)
    wb.close()


def delivery_model(out):
    """A workbook as Moe's script writes one before the delivery pass (walk 20 Nov): General numbers, a two-way date
    format, a totals row, a wide data sheet, a formula coloured as an input, the active tab on the third sheet,
    nothing frozen, no widths, no print setup."""
    from datetime import date
    wb = Workbook()
    inp = wb.active
    inp.title = "Inputs"
    inp.append(["Input", "Value", "Unit", "Notes"])
    inp.append(["Base revenue FY2025", 1250000, "USD", "Company annual report 2025, p.42"])
    inp.append(["Market growth", 0.065, "%", "IDC market tracker, Oct 2026"])
    inp.append(["Opex as % of revenue", 0.31, "%", "Assumption"])
    for c in inp[1]:
        c.font = Font(bold=True)
    m = wb.create_sheet("Model")
    m.append(["Line (USD)", "FY2026", "FY2027", "FY2028"])
    m.append(["Revenue", "=Inputs!B2*(1+Inputs!B3)", "=B2*(1+Inputs!$B$3)", "=C2*(1+Inputs!$B$3)"])
    m.append(["Opex", "=-B2*Inputs!$B$4", "=-C2*Inputs!$B$4", "=-D2*Inputs!$B$4"])
    m.append(["Total operating profit", "=SUM(B2:B3)", "=SUM(C2:C3)", "=SUM(D2:D3)"])
    m.append(["Operating margin %", "=B4/B2", "=C4/C2", "=D4/D2"])
    m["B2"].font = Font(color="0000FF")
    o = wb.create_sheet("Orders")
    o.append(["Order", "Date", "Region", "Country", "Segment", "Product", "Units", "Unit price", "Revenue",
              "Discount", "Net revenue", "Notes"])
    rows = [
        (1001, date(2025, 3, 4), "EMEA", "Sweden", "Enterprise", "Compressor GA 37", 12, 18450.5, -1200,
         "Delivered in two lots after the customer moved the site; second lot invoiced in April"),
        (1002, date(2025, 3, 18), "APAC", "India", "SMB", "Vacuum GHS 900", 3, 9120.0, 0, ""),
        (1003, date(2025, 4, 2), "AMER", "United States", "Enterprise", "Compressor GA 90", 7, 31200.0, -2500, ""),
    ]
    for i, r in enumerate(rows, start=2):
        o.append([r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], f"=G{i}*H{i}", r[8], f"=I{i}+J{i}", r[9]])
        o[f"B{i}"].number_format = "mm/dd/yyyy"
    o.append(["Total", None, None, None, None, None, "=SUM(G2:G4)", None, "=SUM(I2:I4)", "=SUM(J2:J4)",
              "=SUM(K2:K4)", None])
    wb.active = 2
    o.sheet_view.selection[0].activeCell = "D20"
    o.sheet_view.selection[0].sqref = "D20"
    wb.save(out)


if __name__ == "__main__":
    delivery_model("delivery-openpyxl.xlsx")
    openpyxl_model("model-openpyxl.xlsx", False)
    openpyxl_model("model-openpyxl-ties.xlsx", True)
    xlsxwriter_model("model-xlsxwriter.xlsx", False)
    xlsxwriter_model("model-xlsxwriter-ties.xlsx", True)
    print("wrote 4 fixtures")
