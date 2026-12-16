"use client";

/**
 * PersonaEditor — Sprint 16.8 §3.2.
 *
 * Inline editor for the workspace's persona fork. Hydrates from
 * `GET /workspaces/:wsid/persona-forks/:personaName`; PUTs/DELETEs
 * via the same surface. Forking REPLACES the global persona body
 * verbatim on the next skill run (Sprint 16.8 §5 lock #2).
 *
 * # Render shape
 *
 * Collapsed: a single "Customize prompt" button + status chip
 * ("Using global default" or "Forked · v1.0.0"). Click to expand.
 *
 * Expanded: textarea + Save / Revert / Cancel buttons. The textarea
 * pre-populates with either the existing fork body OR the global
 * persona body (passed in via `globalBody` prop) when the analyst
 * is creating a fork from scratch.
 *
 * # Past learnings carried forward
 *
 * - Sprint 12.5/3.3 toast-on-failure: errors surface via toast()
 * - Sprint 16.5 Day 1 persona regression: the GLOBAL persona file
 *   stays free of sprint markers (system-prompt guard test
 *   enforces). Workspace forks can contain anything — the analyst
 *   owns the body once they fork
 * - Sprint 16.6 §3.5 hydration race-safety: cancellation flag on
 *   the mount fetch
 */

import { useCallback, useEffect, useState } from "react";
import { Edit3, Loader2, Save, X } from "lucide-react";
import { toast } from "@simplesurface/ui";
import {
  deletePersonaFork,
  fetchPersonaWithFork,
  upsertPersonaFork,
  type PersonaFork,
} from "@/lib/llmops-api";

interface PersonaEditorProps {
  workspaceId: string;
  /** Persona name; v1 only `'moe-analyst'` is forkable. */
  personaName: string;
}

export function PersonaEditor({ workspaceId, personaName }: PersonaEditorProps) {
  const [expanded, setExpanded] = useState<boolean>(false);
  const [fork, setFork] = useState<PersonaFork | null>(null);
  // Hydrated server-side via the composite GET. Empty string until
  // the mount fetch completes.
  const [globalBody, setGlobalBody] = useState<string>("");
  const [globalVersion, setGlobalVersion] = useState<string>("1.0.0");
  const [draftBody, setDraftBody] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Mount: hydrate the global persona body + the fork (if any) in
  // ONE round-trip via the composite endpoint. Stale-fetch guarded —
  // same pattern as the result-table block's feedback hydration in
  // Sprint 16.6.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const composite = await fetchPersonaWithFork(workspaceId, personaName);
        if (cancelled) return;
        setGlobalBody(composite.body);
        setGlobalVersion(composite.version);
        setFork(composite.fork);
        // Pre-populate the textarea with the fork body if present;
        // otherwise the global body so the analyst sees the starting
        // point they're forking from.
        setDraftBody(composite.fork?.prompt_body ?? composite.body);
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "unknown";
          toast(`Couldn't load persona — ${msg}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, personaName]);

  const submitFork = useCallback(async () => {
    if (draftBody.trim().length === 0) {
      toast("Persona body can't be empty");
      return;
    }
    if (draftBody.length > 51200) {
      toast("Persona body is too long (max 50KB)");
      return;
    }
    setSubmitting(true);
    try {
      const updated = await upsertPersonaFork(workspaceId, personaName, {
        promptBody: draftBody,
        baseVersion: fork?.base_version ?? globalVersion,
      });
      setFork(updated);
      setExpanded(false);
      toast("Persona fork saved");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      toast(`Couldn't save persona fork — ${msg}`);
    } finally {
      setSubmitting(false);
    }
  }, [workspaceId, personaName, draftBody, fork, globalVersion]);

  const revertToGlobal = useCallback(async () => {
    setSubmitting(true);
    try {
      await deletePersonaFork(workspaceId, personaName);
      setFork(null);
      setDraftBody(globalBody);
      setExpanded(false);
      toast("Reverted to default persona");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      toast(`Couldn't revert persona fork — ${msg}`);
    } finally {
      setSubmitting(false);
    }
  }, [workspaceId, personaName, globalBody]);

  const isForkOutOfDate = fork !== null && fork.base_version !== globalVersion;

  if (loading) {
    return (
      <div
        data-testid="persona-editor-loading"
        style={{
          padding: "8px 10px",
          // Sprint 28.D.2 — loading aside is editorial register;
          // italic-serif via Newsreader (--font-italic) replaces
          // the Inter italic that previously read as a glitch.
          fontFamily: "var(--font-italic)",
          fontSize: 11,
          color: "var(--color-ink-light)",
          fontStyle: "italic",
        }}
      >
        Loading persona…
      </div>
    );
  }

  return (
    <div
      data-testid="persona-editor"
      data-fork-state={fork ? "forked" : "default"}
      data-out-of-date={isForkOutOfDate ? "true" : "false"}
      style={{ padding: "8px 10px", borderTop: "1px solid var(--color-block-divider)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span
          style={{
            flex: 1,
            fontFamily: '"Inter", sans-serif',
            fontSize: 10,
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
          }}
        >
          Persona · {personaName}
        </span>
        <span
          data-testid="persona-editor-status-chip"
          style={{
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 9,
            color: fork
              ? "var(--color-accent-amber-dark, var(--color-accent-amber))"
              : "var(--color-ink-medium)",
            background: fork ? "var(--color-paper-cream)" : "transparent",
            border: `1px solid ${fork ? "var(--color-accent-amber)" : "var(--color-block-border)"}`,
            borderRadius: 2,
            padding: "1px 5px",
          }}
        >
          {fork ? `Forked · v${fork.base_version}` : "Default"}
        </span>
      </div>

      {isForkOutOfDate && !expanded && (
        <div
          data-testid="persona-editor-out-of-date"
          style={{
            fontFamily: '"Inter", sans-serif',
            fontSize: 10,
            color: "var(--color-semantic-warning)",
            marginTop: 4,
          }}
        >
          The default persona has updated since you forked (v{globalVersion}). Review and re-save.
        </div>
      )}

      {!expanded && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          data-testid="persona-editor-edit"
          className="inline-flex items-center gap-1"
          style={{
            marginTop: 6,
            background: "transparent",
            border: "1px solid var(--color-block-border)",
            borderRadius: 3,
            padding: "3px 8px",
            fontSize: 11,
            fontFamily: '"Inter", sans-serif',
            color: "var(--color-ink-medium)",
            cursor: "pointer",
          }}
        >
          <Edit3 size={10} />
          {fork ? "Edit fork" : "Customize"}
        </button>
      )}

      {expanded && (
        <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value.slice(0, 51200))}
            disabled={submitting}
            rows={12}
            data-testid="persona-editor-body"
            className="nodrag nopan"
            style={{
              width: "100%",
              background: "var(--color-paper-white)",
              border: "1px solid var(--color-block-border)",
              borderRadius: 3,
              padding: "6px 8px",
              fontSize: 11,
              fontFamily: '"JetBrains Mono", monospace',
              color: "var(--color-ink-dark)",
              resize: "vertical",
              outline: "none",
              minHeight: 160,
              maxHeight: 480,
            }}
          />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontFamily: '"Inter", sans-serif',
              fontSize: 10,
              color: "var(--color-ink-light)",
            }}
          >
            <span style={{ flex: 1 }}>{draftBody.length.toLocaleString()} / 51,200 chars</span>
            <button
              type="button"
              onClick={() => {
                setExpanded(false);
                setDraftBody(fork?.prompt_body ?? globalBody);
              }}
              disabled={submitting}
              data-testid="persona-editor-cancel"
              style={{
                background: "transparent",
                border: "1px solid var(--color-block-border)",
                borderRadius: 3,
                padding: "3px 8px",
                fontSize: 11,
                color: "var(--color-ink-medium)",
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            {fork && (
              <button
                type="button"
                onClick={revertToGlobal}
                disabled={submitting}
                data-testid="persona-editor-revert"
                className="inline-flex items-center gap-1"
                style={{
                  background: "transparent",
                  border: "1px solid var(--color-semantic-warning)",
                  borderRadius: 3,
                  padding: "3px 8px",
                  fontSize: 11,
                  color: "var(--color-semantic-warning)",
                  cursor: submitting ? "wait" : "pointer",
                }}
              >
                <X size={10} />
                Revert to default
              </button>
            )}
            <button
              type="button"
              onClick={submitFork}
              disabled={submitting || draftBody.trim().length === 0}
              data-testid="persona-editor-save"
              className="inline-flex items-center gap-1"
              style={{
                background: "var(--color-accent-amber)",
                color: "var(--color-ink-black)",
                border: "1px solid var(--color-accent-amber-dark, var(--color-accent-amber))",
                borderRadius: 3,
                padding: "3px 8px",
                fontSize: 11,
                fontWeight: 600,
                cursor: submitting || draftBody.trim().length === 0 ? "not-allowed" : "pointer",
                opacity: submitting || draftBody.trim().length === 0 ? 0.5 : 1,
              }}
            >
              {submitting ? (
                <Loader2 size={10} style={{ animation: "spin 1s linear infinite" }} />
              ) : (
                <Save size={10} />
              )}
              Save fork
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
