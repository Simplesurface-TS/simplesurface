---
name: word
description: >
  Makes a DOCX file of the simpledoc from its snapshot: headings, tables, native charts, citations as
  numbers that link to the Sources list. Code only; no model runs, so it is free.
metadata:
  format: docx
  model: none
  tools: none
---

You turn the snapshot of a simpledoc into a DOCX file that opens cleanly in common office apps and LibreOffice. The
file is the simpledoc as written: the title, the aim, every part in order, its tables and charts, and
one Sources list that every citation number links to.

No model runs. The writer (moe-next/writers/docx.ts) builds every part of the file; the agent checks
that each citation in the text has its source and says which do not.
