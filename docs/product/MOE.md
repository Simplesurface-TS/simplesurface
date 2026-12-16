# Moe

Moe is Simplesurface's assistant. Moe helps an analyst think, research, draft, analyse, and move work into the right
place, without owning the conclusion.

## One run surface

Moe can be invoked from many places: a suggestion, a document, a canvas selection, the Review control, a template.
Every one of those only composes a prompt and opens a Moe chat thread. **The run always happens in the thread**, where
the analyst can watch it, steer it, question it and troubleshoot it, with shared context. No feature runs an agent of
its own out of view.

The one deliberate exception is simple.data, a self-contained search with results in its own panel. See the
[North Star](NORTH_STAR.md).

## Models

### Product direction

Moe runs on open-source models by default (DeepSeek V4 Pro, served by Fireworks with Together as fallback), with Exa
for search and page reading. An administrator can switch the global default to a closed model; regular use is open
models only.

### Released behaviour

As of 16 September 2026, chat Moe runs on Claude, and report review runs on the open-model engine. Unifying them is
roadmap items MO-1 to MO-9.

## Role

Moe should be useful before the analyst knows the exact command to give. When a new chat opens, Moe offers one to three
general suggestions and, when confident, one or two specific to the open document or canvas. Suggestions are starting
points, not hidden automation. Moe makes scope, destination and resulting changes clear.

## Context

### Product direction

Moe understands the open document or canvas through a **bounded, change-aware scan**. Bounded means an intentional
amount of relevant material, not every file as unlimited context. Change-aware means Moe rescans only when the item has
changed since it last read it.

Moe can query documents across the workspace. Search starts as keyword search, with Moe trying several phrasings; search
by meaning (embeddings) is added only if keyword search misses. The experience states its scope and flags material that
is unavailable or stale.

### Released behaviour

Moe has partial document and canvas context and static welcome suggestions. There is no workspace-wide search yet.

## Intent routing

- Requests to **research**, **explain** or **make a list** are answered in chat.
- Requests to **create a report, document or presentation** start a creation flow: research, then a **published
  simple.doc** in the workspace, then the requested document built from that simple.doc. A simple.doc is always created
  first, except perhaps for Excel.
- A question is never permission to change a document.

## Run results

After a run, the analyst chooses where the result goes:

- **Send to canvas**, when the canvas is open
- **Send to ‹name› simple.doc**, when a simple.doc is open
- **Copy**, always

Content reaches PowerPoint, Excel and Word files through copy and paste, not by sending into them.

## Skills

### Product direction

- Read PDF, Word, PowerPoint, Excel, CSV and text.
- Natively read and write simple.docs.
- Review documents and leave findings as native comments; act on the analyst's replies in the thread.
- Create documents: presentations first (from a simple.doc, on our designs, then on firm templates).
- Extract tables from PDFs, with code checking every figure against the page text.
- Create templates from a supplied deck and use existing templates from chat.
- Create charts and images for the destinations above.

### Released behaviour

Moe reads Word and PDF. Report review works for PowerPoint decks: Moe checks each slide, posts findings as comments, and
answers replies in the comment thread. The review currently runs from a Review control in the document tab strip rather
than in a Moe thread (roadmap WX-5).

## Open decisions

- Guardrails for intent routing (roadmap OD-3).
- Confidence threshold for document-specific suggestions.
- How source, scope and change details are shown concisely.
