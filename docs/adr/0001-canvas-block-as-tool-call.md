# ADR-0001: Canvas mutations are strict tool calls, never prose

- **Status**: accepted
- **Date**: 2026-04-14
- **Author**: CTPO

## Context

The MVP Moe was a freeform chat that wrote prose back to the analyst.
When the analyst asked "fill this table with Q4 revenue numbers," Moe often
replied with a markdown table in chat text instead of mutating the table
block on the canvas. The frontend then had to parse prose to extract
structure, a fragile path that failed silently whenever Claude's formatting
drifted.

At the same time, we need every Moe-driven mutation to carry provenance:
which search sources backed it, when it ran, which model ran it. Prose
doesn't carry metadata.

## Decision

Every canvas mutation produced by Moe is a strict, Zod-validated tool call
defined in `packages/shared/src/moe-tools.ts`. Moe's chat text exists only
for commentary ("I searched for X, put the top 3 in the table"); all
structural changes flow through `create_block` or `write_to_block` tool
calls whose inputs are validated server-side before any state changes.

## Rationale

- **No prose-parsing.** The frontend receives typed events; there is no
  regex-based extraction path that can silently degrade when the model's
  output format drifts.
- **Provenance is free.** Every tool call's input carries a `source_ids`
  array referencing sources from earlier `web_search` calls in the same
  session. The canvas draws dashed provenance edges automatically.
- **Validation layer.** Zod schemas reject malformed tool calls before
  they reach the DB or the UI, turning what would be runtime surprises into
  typed errors.
- **Testable.** Each tool contract has unit tests in
  `packages/shared/src/moe-tools.test.ts` that gate every shape change.

## Consequences

- Moe's prompt has to teach the model to commit to tool calls, not drift
  into markdown. We document this in the system prompt and bias it with
  explicit examples.
- New kinds of mutation require three files every time: a new tool, the
  shared schema update, and the orchestrator dispatch wiring. The
  rigidity is the feature.
- The frontend renders every tool call uniformly (input preview, output,
  latency, status), which means the "what happened" affordance is
  consistent across block types.

## Alternatives considered

- **Parse markdown tables out of chat text.** Tried in MVP; failed when
  Claude used Unicode bullet characters on a whim. Brittle.
- **Free-form JSON-in-JSON.** We could have a single `mutate_canvas` tool
  whose input is loosely typed JSON. Rejected because losing the
  discriminated-union validation defeats the point.
- **RPC-style tool with opaque payloads.** Considered; rejected because
  the frontend would need runtime type checks on every payload anyway,
  and Zod schemas in shared land give us those for free.

## References

- `packages/shared/src/moe-tools.ts` (tool contract)
- `apps/api/src/routes/moe/orchestrator.ts` (dispatch)
- `apps/web/components/canvas/nodes/research-prompt-block-node.tsx` (client)
