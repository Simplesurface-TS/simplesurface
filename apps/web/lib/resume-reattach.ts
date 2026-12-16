/**
 * Sprint 1B — item C — the `NEXT_PUBLIC_MOE_RESUME_REATTACH` client flag.
 *
 * On reload of a still-generating run, the client re-attaches to the live SSE
 * stream via the read-only /resume route (cold resume). Today that path
 * (startColdResume) always PUSHES a fresh assistant bubble and streams only the
 * post-seam tail into it — so the hydrated in-flight partial row (rendered by
 * the transcript hydrate) sits ABOVE a second, partial bubble: the turn appears
 * duplicated / split across two bubbles. It also wires none of the tool /
 * activity handlers, so the resumed run shows a silent progress bar, and it
 * un-freezes the input only when a bubble actually opened — a terminal-first
 * resume ordering can leave the composer disabled.
 *
 * When this flag is ON, cold resume instead:
 *   1. CONTINUES the hydrated in-flight assistant bubble in place (seeding its
 *      committed segments/content from the persisted partial) rather than
 *      appending a second bubble — one turn, one bubble.
 *   2. wires the tool-call + activity handlers so progress narration repopulates
 *      on re-attach instead of a silent bar.
 *   3. un-freezes the composer on ANY terminal ordering (run:completed /
 *      errored / interrupted), even if no bubble opened.
 *
 * Read at call time so tests can toggle it. NEXT_PUBLIC_* is inlined at web
 * build time; default OFF (unset) → byte-for-byte today's cold-resume behavior.
 */
export function isResumeReattachEnabled(): boolean {
  return process.env.NEXT_PUBLIC_MOE_RESUME_REATTACH === "1";
}

/** The minimal shape of a hydrated chat message this module reasons about. */
export interface ColdResumeTail<S> {
  role: "user" | "assistant";
  content?: string;
  segments?: S;
  /**
   * Issue #3 — the round's persisted identity (moe_messages.round_id),
   * present when the tail was written by a build that mints one. Absent on
   * pre-migration rows and rows written in the mixed-version window right
   * after the migration lands but before the API redeploy starts populating
   * it — both collapse to the same "identity unavailable" case downstream.
   */
  roundId?: string | null;
}

export interface ColdResumeSeed<S> {
  content: string;
  segments: S | undefined;
  roundId: string | null;
}

/**
 * Derive the cold-resume seed from the reloaded transcript's LAST message.
 * Returns the in-flight assistant partial to continue in place, or null when
 * the tail is a user turn (interrupted — the assistant reply was dropped) or
 * absent. Pure + segment-type-preserving; exported for unit tests. The flag
 * gate lives at the call site (continue-in-place only applies when the flag is
 * on AND a seed exists).
 */
export function deriveColdResumeSeed<S>(
  tail: ColdResumeTail<S> | undefined | null
): ColdResumeSeed<S> | null {
  if (!tail || tail.role !== "assistant") return null;
  return { content: tail.content ?? "", segments: tail.segments, roundId: tail.roundId ?? null };
}

/**
 * Whether cold resume should CONTINUE the hydrated bubble in place (vs. append
 * a fresh one). True only when re-attach is enabled AND we have an assistant
 * partial to continue. Pure; exported for unit tests.
 *
 * This is a POSITIONAL heuristic ("the tail is an assistant message") — see
 * `resolveRoundContinuation` below for the identity-based refinement (Issue
 * #3) that catches the one case this heuristic gets wrong.
 */
export function shouldContinueInPlace(reattachEnabled: boolean, seed: unknown | null): boolean {
  return reattachEnabled && seed !== null;
}

/**
 * Issue #3 — refine `shouldContinueInPlace`'s POSITIONAL decision with
 * EXPLICIT round identity, once it's known (the resumed stream's first
 * frame). The heuristic gets exactly one case wrong: a new round has started
 * server-side (so cold-resume fires) but hasn't written its first
 * progressive persist yet, so the hydrated tail is still the PREVIOUS,
 * already-closed round — `shouldContinueInPlace` says "continue" (the tail
 * IS an assistant message), and the new round's text then merges onto that
 * stale, unrelated bubble.
 *
 * Mixed-version contract (design note §0): if EITHER id is unavailable —
 * pre-migration data, a frame buffered before this fix's deploy, or the
 * reattach flag itself being off — this returns EXACTLY what
 * `shouldContinueInPlace` already returned. The window where identity can't
 * be checked has today's bug rate, never a new one, and is never silently
 * treated as fixed. Only when BOTH ids are known and DISAGREE does this
 * override the heuristic — provably a one-directional correction (true →
 * false): `heuristicDecision` is already `true` in every case where
 * `hydratedTailRoundId` is a real string (that string only exists because
 * the tail was an assistant message with reattach on — precisely
 * `shouldContinueInPlace`'s own condition for `true`), so this can never
 * "upgrade" a heuristic `false` to `true`; it can only catch the heuristic
 * being wrongly confident. Pure; exported for unit tests.
 */
export function resolveRoundContinuation(
  reattachEnabled: boolean,
  heuristicDecision: boolean,
  hydratedTailRoundId: string | null | undefined,
  frameRoundId: unknown
): boolean {
  if (!reattachEnabled) return false;
  if (typeof hydratedTailRoundId !== "string" || typeof frameRoundId !== "string") {
    return heuristicDecision;
  }
  return hydratedTailRoundId === frameRoundId;
}
