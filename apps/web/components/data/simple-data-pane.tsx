"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Check,
  Compass,
  ExternalLink,
  GitCompareArrows,
  Maximize2,
  Minimize2,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Button, toast } from "@simplesurface/ui";
import type { CanvasBlock } from "@simplesurface/shared";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { useCanvasStore } from "@/lib/canvas-store";
import { showBlocks } from "@/lib/moe-canvas";
import { DATA_PANE_SPEC } from "@/lib/companion-pane-layout";
import { useCompanionPaneLayout } from "@/lib/use-companion-pane-layout";
import {
  countryMatchesQuery,
  formatDataValue,
  useBrowse,
  useCatalogFreshness,
  useCountries,
  useFavourites,
  useFredEscapeHatchSearch,
  useIndicatorSearch,
  useIndicatorSeries,
  type FredEscapeHatchResult,
  type SimpleDataCountry,
  type SimpleDataFamilyResult,
  type SimpleDataFavourite,
  type SimpleDataFredRelease,
  type SimpleDataPoint,
  type SimpleDataVariant,
  type SimpleDataWbTopic,
} from "@/lib/simple-data";
import { useWorkspaceStore } from "@/lib/workspace-store";

const DEFAULT_COUNTRY = "IND";
const FRED_PROVIDER_ID = "fred";

const FREQUENCY_LABEL: Record<string, string> = {
  A: "annual",
  Q: "quarterly",
  M: "monthly",
  D: "daily",
  W: "weekly",
  BW: "biweekly",
  SA: "semiannual",
};

// Static, not live-fetched: our API has no /coverage endpoint (the prototype's
// came from the standalone DataBlitz dev server). Verified live against the
// synced catalog on 2026-08-05 (SPRINTER-BRIEF-SIMPLE-DATA-COUNTRIES.md §1):
// `countries` has 295 rows, but 78 are World Bank aggregates ("Africa", "World",
// "Arab World"...), not countries — the true count is 217. Indicator count
// re-measured live against PRODUCTION on 2026-08-07 (SPRINTER-BRIEF-SIMPLE-DATA-CLOSEOUT.md
// item 4, running `warmCoverage` to completion against the real prod catalog,
// not the dev catalog used for the brief's initial 2,367/531 estimate — the
// two catalogs drift by a handful of indicators as WB's own live catalog
// changes): 532 default-corpus indicators return a definitive World Bank
// not-found at every source filter and can never return data. Excluded from
// `in_default_corpus` (not deleted — see sync/coverage.ts), so the true,
// servable count is 2,898 − 532 = 2,366.
//
// FRED's 6,419 measured live against staging post-refresh (Gate 4,
// 2026-08-22 — `syncFredCatalog`'s admittedCount, `evaluateCorpusEligibility`
// applied over the 331-release walk). Two providers now, not one — see §6's
// "provider is a property disclosed inside the row," not a headline count.
const CATALOG_COVERAGE_LABEL = "2,366 World Bank + 6,419 FRED indicators · 217 countries";

type Mode = "search" | "browse" | "saved";

/**
 * Direct-code resolution in the search box (Gate 4): search() already gives
 * an exact-code match top rank (Gate 3's `1_000_000_000`-point priority), so
 * pasting a code (FP.CPI.TOTL.ZG, DEXINUS) already resolves through the
 * existing ranked search with no new backend path. The one real gap is a
 * pasted FRED URL, which isn't a code at all — this extracts the series id
 * from it so the search box still works when someone pastes the link
 * instead of the id.
 */
const FRED_URL_PATTERN = /^https?:\/\/fred\.stlouisfed\.org\/series\/([A-Za-z0-9._]+)/i;

function normalizeDirectEntry(raw: string): string {
  const urlMatch = FRED_URL_PATTERN.exec(raw.trim());
  return urlMatch ? urlMatch[1]! : raw;
}

// S4 (C) — the standard and minimum widths moved into
// DATA_PANE_SPEC (lib/companion-pane-layout.ts), which is what both
// this drawer and the workspace's reserved gutter size themselves
// from. Only the expand-button's target width is local.
const EXPANDED_PANEL_WIDTH = 760;
// Nobody scrolls ninety. The escape hatch (`Show all N results`) is one click
// away and the header count keeps reporting the true total regardless (layout
// brief §4.2).
const RESULTS_CAP = 20;

const JOBS: Array<{ label: string; items: string[] }> = [
  { label: "Size a market", items: ["GDP", "population", "GDP per capita"] },
  { label: "Assess risk", items: ["inflation", "government debt", "corruption"] },
  { label: "Compare countries", items: ["GDP per capita, PPP", "health spending"] },
];

interface SelectedVariantRef {
  familyStem: string;
  code: string;
}

export type FamilyAvailability = "available" | "absent" | "unknown";

/**
 * Three states, not two (coverage brief §2). `indicator_coverage` not having
 * been warmed for a country and `indicator_coverage` confirming no data are
 * different facts — collapsing them made "never checked" look identical to
 * "checked, and there's nothing there", which is 41% of the catalog while
 * item 1's coverage gaps are outstanding, and will always be true for any
 * newly-added indicator. A family counts as checked only when EVERY variant
 * has been checked for the country — one uncovered variant means there could
 * still be data waiting to be confirmed, so the family must not be sunk or
 * dimmed as though it were known-absent.
 */
export function familyAvailability(family: SimpleDataFamilyResult): FamilyAvailability {
  const anyAvailable = family.variants.some((v) => (v.availability?.available.length ?? 0) > 0);
  if (anyAvailable) return "available";
  const allCovered = family.variants.every((v) => (v.availability?.covered.length ?? 0) > 0);
  return allCovered ? "absent" : "unknown";
}

/**
 * Only confirmed-absent families sink to the bottom (brief §2's "do not
 * sink" for unknown). `available` and `unknown` stay in their original
 * relevance order — Array.sort is stable, so this only ever moves `absent`
 * rows down, never reorders within the other two states.
 */
export function sortByAvailability(families: SimpleDataFamilyResult[]): SimpleDataFamilyResult[] {
  return [...families].sort(
    (a, b) =>
      Number(familyAvailability(a) === "absent") - Number(familyAvailability(b) === "absent")
  );
}

/** The classic analyst error is reading a nominal series as a real one. */
function hasNominalRealMix(variants: SimpleDataVariant[]): boolean {
  const labels = variants.map((v) => v.variantLabel.toLowerCase()).join(" ");
  return /current/.test(labels) && /constant/.test(labels);
}

/**
 * Item 2 (SPRINTER-BRIEF-SIMPLE-DATA-MIGRATIONS.md §2) — the save path
 * already had try/catch + an honest error toast; remove did not, so a
 * failed removal gave the user nothing: no confirmation, no error, and a
 * row still on screen they believe they deleted. Same handling on both
 * paths now.
 */
export async function removeFavouriteWithFeedback(
  remove: (id: number) => Promise<void>,
  id: number
): Promise<void> {
  try {
    await remove(id);
    toast.success("Removed from Saved");
  } catch {
    toast.error("Couldn't remove this indicator — try again");
  }
}

const SLOW_LOAD_HINT_DELAY_MS = 4000;

/**
 * Closeout brief item 1: a first, uncached fetch can still take ~50s (the
 * World Bank's own latency, not ours). "loading…" held for that long reads
 * as broken. After a few seconds, say something true about why — never a
 * fake progress bar, since there is nothing real to report progress on.
 */
function useSlowLoadHint(loading: boolean): boolean {
  const [showHint, setShowHint] = useState(false);
  useEffect(() => {
    if (!loading) {
      setShowHint(false);
      return;
    }
    const timer = setTimeout(() => setShowHint(true), SLOW_LOAD_HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  return showHint;
}

/**
 * First native simple.data panel. Its starter catalog comes from the
 * authenticated API gateway, which caches free World Bank WDI reads using
 * the existing Redis/Memorystore service. The canonical identity is the
 * provider + dataset + indicator code triple, never a bare code.
 */
/** The pane's name, with a quiet "beta" beside it (CEO, 4 Nov 2026). */
export function SimpleDataTitle() {
  return (
    <div className="flex items-center gap-2">
      <h2 className="text-sm font-semibold tracking-tight text-ink-dark">simple.data</h2>
      <span
        data-testid="simple-data-beta"
        className="rounded-full border border-paper-parchment px-1.5 text-[10.5px] font-medium leading-4 text-ink-medium"
      >
        beta
      </span>
    </div>
  );
}

export function SimpleDataPane({ onClose }: { onClose?: () => void } = {}) {
  const toggleDataPanel = useWorkspaceStore((s) => s.toggleDataPanel);
  const addBlock = useCanvasStore((s) => s.addBlock);
  const setPersistedWidth = useWorkspaceStore((s) => s.setDataPanelWidth);
  // Local drag state (S4 (C) rework): as a flex column the panel no
  // longer has to publish its live width anywhere — the row reflows
  // through the layout engine.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // S4 (C) — simple.data is a right-hand COMPANION: a real column
  // beside the canvas or document it feeds series into, never over it.
  const layout = useCompanionPaneLayout("data", dragWidth);
  const [mode, setMode] = useState<Mode>("search");
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState(DEFAULT_COUNTRY);
  const { countries } = useCountries();
  const { results: families, loading, error } = useIndicatorSearch(query, country);
  const countryName = countries.find((c) => c.iso3 === country)?.name ?? country;
  const escapeHatch = useFredEscapeHatchSearch(query, countryName);
  const [selected, setSelected] = useState<SelectedVariantRef | null>(null);
  const [showAllResults, setShowAllResults] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const {
    favourites,
    loading: favouritesLoading,
    save: saveFavourite,
    remove: removeFavourite,
  } = useFavourites();
  const close = onClose ?? toggleDataPanel;
  const panelWidth = layout.paneWidth;
  const isOverlay = layout.mode === "overlay";
  const expanded = panelWidth >= 650;

  // Confirmed-no-data rows sink to the bottom; they stay visible so "it
  // exists but not here" is answerable, but never outrank usable ones (brief
  // §3 point 4). Never-checked rows are NOT sunk (coverage brief §2) — sinking
  // them would look identical to confirmed-absent, the exact conflation this
  // fixes.
  const orderedFamilies = useMemo(() => sortByAvailability(families), [families]);
  // Only counts KNOWN availability — never-checked families are neither
  // "with data" nor implied to be without it (coverage brief §2).
  const availableCount = orderedFamilies.filter(
    (f) => familyAvailability(f) === "available"
  ).length;
  const visibleFamilies = showAllResults ? orderedFamilies : orderedFamilies.slice(0, RESULTS_CAP);

  useEffect(() => {
    setShowAllResults(false);
  }, [query, country]);

  const selectedFamily = selected
    ? (families.find((f) => f.familyStem === selected.familyStem) ?? null)
    : null;
  const selectedVariant = selectedFamily?.variants.find((v) => v.code === selected?.code) ?? null;
  // The right-hand column exists only once something is selected (layout
  // brief §2) — an unselected pane pays for a 400px+ empty column beside a
  // browsing list that is 20,000+ px of nothing. Below the panel's own
  // `expanded` threshold there isn't room for two columns, so the preview
  // REPLACES the list instead of sitting beside it.
  const previewVisible = Boolean(selectedFamily && selectedVariant);
  const replacingList = previewVisible && !expanded;
  const {
    series,
    loading: seriesLoading,
    error: seriesError,
  } = useIndicatorSeries(
    selectedVariant ? (selectedFamily?.providerId ?? null) : null,
    selectedVariant ? (selectedFamily?.datasetId ?? null) : null,
    selectedVariant?.code ?? null,
    country
  );
  const showSlowLoadHint = useSlowLoadHint(seriesLoading);

  function selectVariant(family: SimpleDataFamilyResult, variant: SimpleDataVariant) {
    setSelected({ familyStem: family.familyStem, code: variant.code });
  }

  function clearSelection() {
    setSelected(null);
  }

  function runSeed(seed: string) {
    setQuery(seed);
  }

  function insertIntoWorkspace() {
    if (!series || !selectedFamily) {
      toast.error("Choose an indicator before adding it to the workspace");
      return;
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const block: CanvasBlock = {
      id,
      schemaVersion: 3,
      type: "chart",
      x: 160,
      y: 140,
      width: 560,
      height: 340,
      tags: [],
      locked: false,
      createdAt: now,
      updatedAt: now,
      data: {
        type: "chart",
        kind: "line",
        title: `${selectedFamily.conceptName} — ${selectedFamily.datasetName}`,
        xAxisLabel: "Year",
        yAxisLabel: series.unit ?? "Value",
        series: [
          {
            name: series.title,
            values: series.points.map((point) => ({ x: point.period, y: point.value })),
          },
        ],
        // Gate 5, 5.2: the citation this series is obliged to carry, made
        // to travel by being visible chrome on the block itself — see
        // sourceCitation's doc comment (types/canvas.ts) for the mechanism.
        sourceCitation: series.citation,
      },
    };
    addBlock(block);
    showBlocks(id);
    toast.success("Live indicator chart added to the canvas");
  }

  const selectedFavourite = selectedVariant
    ? (favourites.find(
        (f) =>
          f.indicatorCode === selectedVariant.code &&
          f.datasetId === selectedFamily?.datasetId &&
          f.providerId === selectedFamily?.providerId &&
          f.iso3List.length === 1 &&
          f.iso3List[0] === country
      ) ?? null)
    : null;

  async function toggleSaveSelected() {
    if (selectedFavourite) {
      await removeFavouriteWithFeedback(removeFavourite, selectedFavourite.id);
      return;
    }
    if (!series || !selectedFamily || !selectedVariant) return;
    const first = series.points.at(0);
    const last = series.points.at(-1);
    try {
      await saveFavourite({
        label: `${selectedFamily.conceptName} (${countryName})`,
        indicatorCode: selectedVariant.code,
        providerId: selectedFamily.providerId,
        datasetId: selectedFamily.datasetId,
        iso3List: [country],
        periodStart: first?.period ?? series.latestPeriod,
        periodEnd: last?.period ?? series.latestPeriod,
      });
      toast.success("Saved");
    } catch {
      toast.error("Couldn't save this indicator — try again");
    }
  }

  // S4 (C) — the expand button commits straight to the persisted
  // width; the layout picks it up on the same tick (and clamps it if
  // the row can't give the surface its 480px back).
  function setPreferredWidth(width: number) {
    setPersistedWidth(width);
  }

  return (
    <aside
      ref={panelRef}
      aria-label="simple.data"
      data-testid="simple-data-pane"
      style={
        isOverlay
          ? { width: `min(${panelWidth}px, 96vw)` }
          : { width: panelWidth, flex: "0 1 auto" }
      }
      // S4 (C) — "beside" (a column in the workspace row) | "overlay"
      // (the fixed-drawer fallback on a narrow window / full-screen).
      data-layout-mode={layout.mode}
      // The width transition is for the expand/collapse button, which jumps to
      // a new width once and should ease. During a DRAG the width changes every
      // pointer frame, and easing toward each one makes the edge lag the cursor
      // and rubber-band — it reads as glitchy and slow. `isDragging` tracks
      // only the handle, so the expand button keeps its easing.
      className={`flex flex-col border-l border-paper-parchment bg-paper-white ${
        isOverlay
          ? "fixed right-0 top-12 bottom-0 z-[55] shadow-elevation-2"
          : // A column: full height of the row, and never so wide that
            // the canvas or document drops under its 480px floor. The
            // cap is relative to the row, so it self-corrects mid-drag.
            "relative h-full min-w-0 max-w-[calc(100%-480px)]"
      } ${isDragging ? "" : "transition-[width] duration-200"}`}
    >
      {/* S4 (C) — the ceiling is `layout.maxWidth`, the same rule the
          work surface's 480px floor is cut from, so the analyst can
          never drag the panel past it. It recomputes on its own
          whenever the window resizes or Moe / the sidebar change,
          because the layout hook reads both. ResizeHandle takes
          pointer capture, so a drag crossing an OnlyOffice iframe
          still reaches it. */}
      <ResizeHandle
        getInitialWidth={() => panelRef.current?.getBoundingClientRect().width ?? panelWidth}
        minWidth={layout.minWidth}
        maxWidth={Math.max(layout.minWidth, layout.maxWidth)}
        direction="left"
        onResize={(width) => {
          setIsDragging(true);
          setDragWidth(width);
        }}
        onResizeEnd={(width) => {
          setIsDragging(false);
          setDragWidth(null);
          setPersistedWidth(width);
        }}
        aria-label="Resize simple.data panel"
      />
      <header className="border-b border-paper-parchment px-4 pt-3">
        <div className="flex items-center justify-between">
          <SimpleDataTitle />
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                setPreferredWidth(expanded ? DATA_PANE_SPEC.defaultWidth : EXPANDED_PANEL_WIDTH)
              }
              aria-pressed={expanded}
              aria-label={expanded ? "Restore standard panel width" : "Expand data panel"}
              title={expanded ? "Restore standard width" : "Expand panel"}
              className="rounded p-1.5 text-ink-light hover:bg-paper-sand hover:text-ink-dark"
            >
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
            <button
              type="button"
              onClick={close}
              aria-label="Close simple.data"
              className="rounded p-1.5 text-ink-light hover:bg-paper-sand hover:text-ink-dark"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <nav aria-label="simple.data sections" className="mt-3 flex gap-4">
          <ModeButton active={mode === "search"} onClick={() => setMode("search")}>
            Search
          </ModeButton>
          <ModeButton active={mode === "browse"} onClick={() => setMode("browse")}>
            Browse
          </ModeButton>
          <ModeButton active={mode === "saved"} onClick={() => setMode("saved")}>
            Saved
          </ModeButton>
        </nav>
      </header>

      <div
        className={`flex flex-1 flex-col p-3 ${mode === "saved" || mode === "browse" ? "overflow-y-auto" : "min-h-0 overflow-hidden"}`}
      >
        {mode === "saved" ? (
          <SavedList
            favourites={favourites}
            loading={favouritesLoading}
            onRemove={(id) => removeFavouriteWithFeedback(removeFavourite, id)}
            onOpenDiscover={() => setMode("search")}
          />
        ) : mode === "browse" ? (
          <BrowseTab
            onSelect={(term) => {
              setQuery(term);
              setMode("search");
            }}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Search stays mounted (not unmounted) under the narrow-preview
                state so returning to it costs nothing — no scroll/focus
                machinery to rebuild (layout brief §2). */}
            <div className={replacingList ? "hidden" : ""}>
              <label className="relative block">
                <Search
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-light"
                />
                <input
                  value={query}
                  onChange={(event) => setQuery(normalizeDirectEntry(event.target.value))}
                  aria-label="Search indicators"
                  placeholder="Search indicators, or paste a code / FRED URL"
                  className="w-full rounded-md border border-paper-parchment bg-paper-white py-2.5 pl-9 pr-3 text-sm outline-none placeholder:text-ink-light focus:border-accent-amber"
                />
              </label>
              {/* Scope sits under the box: a refinement, never a prerequisite. Never
                  parsed out of the query text — silent mis-scoping is the defect
                  this product designs against everywhere else (CEO ruling). */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-ink-light">
                <span>for</span>
                <CountryPicker countries={countries} value={country} onChange={setCountry} />
              </div>
            </div>

            <div className={replacingList ? "flex items-center gap-2 pb-1" : "hidden"}>
              <button
                type="button"
                onClick={clearSelection}
                aria-label="Back to results"
                className="rounded p-1 text-ink-light hover:bg-paper-sand hover:text-ink-dark"
              >
                <ArrowLeft size={16} />
              </button>
              <h3 className="text-sm font-semibold text-ink-dark">{selectedFamily?.conceptName}</h3>
            </div>

            <div className="mt-4 flex min-h-0 flex-1 gap-4">
              <section
                className={`min-w-0 flex-1 overflow-y-auto ${replacingList ? "hidden" : ""}`}
              >
                {!query.trim() ? (
                  <EmptyState onSeed={runSeed} />
                ) : (
                  <>
                    <div className="mb-2 flex items-center justify-between text-[11px] text-ink-light">
                      {!loading && !error && orderedFamilies.length > 0 && (
                        <span>
                          <b className="text-ink-dark">{orderedFamilies.length}</b> indicators
                          {availableCount < orderedFamilies.length && (
                            <>
                              {" "}
                              · {availableCount} with {countryName} data
                            </>
                          )}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1">
                      {loading && <LoadingIndicators />}
                      {error && <DataUnavailable />}
                      {!loading &&
                        !error &&
                        visibleFamilies.map((family) => (
                          <ConceptRow
                            key={`${family.familyStem}:${family.datasetId}`}
                            family={family}
                            countryName={countryName}
                            selectedCode={
                              selected?.familyStem === family.familyStem ? selected.code : null
                            }
                            onSelectVariant={(variant) => selectVariant(family, variant)}
                          />
                        ))}
                      {!loading && !error && orderedFamilies.length === 0 && (
                        <p className="rounded border border-dashed border-paper-parchment px-3 py-4 text-center text-[11px] text-ink-light">
                          No indicators match this search.
                        </p>
                      )}
                      {!loading &&
                        !error &&
                        !showAllResults &&
                        orderedFamilies.length > RESULTS_CAP && (
                          <button
                            type="button"
                            onClick={() => setShowAllResults(true)}
                            className="w-full rounded-md border border-dashed border-paper-parchment py-2 text-center text-[11px] text-ink-light hover:border-accent-amber hover:text-ink-dark"
                          >
                            Show all {orderedFamilies.length} results
                          </button>
                        )}
                    </div>
                    <FredEscapeHatch
                      loading={escapeHatch.loading}
                      error={escapeHatch.error}
                      results={escapeHatch.results}
                    />
                  </>
                )}
              </section>

              {previewVisible && (
                <section
                  className={
                    expanded
                      ? "w-[300px] shrink-0 overflow-y-auto rounded-lg border border-paper-parchment bg-paper-cream p-3"
                      : "min-w-0 flex-1 overflow-y-auto rounded-lg border border-paper-parchment bg-paper-cream p-3"
                  }
                  aria-label="Selected indicator"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      {expanded && (
                        <h3 className="text-sm font-semibold text-ink-dark">
                          {selectedFamily!.conceptName}
                        </h3>
                      )}
                      <p className="mt-0.5 text-[11px] text-ink-light">
                        {selectedVariant!.variantLabel} · {countryName}
                      </p>
                    </div>
                    {seriesLoading ? (
                      <span className="text-right text-[10px] text-ink-light">
                        {showSlowLoadHint
                          ? "Still fetching — a first-time World Bank lookup can take up to a minute"
                          : "loading…"}
                      </span>
                    ) : (
                      series && (
                        <button
                          type="button"
                          onClick={toggleSaveSelected}
                          aria-pressed={Boolean(selectedFavourite)}
                          aria-label={
                            selectedFavourite ? "Remove from Saved" : "Save this indicator"
                          }
                          title={selectedFavourite ? "Remove from Saved" : "Save this indicator"}
                          className="shrink-0 rounded p-1 text-ink-light hover:bg-paper-sand hover:text-ink-dark"
                        >
                          {selectedFavourite ? (
                            <BookmarkCheck size={15} className="text-accent-amber-dark" />
                          ) : (
                            <Bookmark size={15} />
                          )}
                        </button>
                      )
                    )}
                  </div>

                  {seriesError && !seriesLoading && (
                    <p className="mt-3 rounded border border-dashed border-paper-parchment bg-paper-cream px-3 py-4 text-center text-[11px] leading-relaxed text-ink-medium">
                      This indicator&rsquo;s data is temporarily unavailable. Please try again
                      shortly.
                    </p>
                  )}

                  {series && !seriesLoading && <SelectedSeries series={series} />}
                </section>
              )}
            </div>
          </div>
        )}
      </div>

      <footer
        className={
          mode === "search" && previewVisible
            ? "border-t border-paper-parchment bg-paper-white px-4 py-3"
            : "hidden"
        }
      >
        {mode === "search" && previewVisible ? (
          <>
            {/* The pane's one forward action: the app's primary button rather than a one-off ink fill. */}
            <Button size="sm" onClick={insertIntoWorkspace} className="w-full gap-2">
              <Plus size={14} /> Add chart to canvas
            </Button>
            <p className="mt-2 text-center text-[11px] text-ink-medium">
              Chart title and axis retain the provider, dataset, and indicator identity.
            </p>
          </>
        ) : null}
      </footer>
    </aside>
  );
}

function ModeButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`border-b-2 px-0.5 pb-2 text-xs ${active ? "border-accent-amber text-ink-dark" : "border-transparent text-ink-light hover:text-ink-medium"}`}
    >
      {children}
    </button>
  );
}

/**
 * Searchable country combobox (countries brief §2). A native `<select>`
 * can't hold 217 options usably — typing "vie" must find Vietnam without
 * scrolling. Modeled on the existing trigger+popover pattern
 * (`moe-agent-switcher.tsx`) combined with the existing type-to-filter +
 * arrow-key + Enter/Escape pattern (`moe-mention-menu.tsx`) — no new
 * combobox library; `packages/ui` has no combobox primitive to reuse.
 */
export function CountryPicker({
  countries,
  value,
  onChange,
}: {
  countries: SimpleDataCountry[];
  value: string;
  onChange: (iso3: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedName = countries.find((c) => c.iso3 === value)?.name ?? value;

  const filtered = useMemo(
    () => countries.filter((c) => countryMatchesQuery(c, query)),
    [countries, query]
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (cursor >= filtered.length) setCursor(0);
  }, [filtered, cursor]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function select(iso3: string) {
    setOpen(false);
    triggerRef.current?.focus();
    if (iso3 !== value) onChange(iso3);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(c + 1, filtered.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const country = filtered[cursor];
      if (country) select(country.iso3);
    }
  }

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Country"
        data-testid="country-picker-trigger"
        className="rounded-md border border-paper-parchment bg-paper-white px-2 py-1 text-xs text-ink-dark outline-none hover:border-accent-amber focus:border-accent-amber"
      >
        {selectedName}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Choose a country"
          data-testid="country-picker-menu"
          className="absolute left-0 top-[calc(100%+4px)] z-50 w-56 overflow-hidden rounded-md border border-paper-parchment bg-paper-white shadow-lg"
        >
          <div className="flex items-center gap-1.5 border-b border-paper-parchment px-2 py-1.5">
            <Search size={12} className="shrink-0 text-ink-light" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setCursor(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Search countries"
              aria-label="Search countries"
              className="w-full min-w-0 bg-transparent text-xs text-ink-dark outline-none placeholder:text-ink-light"
            />
          </div>
          <div role="listbox" aria-label="Countries" className="max-h-56 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-2.5 py-2 text-[11px] text-ink-light">No matches.</p>
            ) : (
              filtered.map((c, index) => (
                <button
                  key={c.iso3}
                  type="button"
                  role="option"
                  aria-selected={c.iso3 === value}
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => select(c.iso3)}
                  className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs ${
                    index === cursor ? "bg-paper-sand" : "hover:bg-paper-sand/50"
                  }`}
                >
                  <span className="truncate">{c.name}</span>
                  {c.iso3 === value && (
                    <Check size={12} className="shrink-0 text-accent-amber-dark" aria-hidden />
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState({ onSeed }: { onSeed: (query: string) => void }) {
  return (
    <div className="space-y-4">
      {JOBS.map((job) => (
        <div key={job.label} className="flex items-baseline gap-3">
          <span className="w-28 shrink-0 text-right text-[11px] text-ink-light">{job.label}</span>
          <div className="flex flex-wrap gap-1.5">
            {job.items.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => onSeed(item)}
                className="rounded-md border border-paper-parchment bg-paper-white px-2.5 py-1 text-[12px] text-ink-dark hover:border-accent-amber hover:bg-accent-amber/10"
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="pt-2 text-[11px] text-ink-light">{CATALOG_COVERAGE_LABEL}</p>
    </div>
  );
}

export function ConceptRow({
  family,
  countryName,
  selectedCode,
  onSelectVariant,
}: {
  family: SimpleDataFamilyResult;
  countryName: string;
  selectedCode: string | null;
  onSelectVariant: (variant: SimpleDataVariant) => void;
}) {
  const availability = familyAvailability(family);
  const frequency = FREQUENCY_LABEL[family.nativeFrequency] ?? "annual";
  const showNominalRealHint = availability === "available" && hasNominalRealMix(family.variants);
  // Provider disclosure (Gate 4, locked decision: "a property disclosed
  // inside the row — never a tab, never a filter, never a competing
  // result"). A FRED release name already reads as FRED-flavored on its
  // own; the upstream publisher is the fact worth adding when it's a
  // re-published series (BLS, OECD, ...) rather than FRED-original data.
  const datasetLabel =
    family.providerId === FRED_PROVIDER_ID && family.upstreamSourceName
      ? `${family.datasetName} · via ${family.upstreamSourceName}`
      : family.datasetName;
  // Chips are shown for both "available" and "unknown" — an unwarmed
  // indicator might still have data; only a CONFIRMED absence replaces the
  // chips with an explanation (coverage brief §2).
  const showChips = availability !== "absent";
  // Every variant was rendered for every row, wrapping three lines deep at
  // 301px wide (layout brief §4.1). The first chip is already the
  // highest-ranked variant, so collapsing to it plus a count keeps the
  // default correct while making the row answerable at a glance.
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const visibleVariants = chipsExpanded ? family.variants : family.variants.slice(0, 1);
  const hiddenVariantCount = family.variants.length - visibleVariants.length;

  return (
    <div
      data-testid="concept-row"
      data-availability={availability}
      className={`rounded-md border border-transparent px-2.5 py-2.5 ${availability === "absent" ? "opacity-50" : ""}`}
    >
      {/* CPO live-browser review, 2026-08-23, finding A: the title rendered as
          static text, so the only click target on a single-variant row was
          the small unlabelled "•" chip below it — an analyst's first
          instinct (click the title) did nothing. The title is now the
          primary click target, defaulting to the first variant — the same
          "first chip is the likely default" convention the chips already
          use below. Chips remain the secondary way to pick a different
          variant. */}
      <button
        type="button"
        onClick={() => onSelectVariant(family.variants[0]!)}
        className="cursor-pointer text-left text-[13px] font-semibold text-ink-dark hover:text-accent-amber-dark hover:underline"
      >
        {family.conceptName}
      </button>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-light">
        <span>{datasetLabel}</span>
        <span className="opacity-40">·</span>
        <span>{frequency}</span>
        {availability !== "unknown" && <span className="opacity-40">·</span>}
        {availability === "available" && family.boundIso3 ? (
          // A row with geography bound INTO the concept (a FRED series like
          // DEXINUS) isn't a query-time match the way a WB row is — the
          // country isn't a refinement for this row, it's baked in.
          <span className="text-semantic-success">{countryName}-specific series</span>
        ) : (
          availability === "available" && (
            <span className="text-semantic-success">{countryName} data available</span>
          )
        )}
        {availability === "absent" && <span>no {countryName} data</span>}
        {/* Unknown says nothing — no claim to make either way. */}
      </div>

      {showChips ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {visibleVariants.map((variant, index) => (
              <button
                key={variant.code}
                type="button"
                title={variant.code}
                onClick={() => onSelectVariant(variant)}
                aria-pressed={variant.code === selectedCode}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12px] ${
                  variant.code === selectedCode
                    ? "border-accent-amber bg-accent-amber text-paper-white"
                    : "border-paper-parchment bg-paper-white text-ink-medium hover:border-accent-amber hover:bg-accent-amber/10"
                }`}
              >
                {/* First chip is the likely default — search rank already favours
                    the most general variant. A small dot, not a second selected state. */}
                {index === 0 && variant.code !== selectedCode && (
                  <span className="text-accent-amber-dark">&bull;</span>
                )}
                {variant.variantLabel}
              </button>
            ))}
            {hiddenVariantCount > 0 && (
              <button
                type="button"
                onClick={() => setChipsExpanded(true)}
                aria-label={`Show ${hiddenVariantCount} more variant${hiddenVariantCount === 1 ? "" : "s"} for ${family.conceptName}`}
                className="inline-flex items-center rounded-md border border-dashed border-paper-parchment px-2.5 py-1 text-[12px] text-ink-light hover:border-accent-amber hover:text-ink-dark"
              >
                +{hiddenVariantCount}
              </button>
            )}
          </div>
          {showNominalRealHint && (
            <p className="mt-1.5 text-[11px] italic text-ink-light">
              current = at the prices of the day · constant = inflation-adjusted, comparable over
              time
            </p>
          )}
        </>
      ) : (
        <p className="mt-1.5 text-[11px] text-ink-light">
          Not published for {countryName}. Try another country.
        </p>
      )}
    </div>
  );
}

/**
 * The Browse tab (Gate 4) — "doors by intent, not by source": FRED releases
 * and WB topics, each with a series count, so an analyst can start from a
 * publication or subject area instead of only ever a search term. Selecting
 * a row hands its name back up as a search term and switches to Search —
 * reuses the existing ranked-search path rather than adding a new
 * release/topic filter to search() itself.
 */
function BrowseTab({ onSelect }: { onSelect: (term: string) => void }) {
  const fred = useBrowse("fred");
  const wb = useBrowse("world-bank");
  const freshness = useCatalogFreshness();

  return (
    <div className="space-y-5">
      {/* Gate 5, 5.4 — "as of when" applies to the catalog itself, not just
          an observation. Per-provider: WB and FRED sync independently and
          can drift apart (FRED sync is currently a manual, unscheduled run
          — see the Gate 5 report). */}
      {!freshness.loading && !freshness.error && freshness.providers.length > 0 && (
        <p className="text-[10px] text-ink-light">
          {freshness.providers
            .map(
              (p) =>
                `${p.providerId === FRED_PROVIDER_ID ? "FRED" : "World Bank"} catalog as of ${p.lastSyncedAt.slice(0, 10)}`
            )
            .join(" · ")}
        </p>
      )}
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink-dark">
          <Compass size={13} /> FRED releases
        </h3>
        {fred.loading ? (
          <LoadingIndicators />
        ) : fred.error ? (
          <DataUnavailable />
        ) : (
          <ul className="space-y-1">
            {(fred.items as SimpleDataFredRelease[]).map((release) => (
              <li key={release.releaseId}>
                <button
                  type="button"
                  onClick={() => onSelect(release.releaseName)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-paper-parchment px-2.5 py-1.5 text-left text-[12px] hover:border-accent-amber hover:bg-accent-amber/10"
                >
                  <span className="truncate text-ink-dark">{release.releaseName}</span>
                  <span className="shrink-0 text-[11px] text-ink-light">{release.seriesCount}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-ink-dark">
          <Compass size={13} /> World Bank topics
        </h3>
        {wb.loading ? (
          <LoadingIndicators />
        ) : wb.error ? (
          <DataUnavailable />
        ) : (
          <ul className="space-y-1">
            {(wb.items as SimpleDataWbTopic[]).map((topic) => (
              <li key={topic.topicId}>
                <button
                  type="button"
                  onClick={() => onSelect(topic.topicName)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-paper-parchment px-2.5 py-1.5 text-left text-[12px] hover:border-accent-amber hover:bg-accent-amber/10"
                >
                  <span className="truncate text-ink-dark">{topic.topicName}</span>
                  <span className="shrink-0 text-[11px] text-ink-light">
                    {topic.indicatorCount}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/**
 * The "search all of FRED" escape hatch (Gate 4, CPO spec) — read-only,
 * metadata-only, link-out. Rendered as its own section below the ranked
 * results, never interleaved into them, and driven entirely by its own
 * hook (`useFredEscapeHatchSearch`) so a slow or unavailable FRED can never
 * affect the ranked local list above it — that isolation is verified by
 * `simple-data-pane.test.tsx`'s fail-safe test, not just asserted here.
 */
export function FredEscapeHatch({
  loading,
  error,
  results,
}: {
  loading: boolean;
  error: Error | null;
  results: FredEscapeHatchResult[];
}) {
  if (!loading && !error && results.length === 0) return null;

  return (
    <section
      aria-label="Search all of FRED"
      className="mt-3 border-t border-dashed border-paper-parchment pt-3"
    >
      <h3 className="mb-1.5 text-[11px] font-medium text-ink-light">
        Search all of FRED — outside our catalog, not ranked with the results above
      </h3>
      {loading && <LoadingIndicators />}
      {error && !loading && (
        <p className="text-[11px] text-ink-light">FRED search is temporarily unavailable.</p>
      )}
      {!loading && !error && (
        <ul className="space-y-1">
          {results.map((result) => (
            <li key={result.id}>
              <a
                href={result.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-start justify-between gap-2 rounded-md border border-dashed border-paper-parchment px-2.5 py-1.5 text-[12px] hover:border-accent-amber hover:bg-accent-amber/10"
              >
                <span className="min-w-0">
                  <span className="block truncate text-ink-dark">{result.title}</span>
                  {/* CPO live-browser review, 2026-08-23, finding B: distinct
                      FRED series can share identical title, units,
                      frequency, and span (e.g. SLGSDODNS vs SLGTCMDODNS) with
                      nothing on the card telling them apart. The id is
                      already in `result.url`; surfacing it here is nearly
                      free, and it's directly actionable — the search box
                      explicitly accepts "paste a code / FRED URL". */}
                  <span className="block truncate text-[11px] text-ink-light">
                    {result.id} · {result.units} · {result.frequency} · {result.observationStart}–
                    {result.observationEnd}
                  </span>
                </span>
                <ExternalLink size={12} className="mt-0.5 shrink-0 text-ink-light" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** "+4.3" / "-4.3" (a true minus-hyphen as before), to `digits` decimals; non-finite stays non-finite. */
function signed(n: number, digits: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

export function SelectedSeries({
  series,
}: {
  series: {
    unit: string | null;
    points: SimpleDataPoint[];
    latestPeriod: string;
    latestValue: number;
    datasetName: string;
    seriesKey: string;
    licence: string | null;
    citation: string;
    asPublishedOn: string | null;
  };
}) {
  const first = series.points.at(0);
  const singleObservation = series.points.length === 1;
  // A rate (inflation "annual %", FRED "Percent") changes in points; a "-64%" on 6.7 -> 2.4 reads as a collapse of
  // the rate rather than a fall of 4.3 points. Levels keep the relative change.
  const isRate = series.unit !== null && /%|percent/i.test(series.unit);
  const change =
    !singleObservation && first
      ? isRate
        ? { text: `${signed(series.latestValue - first.value, 1)} pts` }
        : first.value !== 0
          ? {
              text: `${signed(((series.latestValue - first.value) / Math.abs(first.value)) * 100, 0)}%`,
            }
          : null
      : null;

  return (
    <>
      {/* Selection leads with the number; the chart supports it, never replaces it. */}
      <div className="mt-3">
        <p className="text-2xl font-semibold tracking-tight text-ink-dark">
          {formatDataValue(series.latestValue, series.unit)}
        </p>
        <p className="mt-0.5 text-[11px] text-ink-light">
          {singleObservation
            ? `${series.latestPeriod} · single observation`
            : `${series.latestPeriod}${
                change !== null && !change.text.includes("NaN")
                  ? ` · ${change.text} since ${first!.period}`
                  : ""
              }`}
        </p>
      </div>

      {!singleObservation && (
        <div className="mt-2 rounded border border-paper-parchment bg-paper-white p-2">
          <MiniChart points={series.points} />
        </div>
      )}

      <div className="mt-3 rounded border border-paper-parchment bg-paper-white px-2 py-2 text-[10px] text-ink-medium">
        <div className="flex items-center gap-1 font-medium text-ink-dark">
          <GitCompareArrows size={13} /> Source identity
        </div>
        <p className="mt-1 truncate">{series.datasetName}</p>
        <p className="mt-0.5 truncate font-mono text-[9px] text-ink-light">{series.seriesKey}</p>
        {/* Gate 5, 5.2: identity (above) is not citation — the composite
            key tells a reader nothing. This is the text that must survive
            an export. */}
        <p className="mt-1.5 leading-snug text-ink-medium">{series.citation}</p>
        {series.asPublishedOn && (
          // "As published on", distinct from the observation period shown
          // above the chart — Gate 5, 5.3.
          <p className="mt-1 text-ink-light">Published/revised {series.asPublishedOn}</p>
        )}
        {series.licence && LICENCE_LABEL[series.licence] && (
          <p className="mt-1 text-ink-light">{LICENCE_LABEL[series.licence]}</p>
        )}
      </div>
    </>
  );
}

/**
 * Gate 5, 5.1 — human-readable labels for `FredLicence` (fred/normalize.ts).
 * "unrestricted" renders nothing (the common, unremarkable case); a WB row's
 * `licence` is always null and also renders nothing.
 */
const LICENCE_LABEL: Record<string, string> = {
  "public-domain-citation-requested": "Public domain — citation requested",
  "citation-required": "Citation required",
  "pre-approval-required": "Pre-approval required from publisher",
};

function MiniChart({ points }: { points: SimpleDataPoint[] }) {
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const path = points
    .map((point, index) => {
      const x = 4 + (index / Math.max(points.length - 1, 1)) * 312;
      const y = 56 - ((point.value - min) / range) * 42;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
  const last = points.at(-1);
  return (
    <svg aria-label="Indicator line chart" viewBox="0 0 320 72" className="h-[72px] w-full">
      <path d="M0 62 H320" stroke="currentColor" className="text-paper-parchment" />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        className="text-accent-amber-dark"
      />
      {last && (
        <circle
          cx="316"
          cy={56 - ((last.value - min) / range) * 42}
          r="3"
          className="fill-accent-amber-dark"
        />
      )}
    </svg>
  );
}

function LoadingIndicators() {
  return (
    <div className="space-y-2" aria-label="Loading indicators">
      {[0, 1, 2].map((index) => (
        <div key={index} className="h-14 animate-pulse rounded-md bg-paper-sand" />
      ))}
    </div>
  );
}

function DataUnavailable() {
  return (
    <p className="rounded border border-dashed border-paper-parchment bg-paper-cream px-3 py-4 text-center text-[11px] leading-relaxed text-ink-medium">
      Live public data is temporarily unavailable. Please try again shortly.
    </p>
  );
}

/**
 * Closeout brief item 2 — built for real: lists the signed-in user's own
 * `user_favourites` rows (per-user by construction, see `deleteFavourite`'s
 * WHERE clause), with a working remove action. The empty state is the same
 * copy as before; it just now reflects a real query instead of a hardcoded
 * "always empty" render.
 */
export function SavedList({
  favourites,
  loading,
  onRemove,
  onOpenDiscover,
}: {
  favourites: SimpleDataFavourite[];
  loading: boolean;
  onRemove: (id: number) => void;
  onOpenDiscover: () => void;
}) {
  if (loading) {
    return <LoadingIndicators />;
  }

  if (favourites.length === 0) {
    return (
      <section className="mt-6 rounded-lg border border-dashed border-paper-parchment bg-paper-cream p-5 text-center">
        <Bookmark size={18} className="mx-auto text-ink-light" />
        <h3 className="mt-2 text-sm font-medium text-ink-dark">No saved indicators yet</h3>
        <p className="mt-1 text-[11px] leading-relaxed text-ink-medium">
          Save an indicator or add it to this workspace to make it easy to revisit.
        </p>
        <button
          type="button"
          onClick={onOpenDiscover}
          className="mt-3 inline-flex items-center gap-1 text-xs text-accent-amber-dark hover:underline"
        >
          <Search size={12} /> Search indicators
        </button>
      </section>
    );
  }

  return (
    <ul className="space-y-1">
      {favourites.map((favourite) => (
        <li
          key={favourite.id}
          data-testid="saved-row"
          className="flex items-center justify-between gap-2 rounded-md border border-paper-parchment px-2.5 py-2"
        >
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-ink-dark">{favourite.label}</p>
            <p className="truncate text-[11px] text-ink-light">
              {favourite.indicatorCode} · {favourite.iso3List.join(", ")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onRemove(favourite.id)}
            aria-label={`Remove ${favourite.label} from Saved`}
            className="shrink-0 rounded p-1 text-ink-light hover:bg-paper-sand hover:text-semantic-error"
          >
            <Trash2 size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}
