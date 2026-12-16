# Simplesurface product documentation

Simplesurface helps analysts turn research and judgement into information-dense, reviewable PowerPoint, Excel, and
Word deliverables.

This guide explains the product in clear language and keeps shipped behaviour separate from direction.

## Start here

- [North Star](NORTH_STAR.md): the _why_ behind every decision. Read it first.

## Product pages

- [Product overview](PRODUCT_OVERVIEW.md)
- [Workspace](WORKSPACE.md)
- [Documents](DOCUMENTS.md)
- [Moe](MOE.md)
- [Canvas](CANVAS.md)
- [Publishing](PUBLISHING.md)
- [Documentation standard](DOCUMENTATION_STANDARD.md)

## Status language

- **Released behaviour** is what customers can use today. In-product UI and release notes are the source of truth for
  a deployment.
- **Product direction** is intended experience, not a statement that a capability has shipped.
- **Open decisions** need resolving before final behaviour is set.

## Scope

V3, this repository, is the Simplesurface product: workspace, documents, Moe, and canvas. New capabilities are proven
first in the lab repository (internal) and then brought into V3 as replacements, not additions. The lab
currently holds the deck engine (simple.slides) and the open-model Moe. The older earlier repository
is retired and is not an integration source.

The broader `docs/` directory holds technical architecture, runbooks, delivery records and ADRs. Where an older
planning document disagrees with this folder, this folder wins.
