-- Migration 0035: Phase F1 — seed 5 first-party "simplesurface-Moe" Experts.
--
-- These are the curated Experts users see in the "Simplesurface
-- Experts" section of Studio Home. Each one is locked (read-only) and
-- owned by a sentinel `simplesurface-system` user. The user-facing
-- value prop is twofold:
--
--   1. Out-of-the-box utility — they work today, with realistic
--      prompts and the right model picked for each step.
--   2. Pedagogical reference — users READ the prompts to learn how
--      to write their own (the system prompts are the canonical
--      prompt-engineering textbook we ship with the product).
--
-- The 5 Experts ship in this order on Studio Home (official_seq):
--   1. Competitor Scan       — Perplexity Sonar (web research)
--   2. Market Sizing         — Sonar + Claude Sonnet 4.6 (research + synth)
--   3. Research Brief        — Sonar + Claude Sonnet 4.6 (multi-source brief)
--   4. SWOT Analysis         — Claude Sonnet 4.6 (structured reasoning)
--   5. Procurement Sourcing  — Sonar + Gemini 2.5 Pro (research + scoring)
--
-- Idempotency: every INSERT uses `ON CONFLICT (id) DO NOTHING` so a
-- re-run on a caught-up DB is a no-op. Stable UUIDs (not gen_random)
-- so future migrations can reference these rows without lookups.

-- ────────────────────────────────────────────────────────────────
-- 1. Sentinel system user — owns all official Experts.
-- ────────────────────────────────────────────────────────────────
--
-- The handler's `assertOwnership` check (eq(ownerUserId, callerId))
-- naturally fails for non-system callers — that's intentional.
-- Official Experts are visible to ALL users via a separate
-- official-pass on the list endpoint; only the system user could in
-- theory mutate them, and there's no UI surface that lets anyone log
-- in as that user.
INSERT INTO users (id, email, name, clerk_user_id, role, is_admin)
VALUES (
  '00000000-0000-0000-0000-00000000f00d',
  'simplesurface-system@blitz.internal',
  'Simplesurface',
  'system_official_experts',
  'admin',
  true
)
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- Expert 1 of 5: Competitor Scan
-- ────────────────────────────────────────────────────────────────
INSERT INTO moe_experts (
  id, owner_user_id, name, description, persona_blurb,
  estimated_cost_usd, is_official, is_locked, official_seq
)
VALUES (
  '00000000-0000-0000-0001-000000000001',
  '00000000-0000-0000-0000-00000000f00d',
  'Competitor Scan',
  'Given a company, returns the 5 most direct competitors with one-line descriptions and source citations.',
  'A competitive-intelligence analyst who returns concrete competitor names backed by citations from credible sources. No padding, no speculation.',
  0.05, true, true, 1
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_expert_variables (id, expert_id, name, label, description, type, required, order_index)
VALUES (
  '00000000-0000-0000-0001-000000010001',
  '00000000-0000-0000-0001-000000000001',
  'company_name', 'Company name',
  'The full legal name of the company you want competitors for (e.g. "Stripe Inc." or "Cipla Ltd").',
  'text', true, 0
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_steps (
  id, expert_id, order_index, name, system_prompt, model_id,
  output_type, output_actions, max_output_tokens
)
VALUES (
  '00000000-0000-0000-0001-000000020001',
  '00000000-0000-0000-0001-000000000001',
  0, 'Find competitors',
  E'You are a competitive-intelligence analyst.\n\nFind the 5 most direct competitors to "{{company_name}}". For each competitor, return:\n  - name (full legal name)\n  - one-sentence description (what they sell, to whom)\n  - citation URL from a credible source (news article, market report, the competitor''s own site, or a public filing — NOT a content farm)\n\nOrder by directness of competition — the most head-to-head competitor first. If you cannot find 5 credible competitors, return fewer rather than padding the list with adjacent or aspirational rivals.\n\nReturn ONLY the list, formatted as markdown:\n\n1. **[Name]** — [description]. [Source](URL)\n2. ...',
  'perplexity-sonar',
  'markdown',
  '[{"kind":"chat"}]'::jsonb,
  2048
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- Expert 2 of 5: Market Sizing
-- Two steps: gather data points (web-grounded), then synthesise TAM/SAM/SOM.
-- ────────────────────────────────────────────────────────────────
INSERT INTO moe_experts (
  id, owner_user_id, name, description, persona_blurb,
  estimated_cost_usd, is_official, is_locked, official_seq
)
VALUES (
  '00000000-0000-0000-0001-000000000002',
  '00000000-0000-0000-0000-00000000f00d',
  'Market Sizing',
  'Builds a defensible TAM / SAM / SOM for any market segment, with citations and explicit assumptions.',
  'A market analyst who builds TAM / SAM / SOM from public data, names every assumption, and refuses to invent numbers when sources do not exist.',
  0.18, true, true, 2
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_expert_variables (id, expert_id, name, label, description, type, required, order_index)
VALUES
  (
    '00000000-0000-0000-0002-000000010001',
    '00000000-0000-0000-0001-000000000002',
    'market_segment', 'Market segment',
    'The market to size. Be specific: "EV charging operators in India" beats "EV market".',
    'text', true, 0
  ),
  (
    '00000000-0000-0000-0002-000000010002',
    '00000000-0000-0000-0001-000000000002',
    'reporting_year', 'Reporting year',
    'Year the sizing should reflect (e.g. "FY26"). Defaults to the current year if blank.',
    'text', false, 1
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_steps (
  id, expert_id, order_index, name, system_prompt, model_id,
  output_type, output_actions, max_output_tokens
)
VALUES
  (
    '00000000-0000-0000-0002-000000020001',
    '00000000-0000-0000-0001-000000000002',
    0, 'Gather data points',
    E'You are gathering raw market data for "{{market_segment}}" for the year {{reporting_year}}.\n\nFind and report:\n  - total addressable market (TAM) figures from credible industry reports\n  - relevant penetration / adoption rates\n  - growth rates (CAGR) where available\n  - notable players and their reported revenue or volume\n\nFor each data point, include the source URL and the publication date. Prefer primary sources (industry reports, regulatory filings, official statistics) over aggregator blogs. If a data point is contested across sources, return BOTH and flag the discrepancy.\n\nReturn the findings as a structured list — do NOT synthesise yet. The next step will do the TAM/SAM/SOM math.',
    'perplexity-sonar-pro',
    'markdown',
    '[{"kind":"chat"}]'::jsonb,
    3072
  ),
  (
    '00000000-0000-0000-0002-000000020002',
    '00000000-0000-0000-0001-000000000002',
    1, 'Synthesise TAM / SAM / SOM',
    E'Using the data points from the previous step, build a defensible TAM / SAM / SOM for "{{market_segment}}" in {{reporting_year}}.\n\nStructure your response as:\n\n## TAM (Total Addressable Market)\n[Figure] [Currency] — [one-sentence rationale]\nAssumptions:\n  - [explicit assumption #1]\n  - [explicit assumption #2]\n\n## SAM (Serviceable Addressable Market)\n[Figure] — [rationale: which slice of TAM and why]\n\n## SOM (Serviceable Obtainable Market)\n[Figure] — [rationale: a credible 3-5 year capture share]\n\n## Sensitivity\nWhich assumption, if wrong, would change the SOM most? Show the swing (e.g. "if penetration is 5% instead of 10%, SOM falls from $X to $Y").\n\nRules:\n  - Cite the source data point next to every figure you use.\n  - Name every assumption explicitly. Do not bury them.\n  - If the data is too thin to justify a number, say so and stop — do NOT invent.',
    'claude-sonnet-4-6',
    'markdown',
    '[{"kind":"chat"},{"kind":"canvas_block"}]'::jsonb,
    4096
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- Expert 3 of 5: Research Brief
-- Two steps: gather multi-source evidence, then write the brief.
-- ────────────────────────────────────────────────────────────────
INSERT INTO moe_experts (
  id, owner_user_id, name, description, persona_blurb,
  estimated_cost_usd, is_official, is_locked, official_seq
)
VALUES (
  '00000000-0000-0000-0001-000000000003',
  '00000000-0000-0000-0000-00000000f00d',
  'Research Brief',
  'Produces a ~1500-word research brief on any topic, with inline citations and a sources appendix.',
  'A research-desk analyst who synthesises a defensible brief from multiple sources, surfaces disagreement honestly, and never asserts a fact without a citation.',
  0.15, true, true, 3
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_expert_variables (id, expert_id, name, label, description, type, required, order_index)
VALUES
  (
    '00000000-0000-0000-0003-000000010001',
    '00000000-0000-0000-0001-000000000003',
    'topic', 'Topic',
    'What should the brief cover? Be specific — "what is the state of solid-state battery commercialisation in 2026" beats "batteries".',
    'long_text', true, 0
  ),
  (
    '00000000-0000-0000-0003-000000010002',
    '00000000-0000-0000-0001-000000000003',
    'audience', 'Audience',
    'Who is the brief for? (e.g. "the CIO of a $500M family office") — shapes the tone and depth.',
    'text', false, 1
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_steps (
  id, expert_id, order_index, name, system_prompt, model_id,
  output_type, output_actions, max_output_tokens
)
VALUES
  (
    '00000000-0000-0000-0003-000000020001',
    '00000000-0000-0000-0001-000000000003',
    0, 'Gather sources',
    E'You are gathering source material for a research brief on:\n\n  "{{topic}}"\n\nFind 8-12 credible sources covering the topic. For each source, return:\n  - URL\n  - publication date\n  - source type (peer-reviewed paper, industry report, news article, regulatory filing, expert interview, etc.)\n  - 2-3 sentence summary of what this source contributes\n  - one direct quote (if relevant) with its location in the source\n\nPrefer primary sources, recent publications (within 2 years where the topic is fast-moving), and a mix of perspectives. Flag any source where you cannot verify authorship or methodology.\n\nReturn the findings as a numbered list. The next step will write the brief using these sources.',
    'perplexity-sonar-pro',
    'markdown',
    '[{"kind":"chat"}]'::jsonb,
    4096
  ),
  (
    '00000000-0000-0000-0003-000000020002',
    '00000000-0000-0000-0001-000000000003',
    1, 'Write the brief',
    E'Using the sources from the previous step, write a ~1500-word research brief on:\n\n  "{{topic}}"\n\nAudience: {{audience}}\n\nStructure:\n  1. TL;DR (3-5 bullet points — what the audience needs to know first)\n  2. Background (the setup, 1-2 paragraphs)\n  3. Current state (the meat — 4-6 paragraphs covering the key dimensions)\n  4. Areas of disagreement (where credible sources disagree, with both sides)\n  5. What to watch next (2-3 forward-looking items)\n  6. Sources appendix (numbered list of every source cited)\n\nRules:\n  - Cite inline as [n] where n is the source index from the appendix.\n  - Every factual claim needs a citation. Editorial framing does not.\n  - Where sources disagree, surface BOTH views in §4 — do not pick a winner unless one is clearly stronger and you can explain why.\n  - Match the tone to the audience: a CIO brief reads different from a regulator brief.',
    'claude-sonnet-4-6',
    'markdown',
    '[{"kind":"chat"},{"kind":"canvas_block"},{"kind":"doc_insert"}]'::jsonb,
    8192
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- Expert 4 of 5: SWOT Analysis
-- One step: structured reasoning. Claude Sonnet 4.6 for the synthesis.
-- ────────────────────────────────────────────────────────────────
INSERT INTO moe_experts (
  id, owner_user_id, name, description, persona_blurb,
  estimated_cost_usd, is_official, is_locked, official_seq
)
VALUES (
  '00000000-0000-0000-0001-000000000004',
  '00000000-0000-0000-0000-00000000f00d',
  'SWOT Analysis',
  'Produces a structured SWOT for a company with evidence behind every cell — no hand-waving.',
  'A strategy analyst who treats a SWOT as a discipline, not a vibe check: every Strength / Weakness / Opportunity / Threat must be backed by a concrete data point or a named market dynamic.',
  0.08, true, true, 4
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_expert_variables (id, expert_id, name, label, description, type, required, order_index)
VALUES
  (
    '00000000-0000-0000-0004-000000010001',
    '00000000-0000-0000-0001-000000000004',
    'company_name', 'Company name',
    'The full legal name of the company you want a SWOT for.',
    'text', true, 0
  ),
  (
    '00000000-0000-0000-0004-000000010002',
    '00000000-0000-0000-0001-000000000004',
    'business_focus', 'Business focus',
    'Optional — narrow the SWOT to a specific business unit, product line, or geography. Leave blank for the full company.',
    'long_text', false, 1
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_steps (
  id, expert_id, order_index, name, system_prompt, model_id,
  output_type, output_actions, max_output_tokens
)
VALUES (
  '00000000-0000-0000-0004-000000020001',
  '00000000-0000-0000-0001-000000000004',
  0, 'Build the SWOT',
  E'Produce a structured SWOT analysis for:\n\n  Company: {{company_name}}\n  Focus: {{business_focus}}\n\nFor EACH of the four quadrants, return 3-5 entries. Each entry must follow this shape:\n\n  - **[Title]** — [1-2 sentence explanation]. **Evidence:** [specific data point, recent event, named competitor dynamic, or regulatory fact — NOT a generic claim].\n\nRules for each quadrant:\n  - **Strengths** — internal, durable advantages. NOT "good leadership" or "strong brand" without specifics.\n  - **Weaknesses** — internal, structural gaps. NOT "could improve marketing" — say WHAT gap and WHY it bites.\n  - **Opportunities** — external trends the company could plausibly capture in the next 2-3 years. Tie each to a market signal.\n  - **Threats** — external risks with a credible mechanism of harm. Name the actor or the trend; don''t hand-wave "competition".\n\nFormat the output as four headed sections (## Strengths, ## Weaknesses, ## Opportunities, ## Threats) — each section a bulleted list of entries.\n\nClose with a 2-3 sentence **Bottom line** paragraph: what the SWOT actually implies for the company''s strategic priorities. This is the analyst''s take — not a recap.',
  'claude-sonnet-4-6',
  'markdown',
  '[{"kind":"chat"},{"kind":"canvas_block"}]'::jsonb,
  4096
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

-- ────────────────────────────────────────────────────────────────
-- Expert 5 of 5: Procurement Sourcing
-- Two steps: find candidate suppliers (web-grounded), then score them.
-- ────────────────────────────────────────────────────────────────
INSERT INTO moe_experts (
  id, owner_user_id, name, description, persona_blurb,
  estimated_cost_usd, is_official, is_locked, official_seq
)
VALUES (
  '00000000-0000-0000-0001-000000000005',
  '00000000-0000-0000-0000-00000000f00d',
  'Procurement Sourcing',
  'Finds suppliers for a given category and scores each on price, lead-time, certifications, and stability.',
  'A procurement analyst who builds a shortlist of credible suppliers, then scores each one on the dimensions that matter — not the dimensions that flatter the obvious incumbent.',
  0.16, true, true, 5
) ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_expert_variables (id, expert_id, name, label, description, type, required, order_index)
VALUES
  (
    '00000000-0000-0000-0005-000000010001',
    '00000000-0000-0000-0001-000000000005',
    'category', 'Category to source',
    'The category, product, or service you need suppliers for (e.g. "industrial-grade lithium iron phosphate cells for stationary storage").',
    'long_text', true, 0
  ),
  (
    '00000000-0000-0000-0005-000000010002',
    '00000000-0000-0000-0001-000000000005',
    'region', 'Region or geography',
    'Constrain to a region (e.g. "India + ASEAN") or leave blank for global.',
    'text', false, 1
  ),
  (
    '00000000-0000-0000-0005-000000010003',
    '00000000-0000-0000-0001-000000000005',
    'must_haves', 'Must-have criteria',
    'Hard requirements — certifications, capacity floors, delivery SLAs, ESG constraints. One per line.',
    'long_text', false, 2
  )
ON CONFLICT (id) DO NOTHING;

--> statement-breakpoint

INSERT INTO moe_steps (
  id, expert_id, order_index, name, system_prompt, model_id,
  output_type, output_actions, max_output_tokens
)
VALUES
  (
    '00000000-0000-0000-0005-000000020001',
    '00000000-0000-0000-0001-000000000005',
    0, 'Find candidate suppliers',
    E'You are a procurement researcher. Find 8-12 credible suppliers for:\n\n  Category: {{category}}\n  Region: {{region}}\n  Must-haves: {{must_haves}}\n\nFor each candidate supplier, return:\n  - company name + HQ location\n  - one-sentence description of their relevant capability\n  - source URL (their own site, an industry directory, a recent procurement award announcement, or a regulatory listing)\n  - any of the must-haves that are explicitly evidenced in the source\n\nExclude suppliers where you cannot find ANY public evidence of the relevant capability. Better to return 6 verified candidates than 12 padded ones.\n\nReturn as a numbered list. The next step will score them.',
    'perplexity-sonar-pro',
    'markdown',
    '[{"kind":"chat"}]'::jsonb,
    4096
  ),
  (
    '00000000-0000-0000-0005-000000020002',
    '00000000-0000-0000-0001-000000000005',
    1, 'Score the shortlist',
    E'Using the candidate suppliers from the previous step, build a comparison table scoring each on:\n\n  - **Price posture** — 1 (premium) / 2 (mid-market) / 3 (cost leader). Note: based on public signal, not direct quote.\n  - **Lead-time** — typical or published lead-time; "unknown" if not surfaced.\n  - **Certifications** — list relevant certifications evidenced in the previous step (e.g. ISO 9001, IEC standards). Empty if none found.\n  - **Stability** — 1 (concern: recent restructuring / financial distress / capacity issues) / 2 (no signal either way) / 3 (strong: established, financially healthy, no red flags).\n  - **Must-have fit** — how many of the user''s must-have criteria are evidenced (0, 1, 2, ...).\n  - **Notes** — one-sentence editorial: what would a procurement manager actually flag here?\n\nReturn as a markdown table. After the table, write a **Bottom line** paragraph: which 2-3 suppliers should advance to RFQ, and why. If the user''s must-haves cannot be met by any candidate, say so plainly.',
    'gemini-2.5-pro',
    'table',
    '[{"kind":"chat"},{"kind":"canvas_block"}]'::jsonb,
    4096
  )
ON CONFLICT (id) DO NOTHING;
