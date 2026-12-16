"use client";

/**
 * AIProvenanceShell — the ONE provenance chrome for AI-touched canvas blocks.
 *
 * Phase 8 / Inc 8.2 unified the canvas's two live provenance chromes into
 * this single shell, discriminated by a `provenance` prop:
 *
 *   - `kind: "skill-run"` — a block materialized by a skill run (research /
 *     market-sizing / swot / dataset-build). Carries `skillRunId` → full
 *     footer (cost · duration · model · verified-source chip · narration ·
 *     rerun) + a feedback row.
 *   - `kind: "moe-spawn"` — a block Moe spawned in chat via
 *     `spawn_canvas_block` / `generate_image`. Carries `sessionId +
 *     sourceMessageSequenceNum` (NO skillRunId) → a light eyebrow strip with
 *     a "Find in chat" button that opens the chat at the originating message.
 *
 * # Why one shell, render-by-presence (not stub-and-disable)
 *
 * Pre-8.2 these were two components (AIProvenanceShell + the lighter
 * MoeProvenanceStrip) plus a third dead one (the agentResult node, deleted
 * in 8.2a) — three drift surfaces. Folding them into one shell means a
 * single place owns the chrome. Crucially the two modes render only the
 * affordances their provenance actually supports — a Moe-spawn block has no
 * per-block cost (whole-turn cost lives in the chat thread), no skill rerun,
 * no block-level feedback, so those are ABSENT, not stubbed-out-and-disabled
 * (disabled buttons that confuse on hover were the anti-pattern that
 * justified the separate strip). The discriminated union makes a
 * half-populated shell unrepresentable at the type level.
 *
 * The confidence badge is shared across both modes: a Moe-spawn block does
 * not carry `verification` today, but the moment the spawn path runs the
 * verifier (a future increment) the badge lights up with zero shell change.
 *
 * # Composition
 *
 * The shell does NOT own hover/select/drag chrome — the consumer wraps it in
 * BlockShell (the universal interaction chrome). The shell renders inside the
 * BlockShell child slot and carries only the provenance metadata.
 *
 * # Past learnings carried forward
 *
 * - Sprint 16.5 §3.5 Day 4 — feedback hydration on canvas mount (skill-run
 *   only; one fetch per skillRunId).
 * - Sprint 17.7 — RerunSkillButton stays a separate component (its own SSE
 *   wiring); the shell renders it in the standard footer position.
 * - Sprint 12.6 (D2.9) — the shell renders metadata that came from
 *   skill_runs; it does NOT mutate skill_runs. Mutations happen via the SSE
 *   bridge + feedback POST.
 * - Citation-Parity M4 (2026-05-22) — the Moe-spawn "Find in chat" navigation
 *   (openMoeWithContext with a {runId, sequenceNum} navHint), folded in here
 *   from the retired MoeProvenanceStrip.
 */

import { type CSSProperties, type ReactNode } from "react";
import type { BlockVerification } from "@simplesurface/shared";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { RevealToggleButton } from "@/components/canvas/nodes/_block-shared/reveal-toggle-button";

const SHOW_MODEL_PROVENANCE = process.env.NEXT_PUBLIC_SHOW_MODEL_LABELS === "true";

/* ── Format helpers (mirror the legacy result-table nodes) ──── */

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s - m * 60);
  return `${m}m ${rem}s`;
}

/* ── Confidence tier display: REMOVED (Moe UX audit / trust-spine PR) ──
 *
 * The canvas previously rendered a calibrated-confidence TIER badge
 * (High / Grounded / Tentative + an "Xg/Y" grounding-density). It was
 * removed by owner decision: the tier was self-undercutting (capped so it
 * could never read "High", and a "Tentative · 0/3" badge sat beside a
 * "2 verified" chip — a visible contradiction, audit F39/F161). The
 * analyst verifies trust by reading the SOURCES, not a computed label —
 * so the source chip below (which opens the narration + source list) is
 * the trust signal, and the coarse tier is gone.
 *
 * Note: only the canvas DISPLAY was removed. The backend verifier still
 * computes `verification.confidence` — it powers the research refusal gate
 * and Moe's model-facing caveats — and `verification.verifiedSourceCount`
 * still drives the "N sources" chip. `BlockVerification` therefore
 * stays on the provenance union.
 */

/* ── Provenance discriminator ───────────────────────────────── */

/**
 * The two live provenance shapes a canvas block can carry. The shell
 * renders by `kind`; the union makes a half-populated shell (e.g. a
 * skill-run with no cost, or a Moe-spawn with a skillRunId)
 * unrepresentable.
 */
export type BlockProvenance =
  | {
      kind: "skill-run";
      /** The skill_runs.id this block was spawned from. Drives feedback +
       *  rerun + narration. */
      runId: string;
      /** Skill name — drives the title-bar badge + the rerun POST endpoint. */
      skillName: "research" | "market-sizing" | "swot" | "dataset-build";
      /** Cost in USD (footer). */
      costUsd: number;
      /** Wall-clock duration in ms (footer). */
      durationMs: number;
      /** Model identifier (footer). Optional in legacy rows. */
      modelId?: string;
      /** ISO completion timestamp. Reserved for the narration header. */
      completedAt?: string;
      /**
       * Distinct sources scraped. When {@link verification} is present this
       * count IS the verified distinct-source count and the chip relabels
       * to "N sources". 0/undefined hides the chip.
       */
      sourcesScraped?: number;
      /**
       * Phase 8 / Inc 8.1 — trust-spine confidence + evidence density.
       * Renders the semantic confidence badge + relabels the source chip.
       */
      verification?: BlockVerification;
    }
  | {
      kind: "moe-spawn";
      /** Moe run id (sessions-store `currentRunId` target) — the Ask-Moe
       *  click navigates the chat to this run. */
      sessionId: string;
      /** `moeMessages.sequenceNum` of the assistant message that spawned this
       *  block — the chat scrolls to + flashes it after switching runs. */
      sourceMessageSequenceNum: number;
      /** False for a picture the analyst put on the canvas: it links to its chat message and is not Moe's, so no "Moe" eyebrow. */
      madeByMoe?: boolean;
      /**
       * Forward-compat: Moe-spawn blocks do not carry verification today, but
       * the moment `spawn_canvas_block` runs the verifier the same badge
       * lights up with no shell change.
       */
      verification?: BlockVerification;
    };

/** The block types whose node draws the moe-spawn header for a block that carries its chat message. */
const MOE_HEADER_TYPES: ReadonlySet<string> = new Set(["text", "table", "note", "code", "image"]);

/**
 * True when the block's node wraps it in the moe-spawn header ("Moe", its title, Find in chat): a Moe block of a type
 * that draws one, carrying its run and message number, and no skill-run provenance (that shell wins). The block
 * shell's own small "Moe" chip stays off then, so the header doesn't say it twice.
 */
export function drawsMoeHeader(block: { type: string; data: unknown }): boolean {
  const data = block.data as {
    sessionId?: unknown;
    sourceMessageSequenceNum?: unknown;
    aiProvenance?: unknown;
  };
  return (
    MOE_HEADER_TYPES.has(block.type) &&
    !data.aiProvenance &&
    typeof data.sessionId === "string" &&
    data.sessionId.length > 0 &&
    typeof data.sourceMessageSequenceNum === "number"
  );
}

/* ── Props ──────────────────────────────────────────────────── */

export interface AIProvenanceShellProps {
  /** Canvas block id — used by feedback/rerun + label-click routing. */
  blockId: string;
  /**
   * Title shown in the metadata strip (e.g. "EV charging — India"). Optional:
   * Moe-spawn blocks may have no title (the body carries the content); the
   * strip then renders just the eyebrow + Ask-Moe.
   */
  title?: string;
  /** Which provenance this block carries — drives the entire render. */
  provenance: BlockProvenance;
  /**
   * Optional right-aligned slot inside the (skill-run) title bar — e.g. the
   * market-sizing methodology chip. Rendered after the title. Use sparingly.
   */
  titleEndSlot?: ReactNode;
  /** The user-primitive block render (TableBlock / TextBlock / …). */
  children: ReactNode;
  /**
   * When true (locked block), the rerun + feedback affordances are
   * suppressed — locked is the user's "freeze this artifact" signal.
   * Only meaningful in skill-run mode.
   */
  locked?: boolean;
  /**
   * "Reveal" — double-clicking the title bar toggles a consumer-owned
   * auto-grow-past-the-stored-size state (see table-block-node's
   * `revealed` field). Optional: only consumers whose child render
   * supports a revealed state pass this; the shell itself owns no
   * reveal state of its own. When provided, the shell also renders a
   * `RevealToggleButton` in the title bar — the keyboard/screen-reader-
   * accessible equivalent of the double-click.
   */
  onTitleBarDoubleClick?: () => void;
  /** Current reveal state — drives the RevealToggleButton's icon/label. Only meaningful alongside `onTitleBarDoubleClick`. */
  revealed?: boolean;
}

/* ── Shared title-bar eyebrow + title styles ─────────────────── */

const EYEBROW_STYLE: CSSProperties = {
  fontFamily: '"Inter", sans-serif',
  fontSize: 11,
  fontWeight: 600,
  color: "var(--color-ink-light)",
  textTransform: "uppercase",
  letterSpacing: "0.06em",
};

/* ── Component ──────────────────────────────────────────────── */

// The shell fills its block, and the title bar (and the skill-run footer) take their natural height. The body gets
// the rest, so the wrapped table or chart, sized at 100%, never runs past the block's edge.
// The one column is the block's own width: left to size itself, it grows to a one-line title and the block overflows
// its stored size (H7), so the title clips instead.
const FILL_TITLE_BODY: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr)",
  gridTemplateRows: "auto minmax(0, 1fr)",
  width: "100%",
  height: "100%",
};
const FILL_TITLE_BODY_META: CSSProperties = {
  ...FILL_TITLE_BODY,
  gridTemplateRows: "auto minmax(0, 1fr) auto",
};
const BODY: CSSProperties = { minWidth: 0, minHeight: 0 };

export function AIProvenanceShell({
  blockId,
  title,
  provenance,
  titleEndSlot,
  children,
  onTitleBarDoubleClick,
  revealed,
}: AIProvenanceShellProps) {
  // The active workspace + Moe-spawn "Find in chat" navigation.
  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);

  // skill-run identifier; null in moe-spawn mode. Skill runs are legacy
  // (the skills system was removed in PR-DEL), so the skill-run footer is now
  // a STATIC read-only metadata strip — no rerun / feedback / narration (those
  // endpoints are gone). Persisted legacy skill-result blocks still render.
  const runId = provenance.kind === "skill-run" ? provenance.runId : null;
  const verification = provenance.verification;

  /* ── Moe-spawn mode — light eyebrow strip + Find in chat ────── */
  if (provenance.kind === "moe-spawn") {
    const { sessionId, sourceMessageSequenceNum } = provenance;
    const handleFindInChat = () => {
      openMoeWithContext({ source: "block", blockId, label: title ?? "" }, undefined, {
        runId: sessionId,
        sequenceNum: sourceMessageSequenceNum,
      });
    };
    return (
      <div
        data-testid="ai-provenance-shell"
        data-block-id={blockId}
        data-session-id={sessionId}
        style={FILL_TITLE_BODY}
      >
        {/* Mouse-only power-user shortcut (onDoubleClick below); the
            RevealToggleButton rendered inside (when onTitleBarDoubleClick is
            provided) is the real keyboard/screen-reader-accessible control. */}
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 12px",
            borderBottom: "1px solid var(--color-block-divider)",
            background: "var(--color-paper-cream, var(--color-block-bg-alt))",
            minHeight: 28,
            minWidth: 0,
          }}
          data-testid="ai-provenance-title-bar"
          onDoubleClick={onTitleBarDoubleClick}
        >
          {provenance.madeByMoe !== false && <span style={EYEBROW_STYLE}>Moe</span>}
          {title ? (
            <span
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 13,
                color: "var(--color-ink-dark)",
                lineHeight: 1.2,
                marginLeft: 4,
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={title}
              data-testid="ai-provenance-title"
            >
              {title}
            </span>
          ) : (
            <span style={{ flex: 1 }} />
          )}
          {onTitleBarDoubleClick && (
            <RevealToggleButton revealed={!!revealed} onToggle={onTitleBarDoubleClick} />
          )}
          <button
            type="button"
            onClick={handleFindInChat}
            data-testid="ai-provenance-ask-moe"
            aria-label="Find this artifact in chat"
            title="Find this artifact in chat"
            style={{
              fontFamily: '"Inter", sans-serif',
              fontSize: 10,
              fontWeight: 600,
              color: "var(--color-ink-medium)",
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              border: "1px solid var(--color-paper-parchment, #e6e1d6)",
              background: "transparent",
              borderRadius: 2,
              padding: "2px 8px",
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            Find in chat
          </button>
        </div>
        <div style={BODY}>{children}</div>
      </div>
    );
  }

  /* ── Skill-run mode — full chrome ───────────────────────────── */
  const { skillName, durationMs, modelId, sourcesScraped } = provenance;
  const skillBadgeLabel =
    skillName === "research"
      ? "Research result"
      : skillName === "market-sizing"
        ? "Market sizing"
        : skillName === "dataset-build"
          ? "Dataset"
          : "SWOT";

  return (
    <div
      data-testid="ai-provenance-shell"
      data-block-id={blockId}
      data-run-id={runId ?? undefined}
      style={FILL_TITLE_BODY_META}
    >
      {/* ── Title bar ────────────────────────────────────────────
          Skill badge (uppercase eyebrow) + serif title. Mirrors the
          legacy result-table title rows so the visual identity stays
          stable through migration. */}
      {/* Mouse-only power-user shortcut (onDoubleClick below); the
          RevealToggleButton rendered inside (when onTitleBarDoubleClick is
          provided) is the real keyboard/screen-reader-accessible control. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderBottom: "1px solid var(--color-block-divider)",
          background: "var(--color-paper-cream, var(--color-block-bg-alt))",
          minHeight: 30,
          minWidth: 0,
        }}
        data-testid="ai-provenance-title-bar"
        onDoubleClick={onTitleBarDoubleClick}
      >
        <span style={EYEBROW_STYLE}>{skillBadgeLabel}</span>
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontSize: 16,
            color: "var(--color-ink-dark)",
            lineHeight: 1.2,
            marginLeft: 4,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={title}
          data-testid="ai-provenance-title"
        >
          {title}
        </span>
        {onTitleBarDoubleClick && (
          <RevealToggleButton revealed={!!revealed} onToggle={onTitleBarDoubleClick} />
        )}
        {titleEndSlot}
      </div>

      {/* ── Child (the user-primitive block render) ──────────── */}
      <div style={BODY}>{children}</div>

      {/* ── Footer — static read-only metadata (duration · model ·
          sources). The interactive rerun / feedback / narration affordances
          were removed with the skills system (PR-DEL); legacy skill-result
          blocks still display their captured provenance. */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "8px 12px",
          borderTop: "1px solid var(--color-block-divider)",
          background: "var(--color-block-bg-alt)",
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: 10,
          color: "var(--color-ink-light)",
        }}
        data-testid="ai-provenance-meta"
      >
        <span title="Duration">{formatDuration(durationMs)}</span>
        {SHOW_MODEL_PROVENANCE && modelId && (
          <>
            <span aria-hidden>·</span>
            <span title="Model" data-testid="ai-provenance-model">
              {modelId}
            </span>
          </>
        )}
        <span style={{ flex: 1 }} />
        {(() => {
          const count = verification ? verification.verifiedSourceCount : sourcesScraped;
          if (typeof count !== "number" || count <= 0) return null;
          // "N sources", whether the count is the distinct sources behind cited claims or the ones scraped.
          const label = `source${count === 1 ? "" : "s"}`;
          return (
            <span
              title={
                verification ? "Distinct sources that backed a cited claim" : "Sources scraped"
              }
              style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
              data-testid="ai-provenance-sources-scraped"
            >
              {count} {label}
            </span>
          );
        })()}
      </div>
    </div>
  );
}
