/**
 * The one unit table (`rule:units`, F2, 18 Nov): every unit a figure is written with, its spellings, and what kind of
 * thing it measures. Bench content: the coordinator adds a unit without a deploy. It is the union of the lists the
 * readers kept apart until now:
 *   - the HTML deck's units after a figure (apps/api/src/simpleslides/assemble.ts `UNIT`);
 *   - the slide repair's unit words (apps/api/src/slide-maker/repair.ts `UNIT_WORDS`);
 *   - the claim check's units that change a value (apps/api/src/slide-maker/claims.ts `VALUE_UNITS`, kinds percent,
 *     points, currency, scale and multiple);
 *   - the chart unit line's measure words (./../design/units.ts `MEASURE`);
 * plus the gaps they shared (EJ, Mtoe and MMBtu where only one list had them; m², km², m³, litres, °C, °F).
 *
 * A spelling is matched as written first ("Mt" a megatonne, "MB" a megabyte), then without case only when one unit has
 * it ("gw" is GW). Code reads the table; it never decides what a unit is.
 */
import { z } from "zod";
import { benchTable } from "./bench-tables.js";

export const UNITS_KEY = "rule:units";

export const UNIT_KINDS = [
  "power",
  "energy",
  "mass",
  "emissions",
  "volume",
  "flow",
  "distance",
  "area",
  "temperature",
  "data",
  "data rate",
  "frequency",
  "count",
  "percent",
  "points",
  "currency",
  "scale",
  "multiple",
] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

/** Kinds that change a value rather than name what is counted: the claim check's "units that change a value". */
export const VALUE_KINDS: readonly UnitKind[] = [
  "percent",
  "points",
  "currency",
  "scale",
  "multiple",
];

const Spelling = z.string().min(1).max(40);

export const UnitSchema = z
  .object({
    /** The unit's own spelling ("GW", "t", "°C"). */
    unit: Spelling,
    kind: z.enum(UNIT_KINDS),
    /** Its other spellings ("gigawatts", "tonnes"). */
    also: z.array(Spelling).max(40).default([]),
    /**
     * A currency only: the symbol a slide draws it with ("£" for GBP). Two currencies of one piece of work that share
     * a symbol ("$": USD, CAD, AUD) are drawn with their codes (currencySymbols). Absent: always its code.
     */
    symbol: z.string().min(1).max(4).optional(),
  })
  .strict();
export type UnitEntry = z.infer<typeof UnitSchema>;

export const UnitTableSchema = z.object({ units: z.array(UnitSchema).min(1).max(600) }).strict();
export type UnitTable = z.infer<typeof UnitTableSchema>;

type Row = [unit: string, kind: UnitKind, ...also: string[]];

/** The prefixed family of one unit: "W" → kW, MW, GW, TW (and their long names when given). */
const family = (
  kind: UnitKind,
  base: string,
  prefixes: string,
  long?: (p: string) => string[]
): Row[] =>
  prefixes.split(" ").map((p) => {
    const name: Record<string, string> = { k: "kilo", M: "mega", G: "giga", T: "tera", P: "peta" };
    return [`${p}${base}`, kind, ...(long ? long(name[p] ?? p) : [])] as Row;
  });

const ROWS: Row[] = [
  // power and energy
  ["W", "power", "watt", "watts"],
  ...family("power", "W", "k M G T", (p) => [`${p}watt`, `${p}watts`]),
  ...family("power", "Wp", "k M G T"),
  ...family("power", "We", "k M G T"),
  ...family("power", "VA", "k M G"),
  ["Wh", "energy", "watt-hour", "watt-hours"],
  ...family("energy", "Wh", "k M G T P", (p) => [
    `${p}watt-hour`,
    `${p}watt-hours`,
    `${p}watt hour`,
    `${p}watt hours`,
    `${p}watthour`,
    `${p}watthours`,
  ]),
  ["J", "energy", "joule", "joules"],
  ...family("energy", "J", "k M G T P"),
  ["EJ", "energy", "exajoule", "exajoules"],
  ["Btu", "energy", "BTU"],
  ["MMBtu", "energy", "MMBTU", "mmBtu"],
  ["toe", "energy"],
  ["ktoe", "energy"],
  ["Mtoe", "energy"],
  ["boe", "energy"],
  // mass and emissions
  ["t", "mass", "tonne", "tonnes", "ton", "tons", "metric tons", "metric tonnes"],
  ["kt", "mass", "kilotonne", "kilotonnes"],
  ["Mt", "mass", "megatonne", "megatonnes", "million tonnes"],
  ["Gt", "mass", "gigatonne", "gigatonnes"],
  ["kg", "mass", "kilogram", "kilograms", "kilogramme", "kilogrammes"],
  ["g", "mass", "gram", "grams"],
  ["tCO2", "emissions", "tCO₂"],
  ["tCO2e", "emissions", "tCO₂e", "tCO2eq"],
  ["ktCO2", "emissions", "ktCO₂"],
  ["ktCO2e", "emissions", "ktCO₂e"],
  ["MtCO2", "emissions", "MtCO₂"],
  ["MtCO2e", "emissions", "MtCO₂e", "MtCO2eq"],
  ["GtCO2", "emissions", "GtCO₂"],
  ["GtCO2e", "emissions", "GtCO₂e"],
  // volume and flow
  ["bbl", "volume", "barrel", "barrels"],
  ["bcm", "volume"],
  ["bcf", "volume"],
  ["tcf", "volume"],
  ["m³", "volume", "m3", "cubic metres", "cubic meters"],
  ["L", "volume", "litre", "litres", "liter", "liters"],
  ["gallons", "volume", "gallon"],
  ["bpd", "flow", "b/d"],
  ["mb/d", "flow"],
  // distance and area
  ["km", "distance", "kilometre", "kilometres", "kilometer", "kilometers"],
  ["m", "distance", "metre", "metres", "meter", "meters"],
  ["cm", "distance"],
  ["mm", "distance"],
  ["miles", "distance", "mile"],
  ["km²", "area", "km2", "sq km", "square kilometres", "square kilometers"],
  ["m²", "area", "m2", "sq m", "square metres", "square meters"],
  ["ha", "area", "hectare", "hectares"],
  ["acres", "area", "acre"],
  // temperature
  ["°C", "temperature", "degrees Celsius", "ºC"],
  ["°F", "temperature", "degrees Fahrenheit", "ºF"],
  // data, rates, frequency, counts
  ["KB", "data"],
  ["MB", "data"],
  ["GB", "data"],
  ["TB", "data"],
  ["PB", "data"],
  ["Mbps", "data rate"],
  ["Gbps", "data rate"],
  ["MHz", "frequency"],
  ["GHz", "frequency"],
  ["TEU", "count"],
  ["units", "count", "unit"],
  // what changes a value (the claim check's list)
  ["%", "percent", "percent", "per cent"],
  ["pp", "points", "percentage points"],
  ["USD", "currency", "$", "usd"],
  ["EUR", "currency", "€", "eur"],
  ["GBP", "currency", "£", "gbp"],
  ["INR", "currency", "₹", "inr", "rs"],
  ["¥", "currency"],
  ["CNY", "currency", "cny", "yuan", "rmb"],
  ["JPY", "currency", "jpy"],
  ["CAD", "currency", "cad"],
  ["AUD", "currency", "aud"],
  ["thousand", "scale"],
  ["million", "scale", "mn"],
  ["billion", "scale", "bn"],
  ["trillion", "scale", "tn"],
  ["crore", "scale"],
  ["lakh", "scale"],
  ["x", "multiple"],
];

/**
 * The symbol each major currency is drawn with (20 Nov: slides read "GBP 7,500" where the source wrote "£7,500"). The
 * dollar's and the yen's are shared: a deck that holds two of their currencies keeps the codes.
 */
const SYMBOLS: Record<string, string> = {
  USD: "$",
  CAD: "$",
  AUD: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
  JPY: "¥",
  CNY: "¥",
};

/** Today's lists joined, plus the shared gaps. */
export const UNITS_DEFAULT: UnitTable = {
  units: ROWS.map(([unit, kind, ...also]) => ({
    unit,
    kind,
    also,
    ...(kind === "currency" && SYMBOLS[unit] ? { symbol: SYMBOLS[unit] } : {}),
  })),
};

/** The table in force: the Bench's (handed in by the API), else the default. */
export const unitTable: () => UnitTable = benchTable(UNITS_KEY, UnitTableSchema, UNITS_DEFAULT);

type Index = { exact: Map<string, UnitEntry>; folded: Map<string, UnitEntry | null> };
const indexes = new WeakMap<UnitTable, Index>();

function indexOf(table: UnitTable): Index {
  let ix = indexes.get(table);
  if (ix) return ix;
  ix = { exact: new Map(), folded: new Map() };
  for (const u of table.units)
    for (const s of [u.unit, ...u.also]) {
      if (!ix.exact.has(s)) ix.exact.set(s, u);
      const f = s.toLowerCase();
      const had = ix.folded.get(f);
      // A spelling two units share without case ("Mt" and "mt" if both were listed) is read as written only.
      ix.folded.set(f, had === undefined || had === u ? u : null);
    }
  indexes.set(table, ix);
  return ix;
}

/** The unit `word` spells (as written, else without case when only one unit has it), or null. */
export function unitOf(word: string, table: UnitTable = unitTable()): UnitEntry | null {
  const w = word.trim().replace(/\s+/g, " ");
  if (!w) return null;
  const ix = indexOf(table);
  // One letter is read as written only: "M" is no metre, "T" no tonne.
  return ix.exact.get(w) ?? (w.length > 1 ? ix.folded.get(w.toLowerCase()) : null) ?? null;
}

/** Whether two spellings are one unit ("GW" and "gigawatts"); null when the table knows neither. */
export function sameUnitIn(a: string, b: string, table: UnitTable = unitTable()): boolean | null {
  const ua = unitOf(a, table);
  const ub = unitOf(b, table);
  if (!ua && !ub) return null;
  return ua === ub;
}

/** Every spelling of every unit of the given kinds (all kinds when none are given). */
export function unitSpellings(
  kinds?: readonly UnitKind[],
  table: UnitTable = unitTable()
): string[] {
  return table.units
    .filter((u) => !kinds || kinds.includes(u.kind))
    .flatMap((u) => [u.unit, ...u.also]);
}

/**
 * The symbol each currency of one piece of work (a deck, a report) is drawn with, by its code: a currency the table
 * gives a symbol, when no other currency present is written with the same one. `present` holds every currency the
 * work's figures are in, by code, and any bare symbol a source wrote that names no one currency ("¥"): USD beside CAD,
 * or JPY beside a bare "¥", keep their codes, since "$" or "¥" would not say which. Code reads the table; it never
 * decides which currencies have a symbol.
 */
export function currencySymbols(
  present: Iterable<string>,
  table: UnitTable = unitTable()
): Map<string, string> {
  const symbolOf = new Map<string, string>();
  const symbols = new Set<string>();
  for (const u of table.units)
    if (u.kind === "currency" && u.symbol) {
      symbolOf.set(u.unit, u.symbol);
      symbols.add(u.symbol);
    }
  const claims = new Map<string, Set<string>>();
  for (const p of new Set(present)) {
    const symbol = symbolOf.get(p) ?? (symbols.has(p) ? p : null);
    if (symbol) claims.set(symbol, (claims.get(symbol) ?? new Set()).add(p));
  }
  const out = new Map<string, string>();
  for (const [symbol, who] of claims) {
    const [only] = [...who];
    if (who.size === 1 && only && symbolOf.has(only)) out.set(only, symbol);
  }
  return out;
}
