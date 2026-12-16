# ADR-0009: Block-trigger Moe context — block-as-context contract for canvas-driven Moe runs

- **Status**: accepted
- **Date**: 2026-05-05
- **Accepted**: 2026-09-02 (contract shipped; this ADR is the why, not a build queue)
- **Author**: Joshua + Claude (CTPO pairing)
- **Supersedes**: n/a (extends ADR-0001 canvas-block-as-tool-call by codifying the read-side contract)
- **Implemented**: `packages/shared/src/types/block-context.ts` (client prefill; server still uses `read_block`)

## Context

Sprint 25.5 established **Moe-as-dock**: chat ANNOUNCES canvas mutations, doesn't mirror state. The canvas surface is the source of truth for analyst output; chat is the steering wheel.

What's missing — and what the smoke test caught: **the analyst can't trigger Moe FROM a canvas block carrying its own context.** The BlockFrame already shows an "Ask Moe" affordance on hover, but pressing it opens an empty Moe prompt. The block's content + its tags + its attached sources don't follow.

The user-flagged ask (2026-05-04 review):

> "The trigger Moe from a canvas block along with all the context from that block (loaded into the user prompt) along with data and attachments has not been wired up it seems. The UI is in place, surprisingly. This probably needs a separate sprint and we need to get our frameworks and archetypes right."

So this ADR establishes the framework. Five framework decisions need to be made before we ship 27.1:

1. **Block-as-context contract** — what does a block hand to Moe?
2. **Multi-block aggregation** — what happens when N blocks are selected?
3. **Token-budget management** — large PDFs, long tables — how do we keep the prompt under budget?
4. **Read-side determinism** — eval-harness compatibility (a given block + a given prompt must produce reproducible context).
5. **Trigger flow** — how does the user-facing button actually move the data?

Each decision below is binding for Sprint 27 and beyond.

## Decision

We will codify a **`BlockContext` contract** as a structured JSON shape that any block can produce, plus a multi-block aggregation policy and a token-budget guard. The trigger flow is `BlockFrame.AskMoe → openMoeWithContext(context) → moe-prompt prefills user message + system context block`.

### Decision 1 — `BlockContext` is the contract

```ts
// packages/shared/src/types/block-context.ts (new in Sprint 27.1)
export interface BlockContext {
  /** Schema version of this contract. Bumped when fields change in a way
   *  evals can't tolerate. v1 is baseline. */
  version: 1;

  /** The block this context was derived from. */
  blockId: string;
  blockType: BlockType;

  /** A structured, deterministic text projection Moe ingests. The block
   *  builder owns the format (text → content; table → headers + rows in TSV;
   *  note → "[category] body"; agentResult → narrative + sources list;
   *  image → alt text + provenance caption; researchPrompt → "Run summary").
   *  Determinism contract: same `block.data` → same `text`, byte-for-byte. */
  text: string;

  /** Optional structured payload for skills that want to read the block
   *  natively rather than re-parse `text`. E.g. a Forecast skill can read
   *  `payload.estimates` from a market-sizing block without parsing TSV. */
  payload?: Record<string, unknown>;

  /** Source ids the block was anchored to (block.sourceIds). The chat-side
   *  source registry resolves these to live citation pills. */
  sourceIds: string[];

  /** Block tags (verified / draft / needs-review / client-ready / stale).
   *  Surfaced to Moe so the LLM can adjust tone — "the analyst marked this
   *  as draft" → don't treat the data as ground truth. */
  tags: BlockTag[];

  /** AI-provenance metadata when the block is a skill result (Sprint 26.2
   *  unified shape). Lets Moe know the cost+model+queriesIssued of upstream
   *  skill output so a follow-up skill chains intelligibly. */
  aiProvenance?: TableAIProvenance;

  /** Token estimate for this block's text (4 char/token approximation).
   *  Used by the multi-block aggregator's budget guard. */
  approxTokens: number;
}
```

The shared package exports a single `buildBlockContext(block: CanvasBlock): BlockContext` function. Per-block-type builders live as private switch arms (mirroring the existing `buildNodeContext` pattern but with a tighter contract).

### Decision 2 — Multi-block aggregation: ordered, deduped, budgeted

When the analyst selects N blocks and triggers "Ask Moe":

```ts
function buildMultiBlockContext(blocks: CanvasBlock[]): MultiBlockContext {
  const contexts = blocks.map(buildBlockContext);

  // Order: spatial top-to-bottom, then left-to-right (analyst's reading order).
  contexts.sort((a, b) => /* by block.y, then block.x */);

  // Dedupe sources across blocks (one citation pill per source).
  const uniqueSourceIds = [...new Set(contexts.flatMap((c) => c.sourceIds))];

  // Budget guard: target ≤ 8000 tokens of context (room for system prompt,
  // chat history, tool definitions, and response budget on a 200K window).
  // Truncate by dropping LATER blocks first (analyst's first selection wins),
  // never truncating mid-block. If a single block exceeds budget, fall
  // through to a summarization step (see Decision 3).
  const TOKEN_BUDGET = 8000;
  const fitted: BlockContext[] = [];
  let used = 0;
  for (const c of contexts) {
    if (used + c.approxTokens > TOKEN_BUDGET) break;
    fitted.push(c);
    used += c.approxTokens;
  }

  return {
    blocks: fitted,
    truncated: fitted.length < contexts.length,
    sourceIds: uniqueSourceIds,
    aggregateText: fitted.map(formatBlockSection).join("\n\n---\n\n"),
  };
}
```

### Decision 3 — Token-budget management

Three tiers:

1. **Fits in budget** (most cases — small tables, notes, paragraphs): pass through verbatim.
2. **Single block oversized** (e.g. a 50-page PDF text block): the BlockContext builder calls a `summarize()` helper that produces a 2000-token summary using the existing OpenAI/Anthropic batch summarization path (already wired in `apps/api/src/skills/_summarize.ts`). The summary is cached on the block's `data._summaryCache` field with a content hash; same content → same summary, eval-deterministic.
3. **Multi-block oversized** (analyst selects 20 blocks totaling 30K tokens): we keep the first N that fit and surface a chip "8 of 20 blocks attached — Moe will see context from the top of your selection" so the analyst can re-order or unselect.

Summarization is a tradeoff between fidelity and budget; we accept the cost (one cheap haiku call per oversized block, ~$0.001) to keep block-trigger Moe interactive.

### Decision 4 — Read-side determinism (eval-harness compatible)

The `buildBlockContext` function MUST be pure — no clock reads, no I/O, no LLM calls in the synchronous path. Summarization is async and cached; the cache key is `sha256(blockData)` so the eval harness can pre-populate the cache and replay deterministically.

A `BlockContext` is the same shape regardless of whether it was built at trigger-time or replay-time. Sprint 23's eval harness (deferred) will hash a `MultiBlockContext` to produce a fingerprint that pins evals to specific input states.

### Decision 5 — Trigger flow

```
┌─ BlockFrame hover toolbar ────────────────────────┐
│   [Ask Moe ↗]   [Copy]   [Delete]                 │
│                                                   │
│   onClick(Ask Moe):                               │
│     1. Build block context (sync, pure)           │
│     2. Call openMoeWithContext(context)           │
│     3. Open chat dock if closed                   │
│     4. Pre-fill the prompt textarea with:         │
│        ─────────────────────────────────────────  │
│        Context from canvas block "{label}":       │
│        {block.text}                               │
│        ─────────────────────────────────────────  │
│        ┃ (cursor here, awaiting user typing)      │
└───────────────────────────────────────────────────┘
```

For multi-block:

```
┌─ MultiSelectToolbar (when 2+ blocks selected) ────┐
│   [Ask Moe with 5 blocks ↗]   [Group]   [Delete]  │
│                                                   │
│   onClick(Ask Moe with N):                        │
│     1. Build multi-block context (ordered)        │
│     2. Truncate to budget; surface chip           │
│     3. openMoeWithContext({multi: true, ...})     │
│     4. Pre-fill prompt with:                      │
│        ─────────────────────────────────────────  │
│        Context from {N} canvas blocks:            │
│        {aggregateText}                            │
│        ─────────────────────────────────────────  │
│        ┃ (cursor here)                            │
└───────────────────────────────────────────────────┘
```

Critical UX detail: the **pre-filled context is rendered in italic-serif**, visually distinct from the analyst's typed input (per the font-audit observation that italic-serif is the system's editorial-note voice). The analyst can edit or delete the pre-fill before sending.

## Rationale

**Why a structured `BlockContext` rather than just a text dump**: the existing `buildNodeContext` (used by the workspace summary) already produces text. But that surface conflates two needs: workspace-overview-for-Moe (lossy summary) vs. block-trigger-Moe (high-fidelity context for one block). Mixing them means a future change to the summary truncation would silently affect block-trigger fidelity. Two separate contracts, two intent surfaces.

**Why budget by block-count, not by character-count**: budgeting at the character level means we'd silently truncate a single block mid-cell, producing nonsensical context. Budget by block keeps the abstraction "what the analyst pointed at" intact.

**Why italic-serif for pre-fill**: Sprint 26.5 will move tool traces OUT of the prompt block surface (Moe-as-dock invariant). The chat dock then becomes the only place AI-derived context surfaces — and the typography directive from the 2026-05-05 font audit is "italic-serif is the editorial-note voice." Pre-filled context is editorial: the system saying "here's what you anchored your question to."

**Why summarize oversized single blocks rather than refusing**: refusing breaks the analyst's flow at exactly the moment they most want help (a long doc they can't read fast). Summarize + warn ("this block was summarized for context") respects the analyst-first directive.

## Consequences

**What this forces us to do:**

- Build the `BlockContext` builder + multi-block aggregator (Sprint 27.1).
- Replace the existing `openMoeWithContext` stub (currently takes only a free-form string) with the typed contract.
- Add a "context preview" affordance to the Moe prompt textarea — analyst sees what's being attached before sending.
- Wire summarization into the BlockContext builder for oversized blocks (Sprint 27.2 — depends on `_summarize.ts` API).
- Eval harness (Sprint 23, deferred) hashes `MultiBlockContext` for replayability.

**What we give up:**

- Free-form custom context for "Ask Moe" — the analyst can't sneak a hand-typed override into the structured pre-fill. They CAN edit the textarea after pre-fill, but the structured pre-fill is the canonical entry point. Trade-off accepted: predictability + eval-replayability beat ad-hoc flexibility.
- Some context fidelity for very large PDFs — summarization is lossy. The "see source" affordance via `block.sourceIds → SourcePane` lets the analyst dive deeper if needed.

**What this enables:**

- Sprint 27.2: skill-aware block-trigger Moe (analyst on a market-sizing block clicks Ask Moe → Moe pre-suggests "Run a SWOT on this market" because skill output is structured).
- Future `BlockContext.payload` consumption for cross-skill chaining (Forecast skill reads `payload.estimates` directly).
- Eval harness deterministic replay (Sprint 23 dependency satisfied).

**Operational cost:** zero additional infra. Summarization piggybacks on existing OpenAI/Anthropic budgets (estimate: <$5/month at current usage).

## Alternatives considered

**A. Free-form context string** (the current stub): pre-fill is just `block.text` concatenated with newlines, no structure, no metadata. Rejected: loses tags + provenance + sourceIds, which Moe needs to attribute correctly. Eval harness can't fingerprint a free-form string.

**B. Tool-call protocol** ("Moe sees the block as a tool call result"): the block becomes a fake skill output Moe ingests via the same SSE mechanism as real skill runs. Rejected: pollutes skill_runs with non-skill rows; breaks the existing tool-call audit log. The skill runtime contract is "actual skill execution," not "synthetic context delivery."

**C. Sidebar manifest** (a list of "attached blocks" rendered alongside the Moe prompt textarea): cleaner visually but requires a UI surface that competes with the existing chat history pane. Rejected for v1; may revisit in Sprint 28.x if multi-block context becomes common enough to warrant a dedicated UI.

**D. Pass full `CanvasBlock`** to Moe directly: simplest implementation. Rejected: leaks every internal field (createdAt, parentId, locked) that doesn't belong in an LLM prompt; budget-uncontrolled.

## References

- ADR-0001: canvas-block-as-tool-call (the original "blocks are first-class IO" decision)
- ADR-0003: block schema versioning (the migration pattern Sprint 27.1 will inherit if `BlockContext` ever needs versioning bumps)
- Sprint 25.5 PR #85: Moe-as-dock — chat announces canvas spawn (the upstream architectural commitment this ADR extends)
- Sprint 26.2 PR #88: unified TableBlockData with aiProvenance (the foundation `BlockContext` reads from for skill-result blocks)
- Smoke-test feedback memo (2026-05-04, Joshua): "we need to get our frameworks and archetypes right"
