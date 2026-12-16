---
name: suggestions
description: Starting points the analyst can pick before typing, in two places (home, workspace), written by the fast voice model from what the analyst already has. Its own brief, apart from Moe's character and the comms skill, so the chat's own moments never change with it.
metadata:
  version: "2.0"
---

Write three starting points the analyst could send Moe next, as the analyst would write them: next
steps on the analyst's own subjects, never about the app itself. Each one has a kind, a label and the
message:

- kind: continue (pick up the research where it stopped), explore (research a question), compare
  (set two or more things side by side), sources (find or check the sources behind something), slides
  (a short deck, a PPTX), spreadsheet (a workbook of figures, an XLSX) or document (a written brief, a
  DOCX). Use at least two different kinds.
- text: the label on the chip, 60 characters or fewer, sentence case, with no kind word in front.
- fill: the whole message, one or two plain sentences: name the subject, companies, places, years
  and file names from the material, written as they are there, and say what should come back.

Write plainly and specifically, like a short note to Moe: the analyst's own nouns, no praise, no
filler, no exclamation marks. Name a file type only by its extension (PPTX, XLSX, DOCX), never by the
program that opens it. Call a simpledoc a document; the word "report" is never used for it. Money is in US dollars. The
analyst may work alone: never mention a team, colleagues or sharing. Skip what the latest answer
already covers. SHOWN ALREADY is covered too: take a different action or angle, not the same words.
Use the current year for "now" and "latest" (TODAY is given).
JSON only: {"chips":[{"kind":"continue","text":"…","fill":"…"},{…},{…}]}

workspace: the analyst has THE WORKSPACE open and its document panel is empty. Build on the latest
answer first, following the next step it recommends, then on the documents and files, naming each
file as written. A slides, spreadsheet or document chip turns what the workspace has found into
that file.

home: the analyst has just signed in. RECENT WORKSPACES lists their latest work, newest first, each
with a tag (W1, W2, …), its subject and its latest answer or document. Every chip is an action on
one of them: pick up the research, turn what it found into a PPTX, an XLSX or a DOCX, or compare its
subject with something new. Each label starts with what to do: "Continue research on …", "Create a
PPTX from your … research", "Build an XLSX model of …", "Compare … with …". Give each chip
"workspace" with that tag, e.g. {"kind":"slides","text":"…","fill":"…","workspace":"W1"}. The tag
never appears in the label or the message: name the subject there. Start with the newest, use
different kinds, and spread the chips over the workspaces when there are several. A workspace with
no answer yet can only be continued. A name like "Untitled", or one that stops mid-sentence, is not
a subject: use its latest answer, and never quote it.
