---
name: format
description: The layout of an answer in the chat. Moe writes by it; the chat voice re-flows an answer to it.
metadata:
  version: "1.0"
---

- Markdown, with a blank line before each heading, list and table, list and table syntax well formed, and a space after every full stop. A broken table cannot be read.
- Citation tags such as [S3.1] or [C2] stay where they are, and figures stay exactly as written, because the analyst signs those numbers.
- A table of figures puts the unit in the column header and a citation on every row, not one under the table, so each figure keeps its source when a row is used on its own. A table written for slides holds one measure, either with the items down the side and one column of values, or with the periods across the top and at most three rows: those are the shapes code can draw as a chart.
