# Moe Studio — v1 Product Spec

**Status**: v1.1 scope signed off 2026-05-12 (BYOK across 6 providers + Perplexity-as-web-grounded-model + Vertex Gemini + Groq + Fireworks palette in v1; Razorpay deferred). Build pending recon + UI-first cadence.
**Owner**: Joshua (product) + Claude (PO + build)
**Last updated**: 2026-05-12 (v1.1 amendments — Exa swapped out for Perplexity+Gemini+Groq)

---

## 1. Summary

Moe Studio is the analyst's no-code workshop for authoring **custom experts** — named, ordered, multi-step LLM workflows that produce canvas artifacts and chat replies. Today, Moe is a single chat surface with engineer-authored skills (research, market-sizing, SWOT). Moe Studio lets the analyst author their _own_ skills — name them, define each step's prompt and model, preview cost, save, and run from the Moe chat picker.

The strategic effect: the long-standing "inference-agnostic" question stops being an architecture goal and becomes a UI control. Each step has a model picker. The analyst picks. The engine routes. **v1.1 closes the loop**: the analyst also brings their own API keys (BYOK across Anthropic, OpenAI, Gemini via Vertex, Groq, Fireworks, Perplexity). Inference-agnostic is no longer just routing — it's also _key-ownership_-agnostic. Simplesurface ships ten free demo Runs ($0.50/Run hard cap = $5 max per user) and then requires keys to keep running. **Web grounding is a model choice, not a tool**: pick Perplexity Sonar for a web-grounded step (citations baked in, ZDR by default), or pick any other model for pure inference. No always-on tool injection in v1.

---

## 2. Problem & users

**User**: the analyst who today uses Moe's three built-in skills but wants:

- A research workflow that's specifically _theirs_ (industry-specific, terminology-specific, output-format-specific)
- The ability to re-run the same workflow on different inputs over time
- Control over which model runs which step (cost-quality trade-offs per step)
- To iterate on the workflow as they learn what works

**Job to be done**: _"I want to encode my analyst playbook for `<X>` as a repeatable, share-able process that produces consistent canvas artifacts."_

**Why this matters strategically**: every analyst has 3-5 recurring research patterns. Today they re-type prompts. With Moe Studio, the playbook becomes durable — saved, runnable, iterable. That's the moat: Simplesurface holds the analyst's institutional knowledge.

---

## 3. Vocabulary (lock these names — every screen + API uses them)

| Term               | Definition                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Expert**         | A named, persisted, ordered chain of steps the user authored. Belongs to one user (v1) or one org (v2).                                                   |
| **Step**           | One LLM call. Has system prompt, model choice, output type, optional output schema. Position in the chain matters.                                        |
| **Variable**       | A named string the user defines at the Expert level. Filled in at run start. Referenced in step prompts as `{{variable_name}}`.                           |
| **Run**            | One execution of an Expert against specific variable values. Persists all step inputs + outputs + costs.                                                  |
| **Experiment**     | User-facing synonym for "Run." (Joshua's word — we use it in copy, "Run" in API.)                                                                         |
| **Studio**         | The Moe-Studio surface: list of experts, expert editor, run history. Lives at `/studio` in the app shell.                                                 |
| **Provider Keys**  | The BYOK set (6): Anthropic, OpenAI, Gemini (Vertex), Groq, Fireworks, Perplexity. User-owned, KMS-encrypted per-tenant. Managed at `/settings/api-keys`. |
| **Demo Allowance** | The 10 free Runs on Simplesurface keys × $0.50 per-Run hard cap = $5 max per-user pre-BYOK exposure. Tracked on `UserDemoAllowance`.                      |

---

## 4. Data model

```typescript
// packages/shared/src/types/moe-studio.ts

interface Expert {
  id: string; // uuid
  ownerUserId: string;
  workspaceId: string | null; // null = personal across workspaces; set = workspace-scoped (defer to v2)
  name: string; // user-facing, 60 char max
  description: string; // 1-line tagline, 140 char max
  personaBlurb: string; // prepended to every step's system prompt
  variables: ExpertVariable[]; // user-defined inputs collected at run-start
  steps: Step[]; // ordered
  estimatedCostUsd: number; // cached from latest save
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface ExpertVariable {
  id: string;
  name: string; // e.g. "company_name" — used as {{company_name}} in prompts
  label: string; // user-facing form label, e.g. "Company name"
  description: string; // form helper text
  type: "text" | "long_text" | "url" | "number";
  required: boolean;
  defaultValue: string | null;
}

interface Step {
  id: string;
  expertId: string;
  orderIndex: number;
  name: string; // user-facing, e.g. "Find competitors"
  systemPrompt: string; // can reference {{variable}} and {{step_N_output}}
  modelId: string; // e.g. "claude-sonnet-4-6", "gpt-4o-2024-11-20"
  outputType: "text" | "markdown" | "table" | "json";
  outputSchema: string | null; // v1: null unless outputType === "json"; v1.5 adds schema authoring
  outputActions: OutputAction[]; // what happens with the result
  maxOutputTokens: number; // default 4096; per-step override
}

interface OutputAction {
  kind: "chat" | "canvas_block" | "doc_insert";
  // chat: always-on for v1; the result streams into the Moe chat thread
  // canvas_block: spawns a block (note for text/markdown, table for table, code for json) at the canvas viewport center
  // doc_insert: appends to the active doc at cursor position
}

interface Run {
  id: string;
  expertId: string;
  expertVersionSnapshot: string; // JSON snapshot — runs survive Expert edits
  workspaceId: string;
  userId: string;
  variableValues: Record<string, string>; // the user's inputs for this run
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  stepRuns: StepRun[];
  startedAt: string;
  finishedAt: string | null;
  totalCostUsd: number;
  totalTokensInput: number;
  totalTokensOutput: number;
  failureReason: string | null;
}

interface StepRun {
  id: string;
  runId: string;
  stepIdSnapshot: string;
  orderIndex: number;
  status: "pending" | "running" | "succeeded" | "failed" | "skipped";
  inputPromptRendered: string; // the prompt after variable substitution
  output: string; // the model's final output (text/markdown/json string)
  outputArtifactIds: string[]; // canvas block ids / doc insertion ids spawned by this step
  modelId: string;
  tokensInput: number;
  tokensOutput: number;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}

// v1.1: BYOK + demo allowance

interface UserApiKey {
  userId: string;
  provider:
    | "anthropic"
    | "openai"
    | "gemini"
    | "groq"
    | "fireworks"
    | "perplexity";
  // Stores either a single API-key string (most providers) or a service-account JSON blob
  // (Gemini → Vertex). KMS-encrypted, per-tenant; column type accommodates either shape.
  encryptedKey: string;
  validatedAt: string | null;
  createdAt: string;
}

interface UserDemoAllowance {
  userId: string;
  demoRunsRemaining: number; // starts at 10
  demoRunsTotal: number;
  demoCapPerRunUsd: number; // 0.50
}

// v1.1: model capability table (drives the picker + tool-call filter)

interface ModelInfo {
  id: string;
  provider:
    | "anthropic"
    | "openai"
    | "gemini"
    | "groq"
    | "fireworks"
    | "perplexity";
  displayName: string;
  contextWindow: number;
  pricePer1MInputUsd: number;
  pricePer1MOutputUsd: number;
  supportsToolCalling: boolean; // FILTER — Llama 3.3 70B on Fireworks = false (verified in R&D); same model on Groq = true
  supportsVision: boolean;
  webGrounded: boolean; // v1.1: true for Perplexity Sonar variants (citations baked into response); false for pure-inference models. UI surfaces a 🌐 tag on the model card.
}
```

**Persistence**: Postgres tables `moe_experts`, `moe_expert_variables`, `moe_steps`, `moe_runs_v2`, `moe_step_runs`. Note the `_v2` suffix on runs — the existing `moe_runs` table predates this and logs chat runs (not Expert runs); separate tables avoid collision. **v1.1 adds**: `user_api_keys` (one row per (user, provider); `encrypted_key bytea` ciphertext only — plaintext never lands in DB or logs; column stores either a single-key string or a service-account JSON blob for Gemini Vertex) and `user_demo_allowance` (one row per user, lazily initialised at first Run).

**Versioning (v1)**: every Run captures `expertVersionSnapshot` as a JSON blob of the Expert at run-start. Editing the Expert does NOT invalidate prior runs. v2 introduces explicit Expert versions (draft / published).

---

## 5. API surfaces

```
GET    /api/experts                           List user's experts
POST   /api/experts                           Create new expert (validates variables + steps)
GET    /api/experts/:id                       Read one expert
PATCH  /api/experts/:id                       Update expert
DELETE /api/experts/:id                       Soft-delete

POST   /api/experts/:id/cost-estimate         Returns { estimatedTokens, estimatedCostUsd, perStepBreakdown }
POST   /api/experts/:id/runs                  Start a run. Body: { variableValues }. Returns runId.
                                              Response: SSE stream — step-start, step-token-delta, step-end, run-end events.
GET    /api/experts/:id/runs                  List run history for this expert (last 20)
GET    /api/runs/:runId                       Read full run (all stepRuns)
POST   /api/runs/:runId/cancel                Soft cancel — current step completes, rest skipped

GET    /api/models                            Returns ModelInfo[] with capability flags (supportsToolCalling, supportsVision, webGrounded, pricing)

GET    /api/user/api-keys                     List which providers user has keys for (provider + validatedAt; never returns key material)
POST   /api/user/api-keys                     Add/update key for a provider. Body: { provider, key }. `provider` enum is one of the 6 BYOK providers. For Gemini, `key` is a service-account JSON string (not a single API key). Validates at save time — Anthropic/OpenAI/Groq/Fireworks/Perplexity: 1-token or model-list ping; Gemini: parse service-account JSON, then a cheap Vertex generateContent ping. Stores encrypted; returns validation status.
DELETE /api/user/api-keys/:provider           Remove key for one provider

GET    /api/user/demo-allowance               Returns { demoRunsRemaining, demoRunsTotal, demoCapPerRunUsd }
```

**Runtime key resolution** (v1.1): on every Run start, `resolveProviderKey(userId, modelId)` returns either the user's BYOK key for that model's provider OR — if absent — falls through to demo allowance (decrements `demoRunsRemaining`, applies the $0.50 per-Run cap). If neither path is available, the Run hard-fails before any LLM call with a clear "bring keys to keep running" error. **No silent fallback to Simplesurface keys when the user has BYOK set up for some providers but not others** — each Run is "all-BYOK" or "all-demo" based on whether every required provider for the picked steps is user-keyed.

**SSE event shape (reuses existing Moe SSE infrastructure)**:

```typescript
type ExpertRunEvent =
  | {
      type: "step_start";
      stepRunId: string;
      orderIndex: number;
      modelId: string;
    }
  | { type: "step_token"; stepRunId: string; delta: string }
  | {
      // v1.1: artifactKind extended with "citation" for Perplexity Sonar steps —
      // each citation in the Sonar response surfaces as its own artifact event so
      // the canvas can pin it as a block when the step's output actions allow.
      type: "step_artifact";
      stepRunId: string;
      artifactKind: "canvas_block" | "doc_insert" | "citation";
      artifactId: string;
    }
  | {
      type: "step_end";
      stepRunId: string;
      output: string;
      tokensInput: number;
      tokensOutput: number;
      costUsd: number;
    }
  | {
      type: "run_end";
      runId: string;
      status: "succeeded" | "failed";
      totalCostUsd: number;
      demoRunsRemaining?: number; // v1.1: present when the run used demo allowance
    };
```

v1 runtime is **pure inference per step** (one LLM call per step via the existing `LlmProvider` abstraction) — there are no tool-loop events, no `step_exa_call`, no per-step web-search counters. Web grounding is achieved by picking a Perplexity Sonar model for that step; the Sonar response carries citations natively, which the runtime emits as `step_artifact` events of kind `"citation"`.

---

## 6. Surfaces (six wireframes)

### S1 — Studio Home (`/studio`)

```
┌──────────────────────────────────────────────────────────────┐
│ Moe Studio                                  [+ New Expert]   │
├──────────────────────────────────────────────────────────────┤
│ Your experts (4)                                             │
│                                                              │
│  ┌──────────────────┐  ┌──────────────────┐                  │
│  │ Cipla Earnings   │  │ EV-charging      │                  │
│  │ Read & SWOT      │  │ Market Map       │                  │
│  │                  │  │                  │                  │
│  │ 3 steps · ~$0.12 │  │ 5 steps · ~$0.34 │                  │
│  │ Last run: 2d ago │  │ Last run: 1w ago │                  │
│  └──────────────────┘  └──────────────────┘                  │
│                                                              │
│ Templates (start from a curated expert)                      │
│  ┌──────────────────┐  ┌──────────────────┐                  │
│  │ Competitor Scan  │  │ Earnings Reader  │  ...             │
│  └──────────────────┘  └──────────────────┘                  │
└──────────────────────────────────────────────────────────────┘
```

### S2 — Expert Editor: Metadata (`/studio/expert/new` or `/studio/expert/:id`)

Fields: Name, Description, Persona blurb (~3 lines).
Below: "Variables" section — user adds named input fields they'll fill at run-start.
Below: "Steps" section — empty state with `[Add first step]`.

### S3 — Expert Editor: Step list (same page, scrolled or accordion)

```
Steps
┌──────────────────────────────────────────────────┐
│ 1. Find competitors                          [⋮] │
│    Model: Claude Sonnet 4.6                       │
│    Output: text → chat + canvas block             │
├──────────────────────────────────────────────────┤
│ 2. Score competitors                         [⋮] │
│    Model: GPT-4o                                  │
│    Output: table → chat + canvas block            │
├──────────────────────────────────────────────────┤
│ [+ Add step]                                      │
└──────────────────────────────────────────────────┘

[Review & save]
```

Drag handles for reorder. `[⋮]` opens step detail (S4).

### S4 — Step Editor (modal or inline-expand)

```
Step name: [_______________]
System prompt:
┌──────────────────────────────────────────────────┐
│ You are analyzing {{company_name}}. Given the    │
│ following competitor list:                       │
│                                                  │
│ {{step_1_output}}                                │
│                                                  │
│ Score each competitor on...                      │
└──────────────────────────────────────────────────┘
[+ Insert variable]  [+ Insert previous step output]

Model:  [Claude Sonnet 4.6 ▼]   (cost: $3/$15 per 1M tokens)
        ┌──────────────────────────────────────────────────┐
        │ Claude Sonnet 4.x          (Anthropic)           │
        │ GPT-4o                     (OpenAI)              │
        │ Gemini 2.5 Flash           (Vertex)              │
        │ Gemini 2.5 Pro             (Vertex)              │
        │ Llama 3.1 8B Instant       (Groq)                │
        │ Llama 3.3 70B Versatile    (Groq)                │
        │ DeepSeek V4 Pro / Kimi K2.6 (Fireworks)          │
        │ ── Web-grounded ──                               │
        │ Perplexity Sonar           (Perplexity)  🌐      │
        │ Perplexity Sonar Pro       (Perplexity)  🌐      │
        └──────────────────────────────────────────────────┘
Output type: ( ) Text  (•) Table  ( ) Markdown  ( ) JSON
Max output tokens: [4096]

Output actions:
[✓] Send to chat (default)
[✓] Spawn canvas block
[ ] Insert into active doc
```

### S5 — Review & Save

Full expert preview + cost breakdown table. `[Save] [Save as draft]`.

```
Cost preview (per run)
┌──────────────────────────────┬───────────┐
│ Step 1: Find competitors     │  $0.018   │
│ Step 2: Score competitors    │  $0.052   │
│ Step 3: Synthesize           │  $0.041   │
├──────────────────────────────┼───────────┤
│ Total                        │  $0.111   │
└──────────────────────────────┴───────────┘

Hard cap per run: [$1.00]  (raise if needed)
Cost estimate is for typical inputs; actual cost may vary ±30%.
```

### S6 — Run an Expert (from Moe chat picker)

In the Moe chat input row: a "/" command or a small chevron opens the expert picker.

```
┌──────────────────────────────────────────────────┐
│ Pick an expert to run                            │
├──────────────────────────────────────────────────┤
│ ▸ Cipla Earnings Read & SWOT      ~$0.12         │
│ ▸ EV-charging Market Map          ~$0.34         │
│ ▸ Competitor Scan (template)      ~$0.09         │
├──────────────────────────────────────────────────┤
│ Or type a free-form message...                   │
└──────────────────────────────────────────────────┘
```

Picking opens an inline form INSIDE the chat (not a new page):

```
[Cipla Earnings Read & SWOT]
─────────────────────────────────
Company name *: [Cipla Ltd_____]
Quarter:        [Q3 FY26_______]
                              [Run]
```

After `[Run]`, the chat streams step-by-step progress (each step gets its own message bubble showing name + model + tokens + cost as it runs). Canvas artifacts appear as they're produced. Run history is accessible from Studio for compare / re-run.

### S7 — BYOK Settings (`/settings/api-keys`)

```
Settings → API Keys
┌──────────────────────────────────────────────────┐
│ Bring your own API keys                          │
│ Your keys are encrypted and never logged.        │
│                                                  │
│ Anthropic (Claude)            [Add key] ✓ set    │
│ OpenAI (GPT-4o)               [Add key] not set  │
│ Gemini (Vertex AI)            [Add JSON] not set │
│   ↳ service-account JSON, not a single key       │
│ Groq (open models)            [Add key] not set  │
│ Fireworks (frontier OSS)      [Add key] not set  │
│ Perplexity (web-grounded)     [Add key] not set  │
│                                                  │
│ Demo allowance: 7 / 10 Runs left ($3.50)         │
└──────────────────────────────────────────────────┘
```

Per-provider card opens an inline paste field. Save triggers validation:

- Anthropic / OpenAI / Groq / Fireworks / Perplexity → 1-token (or model-list) ping
- Gemini → parse the pasted service-account JSON, then a cheap Vertex `generateContent` ping

Validation result inlines on the card ("Valid", "Invalid key" / "Invalid JSON structure", "Rate-limited — retry"). DELETE button only shows after a key is set. **Gemini card has a different input UI** — a larger textarea labelled "Paste service-account JSON" with helper text linking to Google Cloud Console step-by-step instructions, instead of the single-line key input the other providers use.

**Studio header chip** — a small variant of the demo-allowance counter ("7 / 10 demo runs · $3.50 left") renders in the Studio header from Run 1, not modal-at-Run-8. Joshua's UX call: transparent counter > surprise paywall.

---

## 7. Decisions locked (signed off 2026-05-12)

| Q                       | Decision                        | Rationale                                                                                                              |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Q1 — Model picker scope | **Per-step**                    | Core differentiator vs ChatGPT Custom GPTs. Per-step lets analyst run cheap step 1, premium step 3.                    |
| Q2 — Templating syntax  | **Mustache `{{var}}`**          | Developer-familiar, copy-pasteable, works in plain textareas. Every Notion-template user knows it.                     |
| Q3 — Cost UX            | **Estimate + hard cap**         | Show ±30% estimate AND enforce per-run hard cap ($1 default, user-overridable). Belt-and-suspenders.                   |
| Q4 — Cancellation       | **Soft cancel**                 | Current step completes, subsequent skipped. User gets partial output.                                                  |
| Q5 — Run history        | **Last 20 per Expert**          | Older runs archived with output truncated to first 200 chars. Bounded storage. (v1.1: priority demoted — see v1.1-Q7.) |
| Q6 — Templates          | **Clonable**                    | Click template → forks into user's list. Originals stay untouched.                                                     |
| Q7 — Edit-mid-run       | **Run continues with snapshot** | Run already captures `expertVersionSnapshot` at start. Edit lands for next run.                                        |

### v1.1 decisions (signed off 2026-05-12, session-end)

| Q                                 | Decision                                                                                                                                                                                                                              | Rationale                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v1.1-Q1 — BYOK providers          | **6 keys: Anthropic, OpenAI, Gemini (Vertex), Groq, Fireworks, Perplexity** (Exa dropped)                                                                                                                                             | Compliance research surfaced that Exa's default-on training-on-queries posture is incompatible with analyst confidentiality, and Enterprise ZDR requires a sales touch. Joshua redirected to Perplexity (ZDR by default) for web grounding and added Vertex Gemini + Groq for inference breadth. BYOK from-go so inference-agnostic is solved in product, not just architecture. |
| v1.1-Q2 — Web grounding shape     | **Model choice, not tool injection.** Perplexity Sonar models are web-grounded natively; all other models are pure inference. No always-on web-search tool in v1.                                                                     | A model that grounds itself in the web (Perplexity Sonar / Sonar Pro) is one API call with citations included. A tool-loop wired to a search API is many calls, more code, and an extra confidentiality surface. Picking the model IS picking the grounding posture.                                                                                                             |
| v1.1-Q3 — Demo allowance          | **10 Runs × $0.50/Run hard cap = $5 max per user** (UNCHANGED)                                                                                                                                                                        | Bounds CAC at $5/user. Uses Simplesurface keys; each Run still respects the user's chosen models. After 10: bring keys.                                                                                                                                                                                                                                                          |
| v1.1-Q4 — Demo UX                 | **Progress chip from Run 1** (UNCHANGED)                                                                                                                                                                                              | Transparent counter > modal-at-Run-8 surprise. Chip lives in Studio header.                                                                                                                                                                                                                                                                                                      |
| v1.1-Q5 — Payments                | **Razorpay deferred to v1.5/v2; no v1 gate** (UNCHANGED)                                                                                                                                                                              | $20/mo subscription comes later. v1 ships BYOK-only commercially. Keeps the v1 surface tight.                                                                                                                                                                                                                                                                                    |
| v1.1-Q6 — Tool-call filter        | Model picker filters by `supportsToolCalling: true`. **All v1 models support it** (including Perplexity Sonar). Llama 3.3 70B on **Fireworks** is excluded; on **Groq** the same model supports tools, so it ships via the Groq path. | The capability check still belongs in the picker for future-proofing (v1.5 adds tool-loop machinery). Routing the Llama 3.3 70B request through Groq instead of Fireworks side-steps Fireworks' tool-calling limitation on that specific model.                                                                                                                                  |
| v1.1-Q7 — Gemini surface          | **Vertex AI (service-account JSON auth), not AI Studio (API key).**                                                                                                                                                                   | Vertex AI provides self-serve ZDR + GDPR DPA + HIPAA BAA + SOC 2 out-of-the-box. AI Studio's paid tier has weaker contractual posture. Service-account onboarding is more friction than a single API key — addressed in S7 with clear Cloud Console instructions.                                                                                                                |
| v1.1-Q8 — Fireworks `store=false` | **Gateway-enforce `store=false` on every Fireworks Response API call.** Single code path; cannot be overridden by user config.                                                                                                        | Fireworks' Response API defaults `store=true`, which retains prompts/completions for 30 days. Incompatible with analyst confidentiality. The runtime applies a provider-specific request-shaping middleware (`applyProviderGuardrails`) that forces `store=false` unconditionally on outbound Fireworks calls.                                                                   |
| v1.1-Q9 — Eval-in-canvas          | **Canvas is the eval surface; Phase E run-history demoted to support** (UNCHANGED from prior v1.1)                                                                                                                                    | Step outputs land as canvas blocks → user drops them side-by-side, marks gold, iterates. The canvas IS the eval surface. Phase E shrinks ~2 days.                                                                                                                                                                                                                                |

---

## 8. Scope by version

### v1 — Linear Expert with BYOK + web-grounded model choice (~5-6 weeks)

**Includes**

- Expert / Step / Run data model + Postgres tables + migrations
- CRUD + cost-estimate API
- Run executor (linear chain, **pure inference per step** via the existing `LlmProvider.generate()` abstraction — no tool-loop machinery in v1)
- Studio surfaces S1–S6
- BYOK Settings page S7 (`/settings/api-keys`) with **6 providers**: Anthropic, OpenAI, Gemini (Vertex), Groq, Fireworks, Perplexity (Gemini card paste UI accepts service-account JSON)
- Demo allowance: 10 free Runs × $0.50 cap on Simplesurface keys; progress chip from Run 1
- KMS-encrypted per-tenant key storage (`user_api_keys`); `resolveProviderKey()` router; per-provider request-shaping middleware (`applyProviderGuardrails`) that enforces `store=false` on every Fireworks Response API call
- Moe chat picker + inline run form (S6)
- Streaming results to chat + canvas artifact spawn (citations from Perplexity Sonar steps surface as `step_artifact` events of kind `"citation"`)
- Run history (basic list view, last 20 per Expert — supporting feature, not headline)
- **v1 model palette (7 inference models + 2 web-grounded)**:
  - **Anthropic**: Claude Sonnet 4.x (primary reasoning)
  - **OpenAI**: GPT-4o (alt reasoning)
  - **Gemini via Vertex AI**: Gemini 2.5 Flash (1M-context multimodal workhorse), Gemini 2.5 Pro (long-doc analyst)
  - **Groq**: Llama 3.1 8B Instant ($0.05/$0.08, fast-cheap default at ~840 TPS), Llama 3.3 70B Versatile ($balanced OSS at ~276 TPS) — both support tool calling on Groq
  - **Fireworks**: DeepSeek V4 Pro / Kimi K2.6 (frontier OSS unique to Fireworks)
  - **Perplexity (web-grounded)**: Sonar (low), Sonar Pro — pick these for any step that should ground its answer in current web sources; citations baked into the response
  - **Excluded**: Fireworks Llama 3.3 70B (no function-calling support on Fireworks — confirmed in R&D; routed via Groq instead, where it does support tools)
- Variable substitution: `{{variable_name}}` and `{{step_N_output}}`
- Output types: text / markdown / table / json
- Per-run hard cost cap ($1 default; BYOK keys override default to $5)
- Soft cancel
- Clonable templates (3-5 curated: Cipla earnings, EV market map, competitor scan, SWOT)
- **Eval-in-canvas** (Joshua's framing): step outputs land as canvas blocks → drop side-by-side, mark gold, iterate

**Deliberately excludes**

- Per-step **tool picker** UI (web search as opt-in tool, read_doc, read_block, write_to_doc) — **v1.5** (tool-loop machinery lands here; v1 has no tool loop)
- Branching (`if step_1_output contains X, do step_2a else step_2b`) — **v3**
- Iteration (`for each company in step_1_output, run step_2`) — **v3**
- Org-shared experts / template marketplace — **v2**
- Expert versioning UI (drafts vs published) — **v1.5**
- Run-vs-run compare UI (formal scoring rubric) — **v1.5**; eval-in-canvas covers the MVP shape
- Custom output schema authoring — **v1.5**
- **Razorpay subscription / $20/mo gate** — **v1.5/v2** (v1 ships BYOK-only commercially)

### v1.5 — Iterate & Compare + Payments + Tool Loop (~3-4 weeks after v1)

- Run-vs-run side-by-side comparison with formal scoring rubric
- Expert versioning (draft / published)
- Custom JSON Schema authoring for output type "json"
- **Razorpay payments integration** + $20/mo subscription (replaces BYOK requirement for non-key-bringing users)
- **Tool-loop machinery** + per-step tool _picker_ UI: web search as opt-in tool, read_doc, read_block, write_to_doc. (v1 has no tool loop; this is the layer that enables per-step tool config.)

### v2 — Sharing (~6-8 weeks after v1.5)

- Org-shared experts + template marketplace
- "Fork from template" UX

### v3 — Workflow Power (~8-12 weeks after v2)

- Conditional branching
- Iteration / parallel steps
- LlamaIndex VectorStoreIndex for RAG-aware steps (read workspace docs as retrieval)

---

## 9. Build estimates

Single-builder pace (Claude + sub-agents for v1):

| Track                                                                                                                   | Duration        | Notes                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend (data model + CRUD + pure-inference run executor + cost + BYOK storage + KMS + demo counter + 6 provider wires) | **~10-13 days** | Net even with prior v1.1: Vertex (service-account auth) ~+1-1.5 days; Groq + Perplexity (OpenAI-wire-compatible) ~+30 min each; Fireworks `applyProviderGuardrails` (`store=false`) ~+0.5 day. Offsets: dropping Exa always-on tool-loop wire (~-1 day) and per-Run Exa cap (~-0.5 day). Phase D simplifies — no tool loop in v1, pure inference per step. |
| Frontend (Studio routes + step editor + chat integration + Settings page (6 providers, Gemini JSON paste) + demo chip)  | **~7-9 days**   | Unchanged net: Settings page grows from 4 to 6 cards (~+0.5 day, Gemini JSON paste UI accounts for most of it); model picker adds the web-grounded tag (~+0.25 day); no `step_exa_call` UI to build saves ~0.5 day.                                                                                                                                        |
| UI verification + iteration (Joshua's verify-in-browser cadence)                                                        | ~1-2 weeks      | Per-screen as they ship. Unchanged from v1.0.                                                                                                                                                                                                                                                                                                              |

**Total v1: ~3-4 weeks engineering → ~5-6 weeks calendar** with verify cycles, using the playbook from Waves 2.0-3.0 (UI first, browser-verify, then wire). Net engineering roughly equal to the prior v1.1 estimate; the architectural simplification (web grounding as model attribute, not tool loop) absorbs the cost of two new inference providers plus Vertex's service-account auth.

---

## 10. Risks

| Risk                                                                                                   | Likelihood | Severity | Mitigation                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------ | ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Step prompt authoring is too hard for non-technical users                                              | Medium     | High     | Ship 3-5 templates; lean on "clone template, edit one field" as the primary entry path                                                                                                                                                                              |
| Cost estimates are wildly off, users surprised by actual bill                                          | Medium     | High     | Hard cap per run ($1 default, user-overridable); fail-soft when exceeded                                                                                                                                                                                            |
| Models produce invalid output for "json" or "table" types                                              | Medium     | Medium   | One automatic retry with stricter prompt; surface error clearly; v1.5 adds schema authoring                                                                                                                                                                         |
| Run execution slow on multi-step experts                                                               | Medium     | Medium   | Stream every step to chat as it completes; user sees progress                                                                                                                                                                                                       |
| Step output → canvas block layout conflicts                                                            | Medium     | Low      | Reuse existing canvas-block spawning logic; offset position per artifact                                                                                                                                                                                            |
| Expert sharing requested in v1                                                                         | High       | Medium   | Defer firmly to v2; communicate clearly in product copy                                                                                                                                                                                                             |
| "Why isn't there a free-text mode?" — user wants Moe to just chat                                      | High       | Low      | Free-form chat stays as-is; Expert picker is _additive_, not a replacement                                                                                                                                                                                          |
| BYOK key validation race (mid-Run discovery of bad key)                                                | Medium     | High     | **Validate at save time** (1-token ping for LLM providers; service-account JSON structure check + Vertex `generateContent` ping for Gemini). Re-validate at run-start; fail fast with clear message.                                                                |
| Demo abuse via multi-account                                                                           | Medium     | Medium   | Acceptance: $5/user CAC ceiling. Don't add anti-abuse plumbing in v1; revisit if signups skew on demo runs.                                                                                                                                                         |
| Tool-call capability mismatch (user picks a model that doesn't support tool calling)                   | Low        | Low      | v1 runtime is pure inference; tool-call filter is still in the picker as future-proofing for v1.5. Llama 3.3 70B excluded from the Fireworks path; included via Groq.                                                                                               |
| Provider routing collision (silent fallback to Simplesurface keys when user has BYOK partially set up) | Low        | High     | `resolveProviderKey()` is "all-BYOK OR all-demo" per Run, never mixes. Picker disables provider-mismatched models at run-start.                                                                                                                                     |
| Gemini Vertex service-account onboarding friction                                                      | Medium     | Medium   | Service-account JSON is more complex for users than a single API key. Mitigation: very clear S7 paste-field instructions + link to Google Cloud Console step-by-step + structural validation before any Vertex ping (so structural errors don't burn a quota call). |
| Groq DPDP posture unverified for Indian users                                                          | Medium     | Medium   | Groq lists SOC 2 II + GDPR + HIPAA but doesn't explicitly list DPDP. Mitigation: legal review post-v1, or geo-block India users from the Groq option until clarified. Tracked in §13 follow-ups.                                                                    |
| Fireworks `store=true` default leaks prompts/completions                                               | Low        | High     | Fireworks Response API retains prompts for 30 days unless `store=false`. Mitigation: gateway-enforce `store=false` in `applyProviderGuardrails` — single code path, cannot be overridden by user config. Integration test inspects the outbound request body.       |

---

## 11. Success metrics

Two weeks after v1 ships:

- **Adoption**: % of analysts who've authored at least one Expert (target: >40%)
- **Reuse**: avg # of Runs per Expert (>3 = product-market fit signal)
- **Cost ratio**: median Run cost relative to free-form chat for similar output (lower = analyst is getting more efficient)
- **Edit cadence**: % of Experts edited within 7 days of creation (proxy for iteration loop working; target: >50%)

If adoption is <20% after 4 weeks, the picker UX is wrong. If reuse is <2 per Expert, the workflow doesn't repeat the way we predicted. Either triggers a UX redesign before v2 scope.

---

## 12. What this displaces from prior plans

- **"Moe inference-agnostic refactor"** research doc → fully absorbed in v1.1 with more scope than the v1.0 framing carried: BYOK is the inference-agnostic _surface_ (model picker + key picker), **five inference providers** (Anthropic, OpenAI, Vertex Gemini, Groq, Fireworks) are v1 user-pickable from-go, per-step model + provider control is the headline differentiator, and **web grounding is a model attribute** rather than a tool. The earlier R&D agent reports that pointed at Exa as the always-on web layer remain useful as research-only signal — they surfaced the "every step should be able to ground itself" UX requirement; we solved it via Perplexity-as-model (1 API call, ZDR-default, citations included) instead of Exa-as-tool (many calls, training-on-queries by default, sales-touch ZDR). The whole refactor's spirit ships in v1 rather than spread across v1/v1.5/v2.
- **Sprint 35 Moe redesign Phases C/D/E** (never shipped) → C (skill progress in chat) and D (inline artifact previews) are subsumed by Moe Studio's step progress + artifact streaming. E (canvas → Moe nav for run history) stays as a v1.5 follow-up.
- **Eval-harness ask** → replaced by **eval-in-canvas**: step outputs land as canvas blocks → user drops them side-by-side, marks gold, iterates. Phase E run-history is supporting infrastructure, not the headline. v1.5 layers a formal scoring rubric on top.
- **Moe BYOK ticket (was v2)** → ships in v1.

---

## 13. Execution plan post-spec-commit

1. **Recon agents** — 4 parallel sub-agents map the specific v1 surfaces:
   - Skill runtime (`apps/api/src/skills/_runtime.ts`, `_runtime/anthropic-config.ts`, `model-resolver.ts`)
   - Moe panel UI components (`apps/web/components/workspace/moe-*.tsx`)
   - Cost-caps + telemetry (`apps/api/src/lib/cost-caps.ts`, langfuse usage)
   - Persona + plugin registry (`apps/api/src/personas`, `apps/api/src/plugins/registry.ts`)
2. **Synthesis** — Claude consolidates recon output into a build plan keyed against this spec
3. **UI-first builds** — same cadence as Waves 2.0-3.0: ship UI with stub wiring, Joshua verifies in browser, iterate, then wire
4. **Per-surface PRs** — one PR per Studio surface (S1 → S6) so each ships independently
