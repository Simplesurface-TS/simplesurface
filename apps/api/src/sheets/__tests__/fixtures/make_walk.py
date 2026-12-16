# The 17 Nov staging walk's heat pump model, rebuilt as its screenshots show it (decks/simplesheets-p0-2026-11-17), and
# the same model built right. The checks (sheets/checks.ts) must find every walk defect on the first and nothing on the
# second.
#   walk-model.xlsx   Facts with "####" in Where; Inputs with the walk's labels, a duplicate 7,374 and EHPA's
#                     projections as Moe's assumptions; three scenario blocks, no switch; C4 =B3*(1+Inputs!$B$3) and
#                     F3 =B3*C3*D3 (the year as an operand, price left out).
#   fixed-model.xlsx  a Scenario cell (1 Low, 2 Base, 3 High) driving INDEX; growth compounds from the prior year;
#                     revenue = market x share x price; inputs declared with their sources.
# Usage (from this folder): python make_walk.py
from openpyxl import Workbook
from openpyxl.styles import Font

BLUE = Font(color="0000FF")
BOLD = Font(bold=True)


def facts(wb, junk):
    ws = wb.create_sheet("Facts")
    ws.append(["Label", "Period", "Value", "Unit", "Where"])
    where = "Pump it down: why heat pump sales dropped in 2024_EHPA 2025, line 4: MARCH 2025 #### Pumpitdown" if junk \
        else "Pump it down: why heat pump sales dropped in 2024 (EHPA, 2025), line 4"
    ws.append(["European heat pump sales 2024 (19 countries)", "2024", 2.31, "million units", "European Heat Pump Association, line 28"])
    ws.append(["European heat pump sales 2023 (14 countries)", "2023", 2.8, "million units", where])
    ws.append(["Italy residential heat pump prime cost (equipment)", "2019", 7374, "EUR", "heat-pump market in Italy, an in-depth economic study"])
    for c in ws[1]:
        c.font = BOLD
    return ws


def walk():
    wb = Workbook()
    wb.remove(wb.active)
    facts(wb, junk=True)
    ws = wb.create_sheet("Inputs")
    ws.append(["Label", "Value", "Unit", "Notes"])
    rows = [
        ("Market size 2024 (million units)", "=Facts!C2", "million units", "Source: European heat pump sales 2024 (19 countries), EHPA July 2025"),
        ("Annual market growth - Low", -0.05, "fraction", "Assumption, from the analyst"),
        ("Annual market growth - Base", 0.05, "fraction", "Assumption, from the analyst"),
        ("Annual market growth - High", 0.15, "fraction", "Assumption, Moe's own, not given by the analyst"),
        ("Our share - Low", 0.005, "fraction", "Assumption, Moe's own, not given by the analyst"),
        ("Our share - Base", 0.01, "fraction", "Assumption, Moe's own, not given by the analyst"),
        ("Our share - High", 0.02, "fraction", "Assumption, Moe's own, not given by the analyst"),
        ("Price per unit - Low", 7000, "EUR", "Assumption, Moe's own, not given by the analyst"),
        ("Price per unit - Base", 7374, "EUR", "Assumption, Moe's own, not given by the analyst; based on Italy residential heat pump prime cost"),
        ("Price per unit - High", 8000, "EUR", "Assumption, Moe's own, not given by the analyst"),
        ("EHPA projection: installed by 2026", 20, "million units", "Assumption, Moe's own, not given by the analyst"),
        ("EHPA projection: installed by 2030", 60, "million units", "Assumption, Moe's own, not given by the analyst"),
        ("Italy residential heat pump prime cost (as assumption)", 7374, "EUR", "Assumption, Moe's own, not given by the analyst"),
    ]
    for r in rows:
        ws.append(list(r))
    m = wb.create_sheet("Revenue Model")
    # Three blocks side by side: (title col, year col, market, share, price, revenue) and the input rows they read.
    blocks = [("Low Scenario", 2, 3, 6, 9), ("Base Scenario", 7, 4, 7, 10), ("High Scenario", 12, 5, 8, 11)]
    for title, col, g, s, p in blocks:
        y, mk, sh, pr, rv = [chr(64 + col + i) for i in range(5)]
        m[f"{y}1"] = title
        for i, h in enumerate(["Year", "Market Size (million units)", "Our Share", "Price per Unit (EUR)", "Revenue (EUR million)"]):
            m.cell(row=2, column=col + i, value=h).font = BOLD
        for k, year in enumerate(range(2025, 2030)):
            r = 3 + k
            m[f"{y}{r}"] = year
            m[f"{mk}{r}"] = f"=Inputs!B2*(1+Inputs!$B${g})" if k == 0 else f"={y}{r - 1}*(1+Inputs!$B${g})"
            m[f"{sh}{r}"] = f"=Inputs!$B${s}"
            m[f"{pr}{r}"] = f"=Inputs!$B${p}"
            m[f"{rv}{r}"] = f"={y}{r}*{mk}{r}*{sh}{r}"
    wb.save("walk-model.xlsx")


def fixed():
    wb = Workbook()
    wb.remove(wb.active)
    facts(wb, junk=False)
    ws = wb.create_sheet("Inputs")
    ws.append(["Label", "Low", "Base", "High", "Unit"])
    ws.append(["Scenario (1 Low, 2 Base, 3 High)", 2, None, None, ""])
    ws.append(["Market size 2024", "=Facts!C2", None, None, "million units"])
    ws.append(["Annual market growth", -0.05, 0.05, 0.15, "fraction"])
    ws.append(["Our share", 0.005, 0.01, 0.02, "fraction"])
    ws.append(["Price per unit", 7000, "=Facts!C4", 8000, "EUR"])
    for c in ws[1]:
        c.font = BOLD
    m = wb.create_sheet("Model")
    m.append(["Year", "Market (million units)", "Growth", "Share", "Price (EUR)", "Revenue (EUR million)"])
    for k, year in enumerate(range(2025, 2030)):
        r = 2 + k
        m[f"A{r}"] = year
        m[f"C{r}"] = "=INDEX(Inputs!$B$4:$D$4,Inputs!$B$2)"
        m[f"B{r}"] = f"=Inputs!$B$3*(1+C{r})" if k == 0 else f"=B{r - 1}*(1+C{r})"
        m[f"D{r}"] = "=INDEX(Inputs!$B$5:$D$5,Inputs!$B$2)"
        m[f"E{r}"] = "=INDEX(Inputs!$B$6:$D$6,Inputs!$B$2)"
        m[f"F{r}"] = f"=B{r}*D{r}*E{r}"
    for c in m[1]:
        c.font = BOLD
    wb.save("fixed-model.xlsx")


walk()
fixed()
