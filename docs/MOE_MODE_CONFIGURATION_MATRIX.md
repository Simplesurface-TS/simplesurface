# Moe Mode Configuration Matrix

_Sprint 2 — Modes & Money. Owner's reference for the three run modes: what each one changes, and what is deliberately out of scope._

---

## STATUS 2026-09-02 — both switches RETIRED (flags flipped OFF)

`MOE_PLAN_MODE`, `NEXT_PUBLIC_MOE_PLAN_MODE`, `MOE_DEEP_RESEARCH`, and
`NEXT_PUBLIC_MOE_DEEP_RESEARCH` are now **`0`** in `deploy/cloudbuild.yaml`
(env-var names stay present for the `verify-deploy-env` presence check — the
value, not the name, is what turns them off). The composer's Plan and Deep
toggles no longer render, and neither request field has teeth.

**This did not remove planning. It restored the automatic decision.**
`shouldEnterReconMode` (`apps/api/src/lib/plan-mode.ts`) is
`planFeatureLive ? planModeActive : autoScope`. While `MOE_PLAN_MODE=1`, the
user's switch was the _only_ trigger for a plan and triage's `autoScope`
heuristic was **deliberately ignored** — so "Plan OFF" meant "never plan,"
however large the question. With the flag off, `shouldEnterReconMode` falls
through to triage's `autoScope`: the system decides depth per-question and
offers to go deeper (coverage "Continue" chip; the analyst simply saying "keep
digging"). CEO ruling 2026-09-02: the analyst can't predict how deep their own
question is before asking it, so the system should decide and offer — depth
control moves into the conversation, not a pre-flight toggle.

**Do not flip these back to `1` thinking you are restoring a feature** — you
would be re-suppressing `autoScope`. The scoping lane itself
(`MOE_SCOPING_LANE=1`) and the lane collapse (`MOE_CONTINUOUS_PLAN=1`) are
unrelated and stay on. `lib/plan-mode.ts` / `lib/deep-research.ts` are kept in
tree deliberately (a later PR removes them, gated on this flip holding); the
rollback is four characters.

The rest of this doc describes the switches as they behaved while live, retained
for historical context.

---

Moe has one engine. A "mode" is not a different pipeline — it is a set of knobs
on the same scoping/research engine, plus how routing is decided. There are
three modes:

- **Default (Auto)** — routing is automatic (the classifier + triage decide).
- **Plan Mode** — the analyst forces the scoping lane (plan-first), overriding triage.
- **Deep Research** — Plan Mode + a deeper budget profile. Selecting it auto-selects Plan Mode.

Both switches ship **dark** behind flags (see _Flags_ below). With the flags
off, routing, wire shape, and UI are byte-for-byte today's behaviour.

---

## The matrix

| Dimension                                 | Default (Auto)                                                                                    | Plan Mode                                                       | Deep Research                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| **How the lane is chosen**                | Classifier + triage heuristics (deliverable/breadth) decide chat vs research and whether to scope | User forces the research lane + scoping recon, bypassing triage | Same as Plan (forced), + depth forced to `deep`                    |
| **Recon budget** (survey before the plan) | 3 rounds / 3 searches (standard profile)                                                          | 3 rounds / 3 searches (standard profile)                        | **4 rounds / 5 searches** (deep profile)                           |
| **Per-stage clamp ceilings**              | ≤10 rounds / ≤12 searches                                                                         | ≤10 rounds / ≤12 searches                                       | **≤14 rounds / ≤18 searches**                                      |
| **Direct-lane search breadth**            | shallow 8 / deep 40 (only when NOT scoped)                                                        | n/a (always scoped → per-stage budget)                          | n/a (always scoped)                                                |
| **Model policy**                          | User-selected model stands (locked per conversation); else platform default                       | Same — user's model choice is orthogonal to the mode            | Same — user's model choice stands                                  |
| **Premium-model gating**                  | Enforced by the model registry / entitlements, unchanged by mode                                  | Unchanged                                                       | Unchanged                                                          |
| **Skills**                                | Available (run_skill), unchanged                                                                  | Available, unchanged                                            | Available, unchanged                                               |
| **Web search**                            | Yes (Tavily), budget per lane                                                                     | Yes, budget per stage                                           | Yes, deeper budget per stage                                       |
| **API / connector access**                | Per-conversation consent (egress gateway), unchanged                                              | Unchanged                                                       | Unchanged                                                          |
| **In-loop cost ceiling (C5)**             | Active (per-account)                                                                              | Active                                                          | **Active** — the hard backstop for the deep budget                 |
| **Cost telemetry**                        | `moe.run.summary` with `mode="auto"` + `providerCostUsd`                                          | `mode="plan"`                                                   | `mode="deep_research"` — the slice used to verify the $1/$3 target |

### Economics target (drives the deep budget clamps)

- **≥50%** of deep runs ≤ **$1** provider cost.
- **≤15%** tail up to **$3**.

Verified from day one via the per-run `providerCostUsd` roll-up on
`moe.run.summary`, tagged by `mode` (query Cloud Logging: group `providerCostUsd`
by `mode="deep_research"`). The in-loop C5 ceiling remains the enforcement
backstop — the deep profile only _raises_ the budget, it does not remove the cap.

---

## Model policy (all modes)

The mode and the model are **orthogonal**. A user's model selection (via the
composer model picker) is locked for the conversation and applies regardless of
mode; a mode never overrides the model. Premium/entitlement gating lives in the
model registry (`moe_models.enabled` / `userVisible` + provider-key checks), not
in the mode. The run's model is now recorded and shown on its session card
(Item G).

---

## Deliberately excluded

- **Code-execution tool** — **OUT OF SCOPE** (open decision). Deep Research is a
  wider/deeper _retrieval + synthesis_ budget, not a sandboxed compute
  capability. If we later want model-authored code to actually run, that is its
  own security-reviewed workstream (sandbox, egress, resource limits) — not a
  budget-profile knob. Noted here so the boundary is explicit; not built.
- **OpenAI `deep_research` tool** — not used. Deep Research is OUR engine under a
  deeper budget, not a third-party research tool.
- **User-facing forecasts** — no mode shows a predicted cost. Users see only
  actual post-hoc spend (Item D/E). A mode can change how much a run _may_ cost,
  but the UI never previews that number.

---

## Flags (dark by default)

Each mode is gated on BOTH a server flag (gives the request field teeth) and a
client flag (shows the ribbon toggle). Both must be flipped for a mode to be
live; the flip is a single owner-reviewed PR against `deploy/cloudbuild.yaml` +
`deploy/expected-api-env.txt`.

| Mode          | Server flag         | Client flag                     | Prod value (2026-09-02) |
| ------------- | ------------------- | ------------------------------- | ----------------------- |
| Plan Mode     | `MOE_PLAN_MODE`     | `NEXT_PUBLIC_MOE_PLAN_MODE`     | **`0` (retired)**       |
| Deep Research | `MOE_DEEP_RESEARCH` | `NEXT_PUBLIC_MOE_DEEP_RESEARCH` | **`0` (retired)**       |

Both were briefly `1` in production (flipped on ~2026-07; retired 2026-09-02 —
see the STATUS note at the top of this doc). The env-var names remain in
`deploy/expected-api-env.txt` and the `--set-env-vars` string with value `0`;
removing the names would fail `verify-deploy-env`.

With a flag off: the corresponding request field (`planModeRequested` /
`deepResearchRequested`) is accepted by the schema but inert, the ribbon toggle
is hidden, and the budget profile stays STANDARD (byte-identical to today).

### Interaction rules

- Deep Research **implies** Plan Mode: selecting Deep turns Plan on and locks it
  (server forces `planModeActive` whenever `deepResearchActive`).
- A trivial ask under Plan/Deep produces a trivial one-stage plan; **"Just the
  findings"** on the scoping card is the escape hatch (accepts the preliminary
  answer, bills nothing more).
- A pure greeting ("hi") stays a chat turn even with a mode on — you can't plan a
  greeting.
- The switches are per-conversation and sticky within the session; they don't
  apply to a plan-decision turn (approve/steer/stop), which is already executing
  a stage.

---

_Source of truth for the knob values: `apps/api/src/lib/deep-research.ts`
(budget profiles), `apps/api/src/lib/plan-mode.ts` + `apps/api/src/lib/deep-research.ts`
(flags), `apps/api/src/routes/moe/router.ts` (routing), and
`apps/api/src/routes/moe/scoping-propose.ts` (stage clamps). Keep this doc in
sync when those change._
