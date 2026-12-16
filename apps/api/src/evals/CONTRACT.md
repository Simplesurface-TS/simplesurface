# Moe Research-Engine — Behavioral Contract

> This is the **single source of truth** for what a Moe run must guarantee.
> Every behavior-changing chunk in the hardening plan names the **LOCK cell**
> (in `matrix/`) it must flip green, and that cell asserts a guarantee defined
> here. If a change can't be traced to a tenet, guarantee, state, or failure
> mode below, it does not belong in the engine.
>
> Audience: engineers + the non-technical admin (Joshua). The "For Joshua"
> commands live in `matrix/README.md`.

---

## Layer 0 — Product tenets (the _why_; ordered where order matters)

These are the durable differentiators. Priorities 1–3 are **strictly ordered**:
when two tenets conflict, the lower number wins.

| #   | Tenet                                           | Non-negotiable meaning                                                                                                                                            |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Speed > attempt > audit**                     | Latency is the wedge. A fast, auditable, _attempted_ answer beats a slow perfect one. Content correctness is the analyst's job, not ours.                         |
| 2   | **Never refuse the request**                    | The engine always attempts an answer, even on thin evidence. Users verify downstream; refusing wastes their time.                                                 |
| 3   | **Abstain at the CLAIM level**                  | When evidence is weak, label the _individual claim_ `inferred` — never drop the lead and never refuse the whole answer.                                           |
| 4   | **Sources open IN-APP**                         | Citations open in the right-side source panel, never a new browser tab. This is unusual and deliberate — it keeps the analyst in the workspace.                   |
| 5   | **Click-to-EXACT-passage**                      | A citation chip resolves to the _specific passage_ that supports the claim, not just the source's homepage.                                                       |
| 6   | **Reasoning = tool-grounded ACTIVITY trace**    | We show a trace built from _real tool events_ (search/read/reflect/synthesize), never raw chain-of-thought.                                                       |
| 7   | **Cite ONLY retrieved sources + honest labels** | Every citation must resolve to a source the engine actually fetched this run. No citation may point to a source that wasn't retrieved.                            |
| 8   | **NO fabricated confidence score**              | We never attach a made-up numeric confidence %. Provenance honesty (grounded/inferred) is qualitative, source-backed.                                             |
| 9   | **The two-nevers**                              | Never refuse AND never silently degrade. Every degradation (thin read, paywall, timeout, partial) is surfaced honestly.                                           |
| 10  | **Route on EFFORT/depth, not question type**    | The router picks a depth/effort lane; the default is a self-planning research lane. A framework name (PESTLE, spend-cube) is loop _content_, never a routing key. |
| 11  | **Verification/labeling is NON-BLOCKING**       | The answer ships even if the trust pass lags. No sequential verifier gate (the killed anti-pattern).                                                              |
| 12  | **Canvas is bidirectional**                     | The engine renders progressively _to_ the canvas AND ingests the user's own docs/blocks _as_ research inputs.                                                     |
| 13  | **Output-primary; the rail never occludes**     | The answer is the dominant, fixed-footprint surface. The sources+activity rail is secondary, bounded, collapsible — it never pushes or hides output.              |
| 14  | **Neutral professional voice**                  | No mascot/persona, no octopus tagline, no serif-italic flourishes. Consultant-grade.                                                                              |
| 15  | **Simple — one obvious affordance**             | One labeled "New chat", one font family, no duplicate controls.                                                                                                   |
| 16  | **Global by default**                           | Never silently re-scope a global query to the US (or any single region).                                                                                          |
| 17  | **Multi-turn refine without full re-run**       | A follow-up refines the prior result; it does not redo the whole run.                                                                                             |
| 18  | **Decisions are prod-aligned**                  | No "good for staging, harden later." Flags flip only after live verification on prod.                                                                             |

---

## Layer 1 — Provenance guarantees (the _hard line_)

Tenet 7/8/9 made enforceable. **Provenance honesty is the one line we do not cross**:

1. **Cite-only-retrieved.** Every emitted `cite` / citation `source_id` MUST
   resolve to a `moe_sources` row created during _this_ run/session. A citation
   that doesn't resolve is rejected, not rendered.
2. **Source identity is stable within a session.** A citation emitted in turn N
   must resolve to the source that was actually read in turn N — never collide
   with a same-ordinal source from an earlier turn (debt-a).
3. **Read honesty.** If `deep_read` could not actually read the page (cookie
   wall, thin body, timeout), the run must NOT narrate it as fully read. The
   degraded state is surfaced (tenet 9), the claim is labeled, and synthesis
   does not over-claim grounding it doesn't have (debt-b/e).
4. **Label, don't drop.** Weak claims are tagged `inferred`; they are never
   silently removed and never dressed up with a fabricated citation.
5. **Liveness.** A cited URL that is dead/unreachable is stripped of its
   citation and the claim is re-labeled `inferred`, never left as a broken link.

---

## Layer 2 — Run states (8) × surfaces × actions

A Moe run is always in exactly one terminal-or-live **state**. The matrix
(`matrix/cells.ts`) enumerates surface × action × state cells; each priority
cell has an authored LOCK test.

**States:**

| State        | Meaning                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `streaming`  | Live run, tokens/tool-events flowing over SSE.                                                  |
| `completed`  | Finished cleanly; answer + citations finalized.                                                 |
| `cancelled`  | User clicked Stop mid-stream; clean `(cancelled)` marker, partial kept.                         |
| `failed`     | Run errored before a usable answer; error surfaced + redacted.                                  |
| `partial`    | Finished but knowingly incomplete (budget/tripwire hit); surfaced as partial.                   |
| `degraded`   | Completed but with a known quality hit (thin/paywalled read, fallback used); surfaced honestly. |
| `resumed`    | Reconnected mid-run via SSE replay (Last-Event-ID → tail-follow).                               |
| `multi-turn` | A follow-up in an existing session that refines/extends a prior result.                         |

**Surfaces:** chat stream · citation chips + source panel · canvas artifact
(progressive table) · activity/sources rail · admin/observability.

**Actions:** ask · follow-up · stop/cancel · click-source · reload/resume ·
ingest-doc/block · re-run-on-block · export/insert.

---

## Layer 3 — Failure modes (11) and how each is honestly handled

Each failure mode has an authored LOCK cell pinning _current_ behavior; the
fixing chunk inverts it.

| #   | Failure mode                                                       | Honest handling (target)                                                                                                                                                            |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Rate-limit** (429: daily token cap vs per-minute)                | Typed, surfaced shape — not a raw stack; never a silent stall.                                                                                                                      |
| 2   | **Persist-failure** (appendMessage/finalize write fails)           | Logged loudly (today swallowed-with-warn — LOCKed `red`), surfaced, not silently lost.                                                                                              |
| 3   | **Resumed-replay seam** (replay → live tail)                       | Reconnect replays buffered frames then follows the live tail without gaps or double-billing.                                                                                        |
| 4   | **Mid-run credits exhausted**                                      | Run that exhausts budget mid-stream finalizes `partial`, not a false `completed`.                                                                                                   |
| 5   | **No-results** (search returns nothing)                            | Explicit no-results signal + an attempted best-effort answer (never refuse).                                                                                                        |
| 6   | **Injection** (untrusted scraped content)                          | Server-side `wrapUntrustedContent` neutralization; injected instructions never executed.                                                                                            |
| 7   | **deep_read unreadable** (cookie wall / thin body)                 | `degraded`/`failed` read status surfaced; synthesis labels affected claims (debt-b/e).                                                                                              |
| 8   | **jsonb invalid-unicode crash**                                    | **FIXED + LIVE (#512)** — `lib/sanitize-jsonb.ts` strips null bytes + unpaired surrogates at the `moe_messages` write. No further chunk; pinned here for the record.                |
| 9   | **Provider error / failover** (Anthropic 429 / missing key)        | Failover path engaged; terminal error redacted + surfaced, never a raw secret/stack.                                                                                                |
| 10  | **Cross-turn source-ID collision** (debt-a)                        | Source ordinals seeded per session so turn-N citations don't collide with earlier turns.                                                                                            |
| 11  | **Search unavailable** (Exa auth/rate-limit/outage/not-configured) | Classified `{ok:false, code, reason}` non-throwing tool result (never a raw throw the model paraphrases); analyst sees an honest banner, never invented "service limitation" prose. |

---

## Layer 3b — Registry-tool exit codes (enumeration derived from source, 2c)

Layer 3's 11 failure modes were **hand-listed**, and the 2026-08-27
stale-state-replay incident was a failure mode (`web_search_budget_exhausted`,
a bare throw) that simply wasn't on the list. **What we enumerate, we build
correctly; what we don't, we don't** — and a hand-maintained list always
trails the code.

`matrix/tool-exit-codes.test.ts` closes that gap for the registry tools: it
walks `src/registry-tools/` with the TypeScript compiler API, enumerates every
`throw` / `{ ok: false }` code an `execute` (or a helper it returns) can emit,
and **fails the build when one has no matrix cell** (`toolExitCodes` on a cell
in `matrix/cells.ts`). It does not decide the correct behaviour — a human
writes the cell, and the per-code "typed return with analyst-safe guidance"
pass is **2b**. It only makes _forgetting_ impossible.

Two exit shapes are statically un-enumerable and are acknowledged (with a
reason, exact-ratcheted) in the test rather than as cells: `web_search`'s
classified `SearchFailureCode` (covered by failure-11) and `compute_metric`'s
verbatim formula-eval error text.

The one behaviour change 2c ships: the ten context-wiring throws
(`<tool>_requires_<db|userId|workspaceId>_in_context`, plus
`web_search_requires_source_registry_in_context_state`) now redact to the
generic internal-error message before the model sees them
(`INTERNAL_ERROR_PATTERNS` in `orchestrator.ts`). They are a wiring bug, not a
product failure mode — the model can't recover and must never paraphrase one
to an analyst.

---

## Known debt (a–f) → status

| Debt    | Description                                                                                                                                                                                             | Status / pointer                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **(a)** | Cross-turn source-ID collision: `SourceRegistry` counter resets to `s1` each turn (`routes/moe/orchestrator.ts` — `new SourceRegistry()` per run), so a follow-up's `s1` shadows the prior turn's `s1`. | OPEN. LOCK: `matrix/cross-turn-source-id.test.ts`, `matrix/multi-turn-citations.test.ts`. FIX: seed counter from `getMaxSourceOrdinal`, flag `MOE_SESSION_STABLE_IDS`.   |
| **(b)** | `deep_read` returns `completed` even on a cookie wall / thin body (`registry-tools/web_search.ts` deep_read branch).                                                                                    | OPEN. LOCK: `matrix/deep-read-unreadable.test.ts`. FIX: read-status field + heuristic → `degraded`, persisted on `moe_sources.read_status`, flag `MOE_DEEP_READ_STATUS`. |
| **(c)** | jsonb invalid-unicode crash on scraped content in `moe_messages.tool_calls`.                                                                                                                            | **FIXED + LIVE (#512)** — `lib/sanitize-jsonb.ts`.                                                                                                                       |
| **(d)** | Extraction quality: Exa `extract` truncated by `UNTRUSTED_CONTENT_CHAR_CAP=2000` (`lib/untrusted-content.ts`) before the model sees it.                                                                 | OPEN. FIX: per-call cap fix + Exa→Exa Contents fallback, flag `MOE_EXTRACTION_FALLBACK`.                                                                                 |
| **(e)** | Over-claim: a deep_read narrated as read while grounded only in a search snippet (the CNN/PBS case).                                                                                                    | OPEN. FIX: honest degraded narration + two-nevers prompt + run-summary signal.                                                                                           |
| **(f)** | Sources-in-chat UX churn (inline `[N]` vs chips vs hovercards vs native tooltip; #510 reverted via #511 → current prod = #509 state: inline `[N]`, numbered chips, native tooltip, no hovercards).      | OPEN. Locked ONCE against this contract in Phase 3 (RTL lock cells gating the redo); canvas pill reconciled via shared map.                                              |

---

## How this contract is used

- **`matrix/`** — the surface×action×state×failure cells, the LOCK tests that
  pin current behavior, and the assertion helpers (`assert.ts`).
- Each plan chunk references the cell it flips and the flag it rides.

See `matrix/README.md` for the (free) `matrix:status` command and for the
flag ↔ LOCK-cell map.

---

## Phase-0 decisions (locked)

1. **Extend, don't re-invent.** Coverage is the `matrix/` lock cells over the live SSE shape. No second
   eval framework, no new runner — `matrix/assert.ts` works on `SseEvent[]`,
   reusing the `inject-sse` + `mock-provider` harness.
2. **CI gating.** Lock cells run in CI automatically: the mock-harness cells in
   the `Typecheck·Lint·Build` test job (`pnpm test`), and the `useRealDb` cells
   in the `db-tests` lane (gated on `DATABASE_URL`).
3. **Flag ↔ LOCK-cell map** (each behavior fix flips a named cell green):

   | Flag (default OFF)                     | Fixing chunk | Lock cell(s)                                            |
   | -------------------------------------- | ------------ | ------------------------------------------------------- |
   | `MOE_SESSION_STABLE_IDS`               | Q13          | `cross-turn-source-id`, `multi-turn-citations` (debt-a) |
   | `NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK` | Q16          | `click-source/source-panel` (debt-f / tenet-4)          |
   | `MOE_DEEP_READ_STATUS`                 | Q19–Q24      | `deep-read-unreadable` (debt-b/e)                       |
   | `MOE_MIDRUN_CREDIT_GATE`               | Q14          | `mid-run-credits`                                       |
   | `MOE_EXTRACTION_FALLBACK`              | Q26          | (extraction quality, debt-d)                            |
   | `MOE_PARTIAL_STATUS`                   | Q31          | `partial` state                                         |

   **debt-a has ONE lock-cell family** (`matrix/cross-turn-source-id` +
   `matrix/multi-turn-citations`). The earlier-proposed `routes/moe/__tests__`
   duplicates were dropped to avoid divergent assertions.

> Status of the matrix at any time: `pnpm --filter @simplesurface/api matrix:status`.
