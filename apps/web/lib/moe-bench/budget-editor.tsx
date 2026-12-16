"use client";

/**
 * The budgets' editors in the inspector (Joshua, 21 Oct: budgets are content). Forty research limits and six money
 * numbers read badly as one stepper each, so `turn.budget`'s two slots get a grid instead:
 *
 * - BudgetTable: per tier, depth × limit (rounds, searches, reads, minutes), one field a cell;
 * - MoneyTable: the report ceiling, each tier's planned cost per report and turns per report, the boundary percentage,
 *   and the turn boundary they give, worked out as you type.
 *
 * Changed cells are added to the drafts together (PUT /drafts/:key each), then every draft is tested again (POST
 * /tests), because the order and boundary rules read across keys. The server's contract decides; a failing cell turns
 * red with its reason.
 */

import { useMemo, useState } from "react";
import {
  BUDGET_DEPTHS,
  BUDGET_LIMITS,
  BUDGET_LIMIT_RANGE,
  BUDGET_TIERS,
  MONEY_KEYS,
  MONEY_RANGE_CENTS,
  budgetKey,
  budgetKeyParts,
  contentKeyMeta,
  turnBoundaryUsdOf,
  type ContentKeyRow,
  type ContentTestResult,
} from "@simplesurface/shared";

import { errorLine } from "./bench-api";
import { currentValue, keyLabel, runContentTests, type ContentStore } from "./content-api";
import { Banner, Caps, Mono, NameAndKey, btnClass } from "./ui";

/** The tier's meaning, on the budgets grid's title. */
const TIER_HINT =
  "Tier: which set of models Moe uses. A casual chat uses the faster, cheaper set; a serious chat uses the stronger set.";

export const BUDGET_COPY = {
  title: "Budgets per tier and depth",
  money: "Report ceiling and turn boundary",
  depth: "Depth",
  add: (n: number) => (n ? `Add ${n} ${n === 1 ? "change" : "changes"} to drafts` : "No changes"),
  saving: "Adding to drafts…",
  saved: "Added to your drafts and tested.",
  discard: "Discard these drafts",
  close: "Close",
  ranges: `Ranges: ${BUDGET_LIMITS.map((l) => `${l} ${BUDGET_LIMIT_RANGE[l][0]}–${BUDGET_LIMIT_RANGE[l][1]}`).join(" · ")}. Quick ≤ standard ≤ deep on every limit.`,
  moneyRanges: `Money $${(MONEY_RANGE_CENTS[0] / 100).toFixed(2)}–$${(MONEY_RANGE_CENTS[1] / 100).toFixed(2)} · turns 1–40 · boundary 100–1000%. Each tier's turn boundary stays at or under the ceiling.`,
  boundary: (t: string, usd: number) => `${t} turn boundary $${usd.toFixed(2)}`,
  overCeiling: "over the ceiling",
  draftCell: "draft",
} as const;

type Store = Pick<ContentStore, "rowOf" | "save" | "discard" | "refresh">;

/** A key's value as the editor starts it: the draft, else live, else the default. */
const startOf = (row: ContentKeyRow | null): number | null => {
  const v = row ? currentValue(row) : null;
  return typeof v === "number" ? v : null;
};

/** The failing contract tests of the key's draft, as one line. */
const failingWhy = (row: ContentKeyRow | null): string | null => {
  const bad = (row?.draft?.tests ?? []).filter((t: ContentTestResult) => !t.ok);
  return bad.length ? bad.map((t) => t.why ?? t.id).join("; ") : null;
};

/** The edit state of a group of number keys, and saving the changed ones together. */
function useNumberGroup(keys: readonly string[], store: Store) {
  const start = useMemo(
    () => Object.fromEntries(keys.map((k) => [k, startOf(store.rowOf(k))])),
    [keys, store]
  );
  const [values, setValues] = useState<Record<string, number | null>>(start);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const changed = keys.filter((k) => values[k] !== null && values[k] !== start[k]);
  const drafted = keys.filter((k) => store.rowOf(k)?.draft);
  const set = (k: string, v: number) => {
    setNote(null);
    setValues((x) => ({ ...x, [k]: Number.isFinite(v) ? v : null }));
  };
  const saveAll = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      for (const k of changed) await store.save(k, { value: values[k]! });
      // The order and boundary rules read across keys: test the whole set again, then read it back.
      await runContentTests();
      await store.refresh();
      setNote(BUDGET_COPY.saved);
    } catch (err) {
      setError(errorLine(err, "Could not add the changes to your drafts."));
    } finally {
      setBusy(false);
    }
  };
  const discardAll = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const k of drafted) await store.discard(k);
      setValues(Object.fromEntries(keys.map((k) => [k, startOf(store.rowOf(k))])));
    } catch (err) {
      setError(errorLine(err, "Could not discard the drafts."));
    } finally {
      setBusy(false);
    }
  };
  return { values, set, changed, drafted, busy, note, error, saveAll, discardAll };
}

const CELL =
  "h-[26px] w-full min-w-0 rounded-md border bg-paper-white px-1 text-right font-mono text-[12px] text-ink-black focus-visible:outline-2 focus-visible:outline-accent-amber";

function cellTone(row: ContentKeyRow | null, changed: boolean): string {
  if (failingWhy(row)) return "border-semantic-error bg-semantic-error/10";
  if (changed)
    return "border-accent-amber-muted shadow-[0_0_0_1px_var(--color-accent-amber-muted)]";
  if (row?.draft) return "border-paper-parchment bg-accent-amber/16";
  return "border-paper-parchment";
}

function Footer({
  group,
  onClose,
}: {
  group: ReturnType<typeof useNumberGroup>;
  /** Without it there is no Close button (the new Bench shows the grid as a key list entry). */
  onClose?: () => void;
}) {
  return (
    <>
      {group.error ? <Banner tone="red">{group.error}</Banner> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="budget-add"
          disabled={group.busy || group.changed.length === 0}
          onClick={() => void group.saveAll()}
          className={btnClass("primary", true)}
        >
          {group.busy ? BUDGET_COPY.saving : BUDGET_COPY.add(group.changed.length)}
        </button>
        {group.drafted.length ? (
          <button
            type="button"
            disabled={group.busy}
            onClick={() => void group.discardAll()}
            className={btnClass("secondary", true)}
          >
            {BUDGET_COPY.discard}
          </button>
        ) : null}
        {onClose ? (
          <button type="button" onClick={onClose} className={btnClass("secondary", true)}>
            {BUDGET_COPY.close}
          </button>
        ) : null}
        {group.note ? (
          <span className="text-[12px] text-semantic-success">{group.note}</span>
        ) : null}
      </div>
    </>
  );
}

/** Every failing draft in the group, by label: what the server's contract said. */
function Failing({ keys, store }: { keys: readonly string[]; store: Store }) {
  const bad = keys
    .map((k) => ({ k, why: failingWhy(store.rowOf(k)) }))
    .filter((x): x is { k: string; why: string } => !!x.why);
  if (!bad.length) return null;
  return (
    <ul
      data-testid="budget-failing"
      className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px] text-semantic-error"
    >
      {bad.map((b) => (
        <li key={b.k}>{`fail · ${keyLabel(b.k)}: ${b.why}`}</li>
      ))}
    </ul>
  );
}

/** Are these the 40 research limits (the budgets slot)? */
export const isBudgetGrid = (keys: readonly string[]): boolean =>
  keys.length > 1 && keys.every((k) => budgetKeyParts(k) !== null);
/** Are these the money keys (the money slot)? */
export const isMoneyGroup = (keys: readonly string[]): boolean =>
  keys.length > 1 &&
  keys.every((k) => k.startsWith("setting:budget.") && budgetKeyParts(k) === null);

export function BudgetTable({
  keys,
  store,
  onClose,
}: {
  keys: readonly string[];
  store: Store;
  onClose?: () => void;
}) {
  const group = useNumberGroup(keys, store);
  return (
    <div
      data-testid="budget-table"
      className="flex flex-col gap-2 rounded-lg border border-paper-parchment bg-paper-white p-2.5 text-ink-black"
    >
      <span title={TIER_HINT}>
        <Caps>{BUDGET_COPY.title}</Caps>
      </span>
      {BUDGET_TIERS.map((t) => (
        <table key={t} data-tier={t} className="w-full table-fixed border-collapse text-[12px]">
          <thead>
            <tr className="text-left text-ink-medium">
              <th className="w-[84px] pb-1 pr-1 font-semibold capitalize">{t}</th>
              {BUDGET_LIMITS.map((l) => (
                <th key={l} className="pb-1 pr-1 text-right font-semibold">
                  {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {BUDGET_DEPTHS.map((d) => (
              <tr key={d}>
                <td className="py-0.5 pr-1 text-ink-dark">{d}</td>
                {BUDGET_LIMITS.map((l) => {
                  const k = budgetKey(t, d, l);
                  const row = store.rowOf(k);
                  const v = group.values[k];
                  const why = failingWhy(row);
                  return (
                    <td key={l} className="py-0.5 pr-1">
                      <input
                        type="number"
                        aria-label={keyLabel(k)}
                        data-key={k}
                        title={why ?? (row?.draft ? BUDGET_COPY.draftCell : undefined)}
                        min={BUDGET_LIMIT_RANGE[l][0]}
                        max={BUDGET_LIMIT_RANGE[l][1]}
                        step={1}
                        value={v ?? ""}
                        disabled={!row}
                        onChange={(e) => group.set(k, Math.round(Number(e.target.value)))}
                        className={`${CELL} ${cellTone(row, group.changed.includes(k))}`}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
      <Mono>{BUDGET_COPY.ranges}</Mono>
      <Failing keys={keys} store={store} />
      <Footer group={group} {...(onClose ? { onClose } : {})} />
    </div>
  );
}

/** A money key's field: cents shown as dollars, a percentage as itself, a count as a count. */
function MoneyField({
  k,
  group,
  store,
}: {
  k: string;
  group: ReturnType<typeof useNumberGroup>;
  store: Store;
}) {
  const meta = contentKeyMeta(k);
  const row = store.rowOf(k);
  const v = group.values[k];
  const cents = meta?.unit === "cents";
  return (
    <tr>
      <td className="py-0.5 pr-2 text-ink-dark">
        <NameAndKey name={keyLabel(k)} techKey={k} />
      </td>
      <td className="w-[96px] py-0.5">
        <span className="flex items-center gap-1">
          {cents ? <span className="text-ink-medium">$</span> : null}
          <input
            type="number"
            aria-label={keyLabel(k)}
            data-key={k}
            title={failingWhy(row) ?? undefined}
            min={cents ? (meta?.min ?? 0) / 100 : meta?.min}
            max={cents ? (meta?.max ?? 0) / 100 : meta?.max}
            step={cents ? 0.01 : 1}
            value={v === null || v === undefined ? "" : cents ? (v / 100).toFixed(2) : v}
            disabled={!row}
            onChange={(e) => {
              const n = Number(e.target.value);
              group.set(k, Math.round(cents ? n * 100 : n));
            }}
            className={`${CELL} ${cellTone(row, group.changed.includes(k))}`}
          />
          {meta?.unit === "percent" ? <span className="text-ink-medium">%</span> : null}
        </span>
      </td>
    </tr>
  );
}

export function MoneyTable({
  keys,
  store,
  onClose,
}: {
  keys: readonly string[];
  store: Store;
  onClose: () => void;
}) {
  const group = useNumberGroup(keys, store);
  const n = (k: string) => group.values[k] ?? startOf(store.rowOf(k)) ?? NaN;
  const ceiling = n(MONEY_KEYS.reportCeilingCents) / 100;
  return (
    <div
      data-testid="money-table"
      className="flex flex-col gap-2 rounded-lg border border-paper-parchment bg-paper-white p-2.5 text-ink-black"
    >
      <Caps>{BUDGET_COPY.money}</Caps>
      <table className="w-full border-collapse text-[12px]">
        <tbody>
          {keys.map((k) => (
            <MoneyField key={k} k={k} group={group} store={store} />
          ))}
        </tbody>
      </table>
      <ul data-testid="money-boundary" className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
        {BUDGET_TIERS.map((t) => {
          const usd = turnBoundaryUsdOf(
            n(MONEY_KEYS.allowanceCents(t)),
            n(MONEY_KEYS.turnsPerReport(t)),
            n(MONEY_KEYS.boundaryPct)
          );
          const over = usd > ceiling;
          return (
            <li key={t} className={over ? "text-semantic-error" : "text-ink-dark"}>
              {BUDGET_COPY.boundary(t, usd)}
              {over ? ` · ${BUDGET_COPY.overCeiling}` : ""}
            </li>
          );
        })}
      </ul>
      <Mono>{BUDGET_COPY.moneyRanges}</Mono>
      <Failing keys={keys} store={store} />
      <Footer group={group} onClose={onClose} />
    </div>
  );
}
