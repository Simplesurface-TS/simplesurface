# Product overview

## Purpose

Simplesurface is a content-creation engine for consultants, analysts, and business researchers. It helps them create information-dense PowerPoint, Excel, and Word deliverables with AI while preserving control, review, authorship, and defensible claims.

It does not replace analyst insight or judgement. It reduces mechanical work around research, drafting, structuring, and presentation so people can spend more time on work that needs expertise.

## Audiences and outcomes

- **Consultants** shape a defensible story from client context, research, and analysis.
- **Analysts** turn evidence and models into reports, workbooks, and presentations.
- **Business researchers** gather, assess, and communicate findings without losing editorial control.

Simplesurface should help people move faster from a brief to an editable draft; create structured work in familiar formats; inspect, revise, accept, or reject AI-assisted work; and use existing documents, templates, and workspace material without rebuilding context by hand.

Typical outputs include market-research reports, equity research, whitepapers, advisories, and consulting-standard decks.

## Core vocabulary

| Term              | Meaning                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| Workspace         | Authenticated area containing documents, canvas work, and relevant context.                        |
| Document          | Readable or editable work item, including reports, workbooks, presentations, and `simple.doc`.     |
| Active document   | Document currently open for reading or editing.                                                    |
| Moe               | Simplesurface's assistant for understanding intent and supporting work.                            |
| Canvas            | Visual surface for arranging and refining content.                                                 |
| `simple.doc`      | Native editable document format for structured drafting.                                           |
| Run result        | What a Moe run produces; the analyst sends it to the canvas or an open `simple.doc`, or copies it. |
| Template          | Reusable starting structure, style, or content pattern.                                            |
| Final deliverable | Reviewable external output, such as Word, Excel, or PowerPoint.                                    |

## Product direction

The workspace opens with Moe beside the active document. Moe supports research, drafting, analysis, review, templates
and visual assets, and every Moe run happens in its chat thread. The analyst decides what enters a document or canvas
and when it is ready to publish. Creating a document always runs research, then a published `simple.doc`, then the
deliverable (Excel may skip the `simple.doc`).

The reasons behind these choices are in the [North Star](NORTH_STAR.md).

## Released behaviour

V3 already has workspace, document, canvas, and Moe surfaces. Individual operations vary by deployment and must be represented in product UI.

## Open decisions

- Which source and claim-review signals must appear in final-deliverable flows?
- Which formats support native editing versus reading, commenting, analysis, import, or export at each release?
- How should product copy distinguish an AI suggestion, generated draft, and analyst-authored content?
