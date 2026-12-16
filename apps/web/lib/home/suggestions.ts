"use client";

/**
 * Moe's prompt chips from the suggestion engine, for Home and for a workspace's empty panel.
 *
 *   GET  /moe/suggestions?where=home|workspace[&workspaceId=<uuid>]
 *   POST /moe/suggestions/refresh   { where, workspaceId?, shown?: string[] }
 *   → { chips: [{ kind, text, fill, workspaceId? }], source: "model" | "fixed", reason?, generatedAt? }
 *
 * `source: "fixed"`, any failure (a 404 or 5xx, an unreachable API) or an answer with no usable
 * chip all mean the same thing here: the fixed PROMPT_SETS, rotating on refresh, exactly as Home always did.
 * Nothing about it is shown to the analyst.
 *
 * Loading (review S-2, S-3, and the engine review's S1):
 * - Exactly one GET per open. A request already in flight for the same place is shared (StrictMode, a quick
 *   remount), and a change key that only settles during the initial load is a baseline, not a change.
 * - While the first answer is on its way the caller shows placeholder chips, for up to FIRST_ANSWER_WAIT_MS;
 *   after that the fixed sets show.
 * - A late answer is never thrown away: it is swapped in when it arrives, unless the analyst has already picked
 *   a chip, in which case it is kept and shown on the next refresh press instead of asking again.
 * - A refresh asks the engine only while the engine is answering; once it has said "fixed" the sets rotate
 *   locally.
 * - CEO, 22 Oct ("latency is pretty high"): the last set the engine gave for a place is kept in this browser
 *   (per signed-in user, `cacheScope`) and shown at once on the next open, with no placeholders; the GET still
 *   goes out and its answer replaces it when it lands (the pick guard covers the swap). Losing the copy (a private
 *   window, cleared storage) only means the placeholders show, as before. Kept chips are never left standing when
 *   the engine says there is nothing to suggest (first_visit, no_balance): a GET or refresh that says so while
 *   they show replaces them with the fixed sets and forgets them. A failure or timeout keeps them. The caller's
 *   `keep` drops a chip whose workspace is gone. On sign-out every kept set goes (forgetSuggestionState).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isSuggestionKind } from "@simplesurface/shared";
import { apiFetch } from "../api";
import { PROMPT_SETS, type PromptChip } from "./home-copy";
import { CHIP_TOTAL } from "./home-chips";

export type SuggestWhere = "home" | "workspace";

/**
 * How long placeholder chips wait for the engine's first answer before the fixed sets show. The engine's own
 * timeout is 10 s and a model call is likely 2–4 s; round 2's 2.5 s dropped answers the analyst had paid for.
 */
export const FIRST_ANSWER_WAIT_MS = 8000;

/** A refresh the engine answered with nothing new (`fixed`, not charged), or that failed. */
export const NO_NEW_IDEAS = "No new ideas right now";
/** How long that line stays. */
export const NOTICE_MS = 4000;

/** The engine's chips, or null for "use the fixed sets". A chip keeps its workspace (Home) when it names one. */
export function parseSuggestions(body: unknown): PromptChip[] | null {
  if (!body || typeof body !== "object") return null;
  const { chips, source } = body as { chips?: unknown; source?: unknown };
  if (source !== "model" || !Array.isArray(chips)) return null;
  const valid = chips.filter(
    (c): c is PromptChip =>
      Boolean(c) &&
      typeof c === "object" &&
      isSuggestionKind((c as PromptChip).kind) &&
      typeof (c as PromptChip).text === "string" &&
      (c as PromptChip).text.trim() !== "" &&
      typeof (c as PromptChip).fill === "string" &&
      (c as PromptChip).fill.trim() !== ""
  );
  return valid.length > 0
    ? valid.map(({ kind, text, fill, workspaceId }) => ({
        kind,
        text: text.trim(),
        fill: fill.trim(),
        ...(typeof workspaceId === "string" && workspaceId.trim()
          ? { workspaceId: workspaceId.trim() }
          : {}),
      }))
    : null;
}

/* ── the last set, kept in this browser ── */

const CACHE_PREFIX = "simplesurface:prompt-chips:v1";
/** The last Home set, readable before the signed-in id is known (a full page load). */
const LAST_HOME_KEY = `${CACHE_PREFIX}:last-home`;

function cacheKey(scope: string, where: SuggestWhere, workspaceId?: string | null) {
  return `${CACHE_PREFIX}:${scope}:${where}:${workspaceId ?? "home"}`;
}

/** The last engine set for this place, or null (none, unreadable, or storage off). */
export function readCachedChips(
  scope: string | null | undefined,
  where: SuggestWhere,
  workspaceId?: string | null
): PromptChip[] | null {
  if (!scope || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(cacheKey(scope, where, workspaceId));
    return raw ? parseSuggestions({ source: "model", chips: JSON.parse(raw) }) : null;
  } catch {
    return null;
  }
}

/** The last Home set, or null. A known user id that doesn't match the stored one is ignored. */
export function readLastHomeChips(scope?: string | null): PromptChip[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LAST_HOME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { scope?: unknown; chips?: unknown };
    if (scope && typeof parsed.scope === "string" && parsed.scope !== scope) return null;
    return parseSuggestions({ source: "model", chips: parsed.chips });
  } catch {
    return null;
  }
}

function keptChips(
  enabled: boolean,
  scope: string | null | undefined,
  where: SuggestWhere,
  workspaceId?: string | null
): PromptChip[] | null {
  if (!enabled || typeof window === "undefined") return null;
  return (
    readCachedChips(scope, where, workspaceId) ??
    (where === "home" && !workspaceId ? readLastHomeChips(scope) : null)
  );
}

export function writeCachedChips(
  scope: string | null | undefined,
  where: SuggestWhere,
  workspaceId: string | null | undefined,
  chips: readonly PromptChip[]
) {
  if (!scope || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(cacheKey(scope, where, workspaceId), JSON.stringify(chips));
    if (where === "home" && !workspaceId)
      window.localStorage.setItem(LAST_HOME_KEY, JSON.stringify({ scope, chips }));
  } catch {
    // Storage full or off: the next open shows placeholders, as before.
  }
}

function forgetCachedChips(
  scope: string | null | undefined,
  where: SuggestWhere,
  workspaceId: string | null | undefined
) {
  if (!scope || typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(cacheKey(scope, where, workspaceId));
    if (where === "home" && !workspaceId) window.localStorage.removeItem(LAST_HOME_KEY);
  } catch {
    // Storage off: nothing was kept.
  }
}

function suggestionsPath(where: SuggestWhere, workspaceId?: string | null) {
  const params = new URLSearchParams({ where });
  if (workspaceId) params.set("workspaceId", workspaceId);
  return `/moe/suggestions?${params.toString()}`;
}

/** The fixed set at this rotation. */
function fixedSet(setIndex: number): PromptChip[] {
  return PROMPT_SETS.length === 0 ? [] : [...PROMPT_SETS[setIndex % PROMPT_SETS.length]!];
}

const sameChip = (a: PromptChip, b: PromptChip) =>
  a.text.trim().toLowerCase() === b.text.trim().toLowerCase() ||
  a.fill.trim().toLowerCase() === b.fill.trim().toLowerCase();

/**
 * Engine contract: a `model` answer can carry 1 or 2 chips (after a refresh where the model kept repeating, and
 * on a later GET of that saved set). The engine's chips come first, topped up to CHIP_TOTAL from the current
 * fixed set (then the next ones), never repeating a chip. A refresh sends all of them in `shown`.
 */
export function topUpChips(model: readonly PromptChip[], setIndex: number): PromptChip[] {
  const out = model.slice(0, CHIP_TOTAL);
  for (let i = 0; out.length < CHIP_TOTAL && i < PROMPT_SETS.length; i++) {
    for (const chip of fixedSet(setIndex + i)) {
      if (out.length >= CHIP_TOTAL) break;
      if (!out.some((c) => sameChip(c, chip))) out.push(chip);
    }
  }
  return out;
}

/**
 * What the engine said: its chips, or none (the fixed sets). `clear` is true only when the engine said there is
 * nothing to suggest for this analyst now (`first_visit`, `no_balance`): chips kept in this browser go then. A
 * model failure or timeout (`failed`), or a request that never answered, keeps them.
 */
export interface SuggestionAnswer {
  chips: PromptChip[] | null;
  clear: boolean;
}

const CLEARING_REASONS: ReadonlySet<unknown> = new Set(["first_visit", "no_balance"]);

function answerOf(body: unknown): SuggestionAnswer {
  const chips = parseSuggestions(body);
  const b = (body ?? {}) as { source?: unknown; reason?: unknown };
  return { chips, clear: !chips && b.source === "fixed" && CLEARING_REASONS.has(b.reason) };
}

const NO_ANSWER: SuggestionAnswer = { chips: null, clear: false };

/** One GET at a time per user and place: a second ask while one is in flight shares it. */
const inflight = new Map<string, Promise<SuggestionAnswer>>();

/** Tests only: forget requests still in flight (a never-answering mock would otherwise be shared). */
export function forgetSuggestionRequests() {
  inflight.clear();
}

/** On sign-out: no request in flight is shared with the next account, and no chips stay in this browser. */
export function forgetSuggestionState() {
  inflight.clear();
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(`${CACHE_PREFIX}:`)) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // Storage off: nothing was kept.
  }
}

export function fetchSuggestions(
  where: SuggestWhere,
  workspaceId?: string | null,
  scope?: string | null
): Promise<SuggestionAnswer> {
  const path = suggestionsPath(where, workspaceId);
  const key = `${scope ?? ""}|${path}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = apiFetch<unknown>(path)
    .then(answerOf)
    .catch(() => NO_ANSWER)
    .finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

export async function refreshSuggestions(
  where: SuggestWhere,
  workspaceId: string | null | undefined,
  shown: readonly string[]
): Promise<SuggestionAnswer> {
  try {
    const body = await apiFetch<unknown>("/moe/suggestions/refresh", {
      method: "POST",
      body: JSON.stringify({ where, ...(workspaceId ? { workspaceId } : {}), shown }),
    });
    return answerOf(body);
  } catch {
    return NO_ANSWER;
  }
}

export interface PromptChipsState {
  /** False until the first answer is in (or the wait ran out): show placeholder chips meanwhile. */
  ready: boolean;
  /** The prompt chips to show now: the engine's, or the current fixed set. */
  chips: PromptChip[];
  /** True while a refresh is waiting on the engine. */
  refreshing: boolean;
  /** Ask for other chips; `shown` = the texts the analyst saw (all of them by default). */
  refresh: (shown?: readonly string[]) => void;
  /** The analyst picked a chip: from now on a late answer waits for the next refresh instead of swapping in. */
  notePicked: () => void;
  /** A quiet line for a few seconds, e.g. "No new ideas right now" after a refresh that brought nothing new. */
  notice: string | null;
}

/**
 * @param enabled  ask only once the analyst's session is ready (Home: signed in with an org).
 * @param refetchKey  a change asks again (the workspace changed: an answer finished, a document was made,
 *   saved or uploaded). Its first known value is only the baseline; `null` means "not known yet".
 */
export function usePromptChips({
  where,
  workspaceId,
  enabled = true,
  refetchKey = null,
  cacheScope = null,
  keep,
}: {
  where: SuggestWhere;
  workspaceId?: string | null;
  enabled?: boolean;
  refetchKey?: string | null;
  /** The signed-in user's id: the last set for a place is kept in this browser under it and shown at once. */
  cacheScope?: string | null;
  /** Whether a chip may show (Home: its workspace is still in the analyst's list); the rest are topped up. */
  keep?: (chip: PromptChip) => boolean;
}): PromptChipsState {
  // Read the kept set during the first render. Waiting for an effect paints grey placeholders on a full page load.
  const cachedAtStart = keptChips(enabled, cacheScope, where, workspaceId);
  const [ready, setReady] = useState(() => Boolean(cachedAtStart));
  const [modelChips, setModelChips] = useState<PromptChip[] | null>(cachedAtStart);
  const [setIndex, setSetIndex] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    []
  );
  const pickedRef = useRef(false);
  /** An engine answer that came after the analyst picked a chip: shown on the next refresh press. */
  const heldRef = useRef<PromptChip[] | null>(null);
  /** The refetch key's baseline; undefined until its first known value. */
  const baselineRef = useRef<string | undefined>(undefined);
  /** True while the chips on screen are this browser's kept copy, not yet confirmed by the engine. */
  const fromCacheRef = useRef(Boolean(cachedAtStart));

  /**
   * Kept chips the engine did not confirm (it said "fixed", or failed): the fixed sets replace them. A late GET
   * leaves them alone once a chip was picked; a refresh (`asked`) replaces them anyway.
   */
  const dropCached = useCallback(
    (asked = false): boolean => {
      if (!fromCacheRef.current || (pickedRef.current && !asked)) return false;
      fromCacheRef.current = false;
      forgetCachedChips(cacheScope, where, workspaceId);
      setModelChips(null);
      return true;
    },
    [cacheScope, where, workspaceId]
  );

  /** An engine answer: swap it in, unless the analyst has picked a chip (then hold it for the next refresh). */
  const takeAnswer = useCallback(
    ({ chips, clear }: SuggestionAnswer, first: boolean) => {
      if (first) setReady(true);
      if (!chips) {
        // Nothing to suggest now (first visit, no balance): kept chips go. A failure keeps them.
        if (clear) dropCached();
        return;
      }
      fromCacheRef.current = false;
      writeCachedChips(cacheScope, where, workspaceId, chips);
      if (pickedRef.current) {
        heldRef.current = chips;
        return;
      }
      setModelChips(chips);
    },
    [cacheScope, where, workspaceId, dropCached]
  );

  // A place (Home, or one workspace) starts over with exactly one GET; placeholders until it answers or the
  // wait runs out. An answer after the wait still lands (takeAnswer).
  useEffect(() => {
    // The last set for this place, if this browser kept one: shown at once while the GET runs.
    const cached = keptChips(enabled, cacheScope, where, workspaceId);
    fromCacheRef.current = Boolean(cached);
    setReady(Boolean(cached));
    setModelChips(cached);
    setSetIndex(0);
    pickedRef.current = false;
    heldRef.current = null;
    baselineRef.current = undefined;
    if (!enabled) return;
    let cancelled = false;
    const wait = setTimeout(() => {
      if (!cancelled) setReady(true);
    }, FIRST_ANSWER_WAIT_MS);
    void fetchSuggestions(where, workspaceId, cacheScope).then((answer) => {
      if (cancelled) return;
      clearTimeout(wait);
      takeAnswer(answer, true);
    });
    return () => {
      cancelled = true;
      clearTimeout(wait);
    };
  }, [enabled, where, workspaceId, cacheScope, takeAnswer]);

  // A real change in the place asks again; the key's first known value is only the baseline.
  useEffect(() => {
    if (!enabled || refetchKey === null) return;
    if (baselineRef.current === undefined) {
      baselineRef.current = refetchKey;
      return;
    }
    if (refetchKey === baselineRef.current) return;
    baselineRef.current = refetchKey;
    let cancelled = false;
    void fetchSuggestions(where, workspaceId, cacheScope).then((answer) => {
      if (!cancelled) takeAnswer(answer, false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, where, workspaceId, refetchKey, cacheScope, takeAnswer]);

  const chips = useMemo(() => {
    const shown = modelChips && keep ? modelChips.filter(keep) : modelChips;
    return shown?.length ? topUpChips(shown, setIndex) : fixedSet(setIndex);
  }, [modelChips, keep, setIndex]);

  const chipsRef = useRef(chips);
  chipsRef.current = chips;
  const modelRef = useRef(modelChips);
  modelRef.current = modelChips;

  const refresh = useCallback(
    (shownOverride?: readonly string[]) => {
      if (refreshingRef.current) return;
      // An answer held back because a chip had been picked: show it now, with no new request.
      if (heldRef.current) {
        setModelChips(heldRef.current);
        heldRef.current = null;
        return;
      }
      // The engine said "fixed" (or never answered): rotate the fixed sets here, as Home always has.
      if (!modelRef.current) {
        setSetIndex((n) => n + 1);
        return;
      }
      refreshingRef.current = true;
      setRefreshing(true);
      // What the analyst actually saw (Home shows fewer when Recent chips take room).
      const shown = shownOverride ?? chipsRef.current.map((c) => c.text);
      void refreshSuggestions(where, workspaceId, shown).then(({ chips: next, clear }) => {
        refreshingRef.current = false;
        setRefreshing(false);
        if (next) {
          fromCacheRef.current = false;
          writeCachedChips(cacheScope, where, workspaceId, next);
          setModelChips(next);
        } else if (!(clear && dropCached(true))) {
          // The engine had nothing new (`fixed`, not charged) or the refresh failed: keep the engine's chips
          // the analyst is looking at (never swap in the example sets) and say so quietly for a moment. Kept
          // chips the engine says have nothing behind them now (first visit, no balance) went in dropCached.
          showNotice(NO_NEW_IDEAS);
        }
      });
    },
    [where, workspaceId, cacheScope, showNotice, dropCached]
  );

  const notePicked = useCallback(() => {
    pickedRef.current = true;
  }, []);

  return { ready, chips, refreshing, refresh, notePicked, notice };
}
