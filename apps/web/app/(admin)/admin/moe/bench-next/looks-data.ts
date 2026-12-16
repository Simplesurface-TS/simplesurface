/**
 * Looks' data container (S6, the Looks studio): every look (`slides:look/<id>`) the content keys hold, published,
 * drafted or switched off, each with its swatches and its state, plus the built-in classic look when no record of it
 * is stored. A look is read the way the API checks it (SlideLookSchema): one that can't be read still lists, with why.
 */

import { useMemo } from "react";
import {
  SLIDES_LOOK_PREFIX,
  SlideLookSchema,
  type ContentKeyRow,
  type SlideLookRecord,
} from "@simplesurface/shared";

import { currentValue, type ContentStore } from "@/lib/moe-bench/content-api";
import { lookIdOf } from "@/lib/moe-bench/looks-api";

import type { LookItem, LooksScreenData } from "./types";

/** Today's theme's colours (frame.ts tokensOf defaults): what a look that leaves a token out is drawn with. */
const CLASSIC_SWATCHES = {
  ground: "#FFFFFF",
  title: "#14264A",
  accent: "#1F9A90",
  highlight: "#F5B83D",
  darkGround: "#0B1730",
} as const;

export function swatchesOf(rec: SlideLookRecord | null): string[] {
  const p: Partial<Record<keyof typeof CLASSIC_SWATCHES, string>> = rec?.palette.slides ?? {};
  return (Object.keys(CLASSIC_SWATCHES) as (keyof typeof CLASSIC_SWATCHES)[]).map(
    (k) => p[k] ?? CLASSIC_SWATCHES[k]
  );
}

const read = (v: unknown): SlideLookRecord | null => {
  const r = SlideLookSchema.safeParse(v);
  return r.success ? r.data : null;
};

export function lookItemOf(row: ContentKeyRow): LookItem {
  const now = currentValue(row);
  const record = read(now);
  const id = lookIdOf(row.key);
  const live = row.live !== null || (row.default !== null && row.default !== undefined);
  return {
    id,
    key: row.key,
    row,
    record,
    name: record?.name ?? id,
    when: record?.when ?? "",
    tags: record?.tags ?? [],
    swatches: swatchesOf(record),
    live,
    pending: !!row.draft,
    disabled: record?.draft === true,
    ...(now !== null && !record ? { unreadable: true } : {}),
    ...(row.draft && row.draft.value === null ? { removed: true } : {}),
  };
}

/** The built-in look: always there, drawn from today's theme, never published from here. */
const CLASSIC: LookItem = {
  id: "classic",
  key: null,
  row: null,
  record: null,
  name: "Classic",
  when: "Every deck, unless another look suits it better.",
  tags: ["house"],
  swatches: Object.values(CLASSIC_SWATCHES),
  live: true,
  pending: false,
  disabled: false,
  builtin: true,
};

export function looksOf(rows: readonly ContentKeyRow[] | null | undefined): LookItem[] {
  const items = (rows ?? [])
    .filter((r) => r.key.startsWith(SLIDES_LOOK_PREFIX))
    .map(lookItemOf)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return items.some((l) => l.id === "classic") ? items : [CLASSIC, ...items];
}

export function useLooksData(store: ContentStore): LooksScreenData {
  const rows = store.data?.keys;
  const looks = useMemo(() => looksOf(rows), [rows]);
  return { store, looks };
}
