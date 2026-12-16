---
name: theme
description: The slide theme. The colours and the font every slide is drawn in, as one JSON block code reads and uses as written. Not sent to a model.
metadata:
  level: "theme"
  version: "1.0"
---

# Slide theme

Code reads the JSON block under **Theme** below and draws every slide, chart and table with it: the screen preview,
the bench's sample deck and the PPTX file. Nothing checks it. What you write here is what analysts get, so follow the
guidance and look at the sample deck before you publish.

## How to change it

1. Edit the values in the JSON block. Keep every field and the block's shape; change values only.
2. Save it as a draft on the bench (Build, then this key: `skill:design/theme/SKILL.md`).
3. Open **Tests & evals** and look at **Sample deck: draft vs live**. It lays out the same slides with the live theme
   and with your draft, side by side. Read every slide: the headline, the takeaways, a chart, a table, the ratings.
4. Publish when the draft side reads well. Versions rolls it back.

## Guidance

**Readable text.** Every text colour must read clearly on the colour behind it. Aim for a contrast ratio of at least
4.5:1 for body text and labels, and 3:1 for headlines.

- `ink`, `inkMuted`, `titleInk`, `eyebrowInk`, `tableHeadInk` sit on `paper` (and on `tint` in the takeaway panel):
  dark on light.
- `bandInk` sits on `band` (the cover's dark panels and the section openers): light on dark.
- Each `rating` level's `fg` sits on its own `bg`.
- `inkFaint` is for footers and sources only: it may be lighter, but it must still be legible.

**Series colours apart.** `series` colours the bars, lines and slices in order (the first is the lead series). Keep
neighbours clearly different in both hue and lightness, so a chart still reads in grey print or for a colour-blind
reader. Six colours; a chart with more series reuses them in order. `forecast` marks forecast values beside the
actuals, so it should look like a lighter cousin of the first series. `grey` is for marks that are not the focus.

**Rules and lines.** `rule`, `gridline`, `tableRule` are quiet structure: light enough not to compete with the data.
`tableHeadRule` underlines a table's header.

**Fonts: use one of these.** `font` must be a font that common office apps and the OnlyOffice editor both have, so
the PPTX looks the same wherever it opens, and one code has character widths for, so text is fitted to its box:

- `Arial` (today's)
- `Calibri`
- `Georgia`
- `Times New Roman`

A font outside this list is still written into the file, but text is fitted with Arial's widths, so lines may run
long or short, and the analyst's machine may substitute another font. The sample deck shows the result.

**Colours.** Write each colour as `#RRGGBB`.

## What each field colours

| Field           | What it colours                                              |
| --------------- | ------------------------------------------------------------ |
| `paper`         | The slide's background                                       |
| `ink`           | Body text, takeaways, chart values                           |
| `inkMuted`      | Secondary text, axis labels, legends                         |
| `inkFaint`      | Footers and source lines                                     |
| `rule`          | Thin rules (the footer rule, axis lines)                     |
| `gridline`      | Chart gridlines                                              |
| `titleInk`      | Headlines                                                    |
| `eyebrowInk`    | The small caps line above a headline                         |
| `accent`        | Highlights: the focus bar, markers, the so-what strip's edge |
| `band`          | The cover's dark panels and section openers                  |
| `bandInk`       | Text on the band                                             |
| `tint`          | The takeaway panel and the so-what strip                     |
| `grey`          | Marks that are not the focus                                 |
| `series`        | Chart series, in order (six)                                 |
| `forecast`      | Forecast values beside actuals                               |
| `rating`        | Low, Medium, High cells: `bg` fill, `fg` text, `mark` dot    |
| `tableRule`     | Table row rules                                              |
| `tableHeadRule` | The rule under a table's header                              |
| `tableHeadInk`  | Table header text                                            |
| `font`          | Every text on the slide, and native chart text               |
| `slides`        | The HTML deck's own colours; the .pptx deck ignores them     |

`slides` holds the HTML deck's (simpleslides) light and dark ground colours: ground, panel, tint, title, ink, body,
muted, faint, accent, accentInk (accent text under 24px), highlight, bad (a status chip's "constraint" or "high"),
rule, grid, the chart series, and each `dark…` twin for the dark ground. A colour left out keeps its default.

## Theme

```json
{
  "paper": "#FFFFFF",
  "ink": "#1A2233",
  "inkMuted": "#5B6576",
  "inkFaint": "#7B8494",
  "rule": "#D5DAE2",
  "gridline": "#E8EBF0",
  "titleInk": "#14264A",
  "eyebrowInk": "#15766E",
  "accent": "#1F9A90",
  "band": "#14264A",
  "bandInk": "#FFFFFF",
  "tint": "#EDF6F5",
  "grey": "#B7BFCA",
  "series": ["#1F9A90", "#2A5B9A", "#C6861D", "#8A63B0", "#D46A55", "#7E8A99"],
  "darkSeries": ["#3877C9", "#E3A53F", "#8A63B0", "#D46A55", "#7E8A99"],
  "forecast": "#A9DAD5",
  "rating": {
    "Low": { "bg": "#F7E6E0", "fg": "#5A2A1E", "mark": "#EDB8A6" },
    "Medium": { "bg": "#E8A48D", "fg": "#3D1A10", "mark": "#DA7D5F" },
    "High": { "bg": "#B6452C", "fg": "#FFFFFF", "mark": "#B6452C" }
  },
  "tableRule": "#E3E7ED",
  "tableHeadRule": "#14264A",
  "tableHeadInk": "#14264A",
  "font": "Arial",
  "slides": {
    "ground": "#FFFFFF",
    "panel": "#F2F5F9",
    "tint": "#E6F4F2",
    "title": "#14264A",
    "ink": "#0F1B33",
    "body": "#2B3547",
    "muted": "#5B6576",
    "faint": "#6E7787",
    "accent": "#1F9A90",
    "accentInk": "#11766D",
    "highlight": "#F5B83D",
    "bad": "#C8423B",
    "rule": "#D5DAE2",
    "grid": "#E8EBF0",
    "seriesLead": "#1F9A90",
    "seriesContext": "#B7BFCA",
    "seriesTrack": "#E8EBF0",
    "series2": "#2A5B9A",
    "series3": "#E3A53F",
    "darkGround": "#0B1730",
    "darkGroundTo": "#14264A",
    "darkPanel": "#1A2D52",
    "darkTitle": "#FFFFFF",
    "darkBody": "#C8D2E2",
    "darkMuted": "#93A3BF",
    "darkFaint": "#8E9CB8",
    "darkAccent": "#3FC7B9",
    "darkRule": "#2C4068",
    "darkSeriesLead": "#3FC7B9",
    "darkSeriesContext": "#4A5F86",
    "darkSeriesTrack": "#1A2D52"
  }
}
```
