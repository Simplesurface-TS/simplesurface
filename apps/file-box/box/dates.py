"""Dates: every date in the output lies inside the period the inputs cover, ISO dates (YYYY-MM-DD) are never read
day-first, and a date is never stored as text.

The period is taken from dated tables only (a tabular input with three or more dates), from the first day of its earliest
month to the last day of its latest month, one month of slack either side. Text inputs are not used for the period: a
filing names many dates that are not the data's. An output date that equals an input ISO date read day-first (2025-03-04
written as 3 April) and is not itself an input date is flagged."""
import datetime
from nums import as_date, tables, input_files, iso_dates, text_dates, WHOLE_DATE, input_text


def input_dates(in_dir):
    period, iso_true, iso_swapped, every = [], set(), set(), set()
    for p in input_files(in_dir):
        ext = p.suffix.lower()
        if ext in (".csv", ".tsv", ".xlsx", ".xlsm"):
            try:
                tabs = tables(p)
            except Exception:
                continue
            for _, rows in tabs:
                found = []
                for row in rows:
                    for v in row:
                        d = as_date(v)
                        if d:
                            found.append(d)
                        elif isinstance(v, str) and WHOLE_DATE.match(v):
                            for t, s in iso_dates(v):
                                iso_true.add(t)
                                if s:
                                    iso_swapped.add(s)
                            found += text_dates(v)
                every.update(found)
                if len(found) >= 3:
                    period += found
        elif ext in (".txt", ".md", ".json", ".html", ".pdf"):
            text = input_text(p) or ""
            for t, s in iso_dates(text):
                iso_true.add(t)
                if s:
                    iso_swapped.add(s)
            every.update(text_dates(text))
    return period, iso_true, iso_swapped, every


def month_start(d):
    return d.replace(day=1)


def bounds(dates):
    lo, hi = min(dates), max(dates)
    lo = month_start(month_start(lo) - datetime.timedelta(days=1))
    nxt = (month_start(hi) + datetime.timedelta(days=32)).replace(day=1)
    hi = (nxt + datetime.timedelta(days=32)).replace(day=1) - datetime.timedelta(days=1)
    return lo, hi


def check(wb_f, in_dir, add):
    period, iso_true, iso_swapped, every = input_dates(in_dir)
    span = bounds(period) if period else None
    outside, day_first, as_text, checked = [], [], [], 0
    for ws in wb_f.worksheets:
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                if c.data_type == "f":
                    continue
                d = as_date(v)
                if d is None:
                    if isinstance(v, str) and WHOLE_DATE.match(v) and len(text_dates(v)) == 1:
                        as_text.append(f"{ws.title}!{c.coordinate}")
                    continue
                checked += 1
                where = f"{ws.title}!{c.coordinate}"
                if d in iso_swapped and d not in iso_true and d not in every:
                    day_first.append((where, d))
                elif span and not (span[0] <= d <= span[1]):
                    outside.append((where, d))
    if day_first:
        shown = ", ".join(f"{w} {d.isoformat()}" for w, d in day_first[:10])
        add("dates", f"{len(day_first)} date(s) look like ISO dates (YYYY-MM-DD) read day-first: {shown}. "
                     f"In YYYY-MM-DD the month comes second; parse those with the format %Y-%m-%d.")
    if outside:
        # A warning: "the period the inputs cover" is code's estimate from their dated tables, not a fact.
        shown = ", ".join(f"{w} {d.isoformat()}" for w, d in outside[:10])
        add("dates", f"{len(outside)} date(s) fall outside the dates in the inputs' tables ({span[0].isoformat()} to "
                     f"{span[1].isoformat()}): {shown}. If one was misread (day/month order, two-digit years), fix it; "
                     f"if it is meant, leave it.", warning=True)
    if as_text:
        add("dates", f"{len(as_text)} date(s) are stored as text: {', '.join(as_text[:10])}. Write real dates with a date format.")
    return {"checked": checked, "period": [span[0].isoformat(), span[1].isoformat()] if span else None,
            "day_first": len(day_first), "outside": len(outside), "as_text": len(as_text)}
