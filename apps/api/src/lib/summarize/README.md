# `summarize/` — block summarization (Sprint 27.2.2)

Pure function that compresses an oversized canvas block into a
meaning-preserving prose summary, returned with the metadata
(`model`, `promptVersion`, `sourceHash`, `computedAt`) the wiring
layer needs for cache-staleness gating.

See `docs/SPRINT_27_2_DESIGN.md` for the full design (model choice,
trigger thresholds, integration plan, failure-mode policy).

## In scope (this sprint)

- `summarizeBlock(block, options?)` — pure async function. Takes a
  `CanvasBlock`, returns a discriminated `SummarizeBlockResult`:
  - `{ kind: "summary", summary }` — happy path; persist via the
    wiring layer.
  - `{ kind: "skipped", reason }` — text under threshold, empty, or
    block type isn't summarizable. No API call was made.
  - `{ kind: "failed", reason, error }` — Anthropic SDK threw or the
    model returned empty content. Telemetry-friendly; the caller
    falls back to truncation per design §3.9.
- Per-block-type text projection: text + note (raw content), table
  (CSV-like flatten with optional `aiProvenance` header), agentResult
  (query + content + source titles).
- SHA-256-based `sourceHash` (16 hex chars) for cache keying.
- Injectable `client` option for unit tests.

## Out of scope (will land in later sprints)

- **Wiring into the canvas update path** — Sprint 27.2.3 will diff
  PUTs, debounce, and call this function. The function itself does
  not enqueue or persist anything.
- **`POST /workspaces/:id/blocks/:blockId/summarize-if-missing`
  endpoint** — Sprint 27.2.4 (lazy backfill).
- **`buildBlockContext` consuming `data.summary`** — Sprint 27.2.4.
- **Per-workspace daily budget + rate limit** — Sprint 27.2.3 (lives
  on the wiring layer; this function operates on a single block).
- **OTEL spans / Langfuse dashboard** — Sprint 27.2.5.

## Constants

- `SUMMARIZE_MODEL` — `claude-haiku-4-5` (design §2.2; cost-optimized).
- `SUMMARIZE_PROMPT_VERSION` — `1.0.0`. Bump when the system prompt
  changes; the bump invalidates cached summaries on read.
- `SKIP_THRESHOLD_CHARS` — `1200` (matches Sprint 27.1
  `TEXT_PREFILL_CHAR_LIMIT`; below this, truncation is acceptable).
- `MAX_SUMMARY_CHARS` — `500` (target output size; drives `max_tokens`).
