---
name: block-table
description: Table comparing 2-8 items on 2-6 attributes: figures, short text, High/Medium/Low ratings or up/down/flat trends. Use when several attributes matter together; one measure alone belongs in a chart.
metadata:
  level: "block"
  block: "table"
  version: "1.0"
---

# Table: several attributes side by side

## When it earns the slide

The reader must compare items on more than one attribute: size and growth, share and rating, one forecast
under several scopes.

## Data

- "columns": 2-6 headers of at most 3 words, one per cell. "rows": 2-8, each a label of at most 6 words with
  one cell per column.
- A cell is a ref, {"text": up to 6 words}, {"rating": "High"|"Medium"|"Low"} or {"trend": "up"|"down"|"flat"}.
- Text cells hold words only, never figures. A cell the section leaves empty is {"text": "—"}; never fill it.
- At most half the cells are empty. A table mostly of "—" is not drawn: use points.
- A table with no ref holds words from the section in its cells, never marks: no High/Medium/Low, yes/no,
  ticks or "Listed". A grid of marks is not drawn: use points.
- Ratings only beside figures and only where the section rates ("concentration is medium"). Never turn
  figures into ratings, and never rate what the section only mentions.
- Cut to 8 rows; the rest stays in the notes. If a section table fits as it is, write "from_table": "t1".

## Focus

"focus_row": the row label the headline is about. None when the headline is about a pattern across rows.

## Headlines that work

- "Gujarat pairs the lowest power tariff with the fastest approvals"
- "Only the premium tier grows in every region"
- "Rajasthan leads on installed solar and on the pipeline"

## Takeaways that work

What the pattern across rows means, the exception, and a caveat on sources or periods.

## Don't

- One measure across items: bar_ranked. One measure over time: column.
- More than 8 rows or 6 columns: cut, or split by one clear idea.

## Example

{"type":"table","title":"States compared","columns":["Power tariff","Approval time","Pipeline"],"rows":[{"label":"Gujarat","cells":[{"ref":"n4"},{"text":"Under a month"},{"trend":"up"}]}],"focus_row":"Gujarat"}
