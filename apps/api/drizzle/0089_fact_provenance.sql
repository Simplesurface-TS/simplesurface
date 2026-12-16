-- Redesign PR-10 — three-state provenance on workspace_facts.
--
-- A knowledge-graph fact is Found (stated in a source), Derived (computed from
-- Found values via compute_metric), or Assumed (a proxy/assumption). NULL =
-- legacy (pre-PR-10) rows, treated as Found. `derivation` records how a Derived
-- value was computed ({ formula, inputs, computedAt }) so it stays auditable.

ALTER TABLE workspace_facts ADD COLUMN IF NOT EXISTS provenance varchar(10);

--> statement-breakpoint

ALTER TABLE workspace_facts ADD COLUMN IF NOT EXISTS derivation jsonb;
