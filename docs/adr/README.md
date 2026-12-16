# Architecture Decision Records

This folder holds the ADRs for Blitz. An ADR captures a non-trivial
decision that affects the shape of the code, the infrastructure, or the
operational discipline — enough that a future engineer (or future-self)
needs to know _why_ we did it this way, not just _what_ we did.

The snapshot of what is running today is [`../ARCHITECTURE.md`](../ARCHITECTURE.md), not this index.

## Conventions

- Filename: `NNNN-short-title-in-kebab-case.md`, zero-padded 4 digits.
- Numbers are monotonic. Never reuse a number.
- When a decision is reversed, mark the original `superseded` and
  write a new ADR that references it.
- Template lives at `TEMPLATE.md`. Copy it; don't edit it in place.

## Current index

| #    | Title                                                                                                    | Status   |
| ---- | -------------------------------------------------------------------------------------------------------- | -------- |
| 0001 | [Canvas mutations are strict tool calls, never prose](./0001-canvas-block-as-tool-call.md)               | accepted |
| 0002 | [Pause feature work to land a foundation track before resuming M1](./0002-foundation-track-before-m1.md) | accepted |
| 0003 | [Version canvas-block data and migrate on read](./0003-block-schema-versioning.md)                       | accepted |
| 0004 | [LLMops discipline — loop control, injection defense, cost caps, evals](./0004-llmops-discipline.md)     | accepted |
| 0005 | [Two-tier authorization (app-level + workspace-level)](./0005-tenancy-and-authz.md)                      | accepted |
| 0006 | [Browser bundle budget — code-split heavy panels](./0006-browser-bundle-budget.md)                       | accepted |
| 0007 | [Product analytics via typed event catalog](./0007-product-analytics.md)                                 | accepted |
| 0008 | [Design system contract + accessibility commitment](./0008-design-system-and-a11y.md)                    | accepted |
| 0009 | [Block-trigger Moe context (block-as-context contract)](./0009-block-trigger-moe-context.md)             | accepted |

## When to write one

You probably need an ADR when you're making a decision that:

- Locks in a dependency or framework
- Shapes the public contract between services / packages
- Commits to an operational pattern (deploy, rollback, migration)
- Would surprise someone who joined six months from now

You probably don't need an ADR when you're:

- Renaming a variable
- Choosing between two equivalent styling approaches
- Fixing a typo

When in doubt, write it. ADRs age well; missing context doesn't.
