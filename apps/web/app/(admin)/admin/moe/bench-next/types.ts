/**
 * The new Bench's data shapes, shared by the three screens, their data containers (edit-data.ts, runs-data.ts,
 * design-data.ts). Ids are full content keys everywhere
 * (`prompt:slides.SECTION_ROLE`), so a run's key opens the same key on Edit & publish.
 */

import type { ContentKeyRow, SlideLookRecord } from "@simplesurface/shared";
import type { Box, DesignPalette, SlideLayout } from "@simplesurface/shared/design";

import type { ContentStore } from "@/lib/moe-bench/content-api";

export interface CheckLine {
  ok: boolean;
  /** Passes, with a warning (a contract test that only warns, such as anchors). */
  warn?: boolean;
  text: string;
  /** The check's code name, shown small under the line. */
  id?: string;
  /** Rubric score line: the draft's score and live's. */
  score?: { draft: string; live: string };
}

export interface CheckGroup {
  /** The small line above the group, e.g. "On every save". */
  heading?: string;
  lines: CheckLine[];
}

export interface Checks {
  ranAt: string;
  /** Shows the "Run again" link beside the time. */
  runAgain?: boolean;
  groups: CheckGroup[];
}

export type DiffPart = { kind: "ctx" | "add" | "del" | "text"; text: string } | { kind: "break" };

export type RunTone = "ok" | "bad" | "ask";

export interface RunKey {
  name: string;
  /** The full content key: Edit → opens it. */
  key: string;
  /** The run ran on your draft of this key. */
  draft?: boolean;
}

/** The file a run led to (the list's BenchRunFile): a job, or an offer nothing was started from. */
export interface RunFile {
  kind: "offer" | "job";
  id: string;
  format: string;
  status: string;
  made: number | null;
}

/** One bench run (a traced turn) as Check a run shows it. Its id is the turn's roundId. */
export interface Run {
  id: string;
  /** The chat (moe_runs id) the turn is in. */
  runId: string;
  workspaceId: string;
  workspace: string;
  ask: string;
  when: string;
  cost: string;
  duration: string;
  usd: number;
  /** The outcome in the analyst's words (shared benchRunVerdict). */
  outcome: string;
  tone: RunTone;
  failed: boolean;
  running: boolean;
  file: RunFile | null;
  /** Parts the turn filed into the simpledoc. */
  filed: number;
  /** The keys the run read, sorted; null when its record does not say (runs before 28 Oct). */
  keys: RunKey[] | null;
  /**
   * The content it ran on: "draft" with the drafts applied, "ignored" when it asked for the drafts and the server ran it
   * on live content, "live" otherwise; null when its record says nothing.
   */
  content: { mode: "draft" | "live" | "ignored"; drafts: string[] } | null;
  /** The run's trace in Langfuse; null when no trace viewer is set up. */
  traceUrl: string | null;
}

export interface RunsScreenData {
  status: "loading" | "ready" | "error";
  /** Why the list could not be read, in a plain line. */
  error: string | null;
  runs: Run[];
  /** The turn record is on for this server (MOE_TRACE): off, bench runs leave nothing to check. */
  traceOn: boolean;
  /** The titles of your drafts, for the line under "Run again with my drafts". */
  myDrafts: string[];
  /** Your drafts' keys, so the keys a run read can say which you have a draft of. */
  draftKeys: ReadonlySet<string>;
  /** Reads the list again. */
  reload: () => Promise<void>;
  /** Reads one run by its id (a deep link, or a run past the list); null when there is none. */
  fetchRun: (id: string) => Promise<Run | null>;
}

// ---------------------------------------------------------------------------------------------------------- screens

/** One line of Edit & publish's key list: a key, or the research budgets' one entry for its 40 keys. */
export interface KeyEntry {
  /** The full content key (the budgets entry has its own id). */
  id: string;
  name: string;
  /** The key as shown small under the name. */
  key: string;
  /** The content keys it edits (one, or the budgets' 40). */
  keys: string[];
  draft: boolean;
  /** Live changed under the draft (or a refused publish named it): review before Publish. */
  review: boolean;
  /** Read-only on the Bench (the slide layout menu). */
  locked: boolean;
}

export interface KeyEntryGroup {
  name: string;
  entries: KeyEntry[];
}

export interface EditScreenData {
  /** The host content store: the keys, your drafts, save and discard. */
  store: ContentStore;
  groups: KeyEntryGroup[];
  /** Every key, the budgets counted one by one. */
  total: number;
}

/** A V1 or V6 failure on a sample slide: the check and its reason. */
export interface FitFailure {
  check: "V1" | "V6";
  reason: string;
}

/** One page of the sample deck: drawn (a layout), or not drawn because a fit check failed (null, with the reasons). */
export interface SamplePage {
  /** The page's place in the deck ("cover", "lib:b-line"): live and draft pages pair on it. */
  key: string;
  name: string;
  layout: SlideLayout | null;
  fit: FitFailure[];
}

/** One side of the theme (live, or your draft): its text, the theme read from it and its sample deck; or why not. */
export type ThemeSide =
  | { text: string; palette: DesignPalette; deck: SamplePage[] }
  | { error: string };

/** A layout the code has, drawn from its regions (points on the 960 × 540 slide). */
export interface LayoutItem {
  id: string;
  name: string;
  line: string;
  regions: (Box & { kind: "text" | "exhibit" | "panel" | "strip" | "band" })[];
}

/** A chart kind the code draws. */
export interface ChartItem {
  id: string;
  name: string;
  line: string;
  /** The slide regions it fits, in words. */
  fits: string[];
}

export interface DesignScreenData {
  /** The host content store: the theme key, your draft, save and discard. */
  store: ContentStore;
  /** The slide theme's key row; null until the keys are read (or when the server has no such key). */
  row: ContentKeyRow | null;
  live: ThemeSide | null;
  /** Null when you have no draft of the theme. */
  draft: ThemeSide | null;
  layouts: LayoutItem[];
  charts: ChartItem[];
}

/** One look (S6): a `slides:look/<id>` record, or the built-in classic look. */
export interface LookItem {
  id: string;
  /** Its content key; null for the built-in classic look when no record of it is stored. */
  key: string | null;
  row: ContentKeyRow | null;
  /** The record as it stands for you (your draft over live), or null when it can't be read. */
  record: SlideLookRecord | null;
  name: string;
  when: string;
  tags: string[];
  /** Ground, title, accent, highlight, dark ground: #RRGGBB. */
  swatches: string[];
  /** Live: a published record (or the built-in look). */
  live: boolean;
  /** You hold a draft of it, not yet live. */
  pending: boolean;
  /** Switched off: its record says `draft: true`, so it is never offered. */
  disabled: boolean;
  unreadable?: boolean;
  /** Your draft removes it. */
  removed?: boolean;
  builtin?: boolean;
}

export interface LooksScreenData {
  store: ContentStore;
  looks: LookItem[];
}

export interface BenchNextData {
  edit: EditScreenData;
  runs: RunsScreenData;
  design: DesignScreenData;
  looks: LooksScreenData;
}
